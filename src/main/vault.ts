import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import yaml from 'js-yaml'
import type {
  CanvasPatch,
  CanvasSection,
  CanvasState,
  ChangeRecord,
  CreateNodeInput,
  CreateNodeResult,
  MediaAttachment,
  MetricEntry,
  MutationResult,
  NodeChange,
  NodePatch,
  NodeStatus,
  NodeType,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  ResearchNode,
  RevertResult,
  SaveNodeResult
} from '../shared/types'
import { asString, asStringArray, mergeFrontmatter, parseDoc, pickUnknown, stringifyDoc, type ParsedDoc } from './frontmatter'
import { atomicWrite, hashContent, isSafeSegment, moveToTrash, slugify, type TrashFn } from './fsutil'

/** Never fold long strings (paths, ideas) — keeps project.yaml easy to edit and grep by hand */
const YAML_OPTS = { lineWidth: -1 }

export interface VaultCtx {
  vaultPath: string
  trash: TrashFn
  isRepoTrusted: (repoPath: string) => boolean
}

const NODE_KEYS = [
  'id',
  'title',
  'type',
  'status',
  'parents',
  'papers',
  'gitBranch',
  'gitCommit',
  'wandbUrl',
  'failureReason',
  'metrics',
  'media',
  'createdAt',
  'updatedAt',
  'parent'
] as const

const NODE_TYPES: NodeType[] = ['hypothesis', 'discussion', 'experiment', 'milestone']
const NODE_STATUS_LIST: NodeStatus[] = ['active', 'promising', 'paused', 'abandoned', 'merged']
const PROJECT_STATUS_LIST: ProjectStatus[] = ['idea', 'exploring', 'experimenting', 'writing', 'paused', 'done']
const SECTION_COLORS: CanvasSection['color'][] = ['blue', 'green', 'amber', 'purple', 'neutral']

export const projectsDir = (vaultPath: string): string => join(vaultPath, 'projects')
const projectDir = (ctx: VaultCtx, id: string): string => join(projectsDir(ctx.vaultPath), id)
const nodesDirOf = (ctx: VaultCtx, id: string): string => join(projectDir(ctx, id), 'nodes')

/* ------------------------------------------------------------------ */
/* Cached file reads (mtime + size) — re-reading the vault stays cheap  */
/* ------------------------------------------------------------------ */

interface FileSnap {
  mtimeMs: number
  size: number
  raw: string
  rev: string
  doc?: ParsedDoc
}

const fileCache = new Map<string, FileSnap>()

async function readCached(absPath: string): Promise<FileSnap | null> {
  let st
  try {
    st = await stat(absPath)
  } catch {
    fileCache.delete(absPath)
    return null
  }
  if (!st.isFile()) return null
  const hit = fileCache.get(absPath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit
  const buf = await readFile(absPath)
  const snap: FileSnap = { mtimeMs: st.mtimeMs, size: st.size, raw: buf.toString('utf-8'), rev: hashContent(buf) }
  fileCache.set(absPath, snap)
  return snap
}

function docOf(snap: FileSnap): ParsedDoc {
  if (!snap.doc) snap.doc = parseDoc(snap.raw)
  return snap.doc
}

async function writeTracked(absPath: string, content: string): Promise<string> {
  const rev = await atomicWrite(absPath, content)
  try {
    const st = await stat(absPath)
    fileCache.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, raw: content, rev })
  } catch {
    fileCache.delete(absPath)
  }
  return rev
}

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items))
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function sanitizeMetrics(input: unknown): MetricEntry[] {
  if (!Array.isArray(input)) return []
  return input
    .filter(isRecord)
    .map((m) => {
      const delta = asString(m.delta)?.trim()
      return {
        key: (asString(m.key) ?? '').trim(),
        value: (asString(m.value) ?? '').trim(),
        ...(delta ? { delta } : {})
      }
    })
    .filter((m) => m.key || m.value)
}

function sanitizeMedia(input: unknown): MediaAttachment[] {
  if (!Array.isArray(input)) return []
  return input
    .filter(isRecord)
    .map((m) => ({
      label: (asString(m.label) ?? '').trim(),
      path: (asString(m.path) ?? '').trim(),
      kind: (m.kind === 'video' || m.kind === 'link' ? m.kind : 'image') as MediaAttachment['kind']
    }))
    .filter((m) => m.path)
}

function sanitizePosition(p: unknown): { x: number; y: number } | null {
  if (!isRecord(p)) return null
  const x = Number(p.x)
  const y = Number(p.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x: Math.round(x), y: Math.round(y) }
}

function sanitizeSection(s: unknown): CanvasSection | null {
  if (!isRecord(s) || typeof s.id !== 'string' || !s.id) return null
  const num = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d)
  return {
    id: s.id,
    title: asString(s.title) ?? '分组',
    color: SECTION_COLORS.includes(s.color as CanvasSection['color']) ? (s.color as CanvasSection['color']) : 'blue',
    x: num(s.x, 0),
    y: num(s.y, 0),
    width: Math.max(120, num(s.width, 420)),
    height: Math.max(80, num(s.height, 280))
  }
}

function emptyRecord(projectId: string, label: string): ChangeRecord {
  return { projectId, label, nodes: [] }
}

function assertProjectId(id: unknown): asserts id is string {
  if (!isSafeSegment(id)) throw new Error('非法课题 ID')
}

function assertNodeId(id: unknown): asserts id is string {
  if (!isSafeSegment(id)) throw new Error('非法节点 ID')
}

function nowIso(): string {
  return new Date().toISOString()
}

/* ------------------------------------------------------------------ */
/* Per-project write lock: async read-modify-write cycles never interleave */
/* ------------------------------------------------------------------ */

const locks = new Map<string, Promise<void>>()

export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  locks.set(key, tail)
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return run
}

const lockKey = (projectId: string): string => `project:${projectId}`

/* ------------------------------------------------------------------ */
/* Nodes                                                                */
/* ------------------------------------------------------------------ */

type NodeContent = Omit<ResearchNode, 'id' | 'projectId' | 'filePath' | 'rev' | 'extra'>

function nodeFromDoc(
  fileId: string,
  filePath: string,
  projectId: string,
  doc: ParsedDoc,
  snap: FileSnap,
  alias: Map<string, string>
): ResearchNode {
  const d = doc.data
  const rawParents = Array.isArray(d.parents) ? asStringArray(d.parents) : d.parent ? [String(d.parent)] : []
  const fallbackTime = new Date(snap.mtimeMs).toISOString()
  return {
    id: fileId,
    projectId,
    title: asString(d.title) ?? fileId,
    type: NODE_TYPES.includes(d.type as NodeType) ? (d.type as NodeType) : 'hypothesis',
    status: NODE_STATUS_LIST.includes(d.status as NodeStatus) ? (d.status as NodeStatus) : 'active',
    parents: unique(rawParents.map((p) => alias.get(p) ?? p)).filter((p) => p !== fileId),
    papers: unique(asStringArray(d.papers)),
    gitBranch: asString(d.gitBranch),
    gitCommit: asString(d.gitCommit),
    wandbUrl: asString(d.wandbUrl),
    failureReason: asString(d.failureReason),
    metrics: sanitizeMetrics(d.metrics),
    media: sanitizeMedia(d.media),
    body: doc.body,
    filePath,
    createdAt: asString(d.createdAt) ?? fallbackTime,
    updatedAt: asString(d.updatedAt) ?? fallbackTime,
    rev: snap.rev,
    extra: pickUnknown(d, NODE_KEYS)
  }
}

interface LoadedNodes {
  nodes: ResearchNode[]
  /** frontmatter id of a renamed file → its new (file name) id */
  alias: Map<string, string>
}

/**
 * The file name is the node id. A frontmatter `id` that differs from the file name means the file
 * was either duplicated (another file with that name exists → it is a new node) or renamed
 * (no such file → keep old references working through an alias).
 */
async function loadNodes(ctx: VaultCtx, projectId: string): Promise<LoadedNodes> {
  const dir = nodesDirOf(ctx, projectId)
  let files: string[] = []
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.md') && !f.startsWith('.'))
  } catch {
    files = []
  }
  const entries = (
    await Promise.all(
      files.map(async (f) => {
        const filePath = join(dir, f)
        const snap = await readCached(filePath)
        if (!snap) return null
        try {
          return { fileId: f.slice(0, -3), filePath, snap, doc: docOf(snap) }
        } catch {
          return null // unparsable frontmatter: leave the file alone
        }
      })
    )
  ).filter((e): e is NonNullable<typeof e> => e !== null)

  const fileIds = new Set(entries.map((e) => e.fileId))
  const alias = new Map<string, string>()
  for (const e of entries) {
    const fmId = asString(e.doc.data.id)
    if (fmId && fmId !== e.fileId && !fileIds.has(fmId) && !alias.has(fmId)) alias.set(fmId, e.fileId)
  }
  const nodes = entries.map((e) => nodeFromDoc(e.fileId, e.filePath, projectId, e.doc, e.snap, alias))
  nodes.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return { nodes, alias }
}

async function writeNode(
  ctx: VaultCtx,
  projectId: string,
  fileId: string,
  content: NodeContent,
  baseData: Record<string, unknown>
): Promise<ResearchNode> {
  const filePath = join(nodesDirOf(ctx, projectId), `${fileId}.md`)
  const metrics = sanitizeMetrics(content.metrics)
  const media = sanitizeMedia(content.media)
  const known: Record<string, unknown> = {
    id: fileId,
    title: content.title,
    type: content.type,
    status: content.status,
    parents: content.parents,
    papers: content.papers,
    gitBranch: content.gitBranch || undefined,
    gitCommit: content.gitCommit || undefined,
    wandbUrl: content.wandbUrl || undefined,
    failureReason: content.failureReason || undefined,
    metrics: metrics.length > 0 ? metrics : undefined,
    media: media.length > 0 ? media : undefined,
    createdAt: content.createdAt,
    updatedAt: content.updatedAt,
    parent: undefined
  }
  const fm = mergeFrontmatter(baseData, known, NODE_KEYS)
  const rev = await writeTracked(filePath, stringifyDoc(fm, content.body))
  return {
    ...content,
    metrics,
    media,
    id: fileId,
    projectId,
    filePath,
    rev,
    extra: pickUnknown(fm, NODE_KEYS)
  }
}

function contentOf(node: ResearchNode): NodeContent {
  const { id: _id, projectId: _p, filePath: _f, rev: _r, extra: _e, ...rest } = node
  return structuredClone(rest)
}

async function currentFrontmatter(filePath: string): Promise<Record<string, unknown> | null> {
  const snap = await readCached(filePath)
  if (!snap) return null
  try {
    return docOf(snap).data
  } catch {
    return {}
  }
}

function nextNodeId(existing: Set<string>, title: string): string {
  let max = 0
  for (const id of existing) {
    const m = /^n(\d+)(?:-|$)/.exec(id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  const num = String(max + 1).padStart(2, '0')
  const slug = slugify(title, 20)
  let id = slug ? `n${num}-${slug}` : `n${num}`
  while (existing.has(id)) id = `n${num}-${slug ? `${slug}-` : ''}${Math.random().toString(36).slice(2, 6)}`
  return id
}

function isAncestor(nodes: Map<string, ResearchNode>, maybeAncestor: string, of: string): boolean {
  const stack = [of]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur === maybeAncestor) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const p of nodes.get(cur)?.parents ?? []) stack.push(p)
  }
  return false
}

function applyPatch(node: ResearchNode, patch: NodePatch, all: ResearchNode[]): NodeContent {
  const out = contentOf(node)
  const s = patch.set ?? {}
  if (typeof s.title === 'string') out.title = s.title.trim() || node.title
  if (s.type && NODE_TYPES.includes(s.type)) out.type = s.type
  if (s.status && NODE_STATUS_LIST.includes(s.status)) out.status = s.status
  if (typeof s.body === 'string') out.body = s.body
  for (const key of ['gitBranch', 'gitCommit', 'wandbUrl', 'failureReason'] as const) {
    if (s[key] !== undefined) {
      const v = s[key] == null ? '' : String(s[key]).trim()
      out[key] = v || undefined
    }
  }
  if (s.metrics !== undefined) out.metrics = sanitizeMetrics(s.metrics)
  if (s.media !== undefined) out.media = sanitizeMedia(s.media)

  const byId = new Map(all.map((n) => [n.id, n]))
  let parents = [...out.parents]
  for (const p of patch.addParents ?? []) {
    if (p === node.id || parents.includes(p) || !byId.has(p)) continue
    if (isAncestor(byId, node.id, p)) throw new Error('不能形成循环连线')
    parents.push(p)
  }
  if (patch.removeParents?.length) parents = parents.filter((p) => !patch.removeParents!.includes(p))
  out.parents = parents

  let papers = [...out.papers]
  for (const p of patch.addPapers ?? []) if (typeof p === 'string' && p && !papers.includes(p)) papers.push(p)
  if (patch.removePapers?.length) papers = papers.filter((p) => !patch.removePapers!.includes(p))
  out.papers = papers
  return out
}

function sameContent(a: NodeContent, b: NodeContent): boolean {
  const strip = (c: NodeContent): string => JSON.stringify({ ...c, updatedAt: '', createdAt: '' })
  return strip(a) === strip(b)
}

/* ------------------------------------------------------------------ */
/* Canvas                                                               */
/* ------------------------------------------------------------------ */

function normalizeCanvas(raw: Record<string, unknown>, alias: Map<string, string>): CanvasState {
  const positions: CanvasState['positions'] = {}
  if (isRecord(raw.positions)) {
    for (const [k, v] of Object.entries(raw.positions)) {
      const p = sanitizePosition(v)
      if (!p) continue
      const key = k.startsWith('paper:') ? k : (alias.get(k) ?? k)
      if (key !== k && positions[key]) continue
      positions[key] = p
    }
  }
  const sections = Array.isArray(raw.sections)
    ? raw.sections.map(sanitizeSection).filter((s): s is CanvasSection => s !== null)
    : []
  const vp = isRecord(raw.viewport) ? raw.viewport : null
  const viewport =
    vp && [vp.x, vp.y, vp.zoom].every((n) => Number.isFinite(Number(n)))
      ? { x: Number(vp.x), y: Number(vp.y), zoom: Number(vp.zoom) }
      : undefined
  return {
    positions,
    pinnedPapers: unique(asStringArray(raw.pinnedPapers)),
    collapsedNodes: unique(asStringArray(raw.collapsedNodes).map((id) => alias.get(id) ?? id)),
    sections,
    direction: raw.direction === 'TB' ? 'TB' : 'LR',
    ...(viewport ? { viewport } : {})
  }
}

interface CanvasFile {
  raw: Record<string, unknown>
  canvas: CanvasState
}

async function readCanvas(ctx: VaultCtx, projectId: string, alias: Map<string, string>): Promise<CanvasFile> {
  const snap = await readCached(join(projectDir(ctx, projectId), 'canvas.json'))
  let raw: Record<string, unknown> = {}
  if (snap) {
    try {
      const parsed = JSON.parse(snap.raw)
      if (isRecord(parsed)) raw = parsed
    } catch {
      raw = {}
    }
  }
  return { raw, canvas: normalizeCanvas(raw, alias) }
}

async function writeCanvas(ctx: VaultCtx, projectId: string, raw: Record<string, unknown>, canvas: CanvasState): Promise<void> {
  const out: Record<string, unknown> = {
    ...raw,
    positions: canvas.positions,
    pinnedPapers: canvas.pinnedPapers,
    collapsedNodes: canvas.collapsedNodes,
    sections: canvas.sections ?? [],
    direction: canvas.direction ?? 'LR'
  }
  if (canvas.viewport) out.viewport = canvas.viewport
  else delete out.viewport
  await writeTracked(join(projectDir(ctx, projectId), 'canvas.json'), `${JSON.stringify(out, null, 2)}\n`)
}

export function applyCanvasPatch(base: CanvasState, patch: CanvasPatch): CanvasState {
  const next: CanvasState = structuredClone(base)
  if (patch.positions) {
    for (const [k, v] of Object.entries(patch.positions)) {
      if (v === null) delete next.positions[k]
      else {
        const p = sanitizePosition(v)
        if (p) next.positions[k] = p
      }
    }
  }
  let sections = next.sections ?? []
  for (const raw of patch.upsertSections ?? []) {
    const s = sanitizeSection(raw)
    if (!s) continue
    const idx = sections.findIndex((x) => x.id === s.id)
    if (idx === -1) sections = [...sections, s]
    else sections = sections.map((x, i) => (i === idx ? s : x))
  }
  if (patch.removeSections?.length) sections = sections.filter((s) => !patch.removeSections!.includes(s.id))
  next.sections = sections
  for (const id of patch.pinPapers ?? []) if (id && !next.pinnedPapers.includes(id)) next.pinnedPapers.push(id)
  if (patch.unpinPapers?.length) next.pinnedPapers = next.pinnedPapers.filter((id) => !patch.unpinPapers!.includes(id))
  for (const id of patch.collapse ?? []) if (id && !next.collapsedNodes.includes(id)) next.collapsedNodes.push(id)
  if (patch.expand?.length) next.collapsedNodes = next.collapsedNodes.filter((id) => !patch.expand!.includes(id))
  if (patch.direction === 'LR' || patch.direction === 'TB') next.direction = patch.direction
  if (patch.viewport) {
    const { x, y, zoom } = patch.viewport
    if ([x, y, zoom].every(Number.isFinite)) next.viewport = { x: Math.round(x), y: Math.round(y), zoom: Number(zoom.toFixed(3)) }
  }
  return next
}

const canvasKey = (c: CanvasState): string => JSON.stringify({ ...c, viewport: undefined })

/**
 * Undo a canvas change without clobbering unrelated edits made since:
 * only keys the action touched are set back to their previous value.
 */
export function revertCanvasChange(current: CanvasState, before: CanvasState, after: CanvasState): CanvasState {
  const out: CanvasState = structuredClone(current)
  const keys = new Set([...Object.keys(before.positions), ...Object.keys(after.positions)])
  for (const k of keys) {
    const b = before.positions[k]
    const a = after.positions[k]
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    if (b) out.positions[k] = { ...b }
    else delete out.positions[k]
  }
  const revertSet = (cur: string[], b: string[], a: string[]): string[] => {
    const added = a.filter((x) => !b.includes(x))
    const removed = b.filter((x) => !a.includes(x))
    return unique([...cur.filter((x) => !added.includes(x)), ...removed])
  }
  out.pinnedPapers = revertSet(out.pinnedPapers, before.pinnedPapers, after.pinnedPapers)
  out.collapsedNodes = revertSet(out.collapsedNodes, before.collapsedNodes, after.collapsedNodes)
  const bSec = new Map((before.sections ?? []).map((s) => [s.id, s]))
  const aSec = new Map((after.sections ?? []).map((s) => [s.id, s]))
  let sections = out.sections ?? []
  for (const id of new Set([...bSec.keys(), ...aSec.keys()])) {
    const b = bSec.get(id)
    const a = aSec.get(id)
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    if (!b) sections = sections.filter((s) => s.id !== id)
    else if (sections.some((s) => s.id === id)) sections = sections.map((s) => (s.id === id ? { ...b } : s))
    else sections = [...sections, { ...b }]
  }
  out.sections = sections
  if (before.direction !== after.direction) out.direction = before.direction
  return out
}

/* ------------------------------------------------------------------ */
/* Projects                                                             */
/* ------------------------------------------------------------------ */

async function readMeta(ctx: VaultCtx, projectId: string): Promise<Record<string, unknown> | null> {
  const snap = await readCached(join(projectDir(ctx, projectId), 'project.yaml'))
  if (!snap) return null
  try {
    const v = yaml.load(snap.raw)
    return isRecord(v) ? { ...v } : {}
  } catch {
    return null
  }
}

export async function loadProject(ctx: VaultCtx, projectId: string): Promise<ProjectRecord | null> {
  if (!isSafeSegment(projectId)) return null
  const meta = await readMeta(ctx, projectId)
  if (!meta) return null
  const { nodes, alias } = await loadNodes(ctx, projectId)
  const { canvas } = await readCanvas(ctx, projectId, alias)
  const rawStatus = asString(meta.status) ?? 'exploring'
  const status = PROJECT_STATUS_LIST.includes(rawStatus as ProjectStatus) ? (rawStatus as ProjectStatus) : 'exploring'
  const kind: ProjectKind = meta.kind === 'mindmap' ? 'mindmap' : 'research'
  const gitRepoPath = asString(meta.gitRepoPath)
  const fallbackTime = nowIso()
  return {
    id: projectId,
    kind,
    title: asString(meta.title) ?? projectId,
    description: asString(meta.description) ?? '',
    coreIdea: asString(meta.coreIdea) ?? asString(meta.description) ?? '',
    status,
    papers: asStringArray(meta.papers),
    tags: asStringArray(meta.tags),
    gitRepoPath,
    repoTrusted: gitRepoPath ? ctx.isRepoTrusted(gitRepoPath) : false,
    createdAt: asString(meta.createdAt) ?? fallbackTime,
    updatedAt: asString(meta.updatedAt) ?? asString(meta.createdAt) ?? fallbackTime,
    dirPath: projectDir(ctx, projectId),
    nodes,
    canvas
  }
}

async function mustLoadProject(ctx: VaultCtx, projectId: string): Promise<ProjectRecord> {
  const p = await loadProject(ctx, projectId)
  if (!p) throw new Error('课题不存在（可能已被删除或在外部改名）')
  return p
}

export async function listProjects(ctx: VaultCtx): Promise<ProjectRecord[]> {
  let folders: string[] = []
  try {
    folders = (await readdir(projectsDir(ctx.vaultPath), { withFileTypes: true }))
      .filter((d) => d.isDirectory() && isSafeSegment(d.name))
      .map((d) => d.name)
  } catch {
    folders = []
  }
  const projects = (await Promise.all(folders.map((f) => loadProject(ctx, f)))).filter(
    (p): p is ProjectRecord => p !== null
  )
  return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** Bound code folder of a project, read from project.yaml only (no node scan). */
export async function getProjectRepoPath(ctx: VaultCtx, projectId: string): Promise<string | undefined> {
  if (!isSafeSegment(projectId)) return undefined
  const meta = await readMeta(ctx, projectId)
  return meta ? asString(meta.gitRepoPath) : undefined
}

export async function listBoundRepoPaths(ctx: VaultCtx): Promise<string[]> {
  const out: string[] = []
  let folders: string[] = []
  try {
    folders = (await readdir(projectsDir(ctx.vaultPath))).filter(isSafeSegment)
  } catch {
    return out
  }
  for (const f of folders) {
    const meta = await readMeta(ctx, f)
    const repo = meta ? asString(meta.gitRepoPath) : undefined
    if (repo) out.push(repo)
  }
  return out
}

async function createProjectImpl(
  ctx: VaultCtx,
  input: { title: string; kind?: ProjectKind; coreIdea?: string; description?: string; status?: ProjectStatus; papers?: string[]; tags?: string[] }
): Promise<ProjectRecord> {
  const dir = projectsDir(ctx.vaultPath)
  await mkdir(dir, { recursive: true })
  const kind: ProjectKind = input.kind === 'mindmap' ? 'mindmap' : 'research'
  const title = String(input.title ?? '').trim() || (kind === 'mindmap' ? '未命名学习导图' : '未命名课题')
  const base = slugify(title) || `project-${Date.now().toString(36)}`
  let id = base
  while (existsSync(join(dir, id))) id = `${base}-${Math.random().toString(36).slice(2, 5)}`
  const nodesDir = join(dir, id, 'nodes')
  await mkdir(nodesDir, { recursive: true })

  const now = nowIso()
  const papers = asStringArray(input.papers)
  const coreIdea = String(input.coreIdea ?? input.description ?? '').trim()
  const status = PROJECT_STATUS_LIST.includes(input.status as ProjectStatus)
    ? (input.status as ProjectStatus)
    : kind === 'mindmap'
      ? 'exploring'
      : 'idea'
  const meta = {
    id,
    kind,
    title,
    description: String(input.description ?? '').trim(),
    coreIdea,
    status,
    papers,
    tags: asStringArray(input.tags),
    gitRepoPath: '',
    createdAt: now,
    updatedAt: now
  }
  await writeTracked(join(dir, id, 'project.yaml'), yaml.dump(meta, YAML_OPTS))

  const rootId = 'n01-root'
  await writeNode(
    ctx,
    id,
    rootId,
    {
      title: kind === 'mindmap' ? title : '研究起点 / 核心假设',
      type: 'milestone',
      status: 'active',
      parents: [],
      papers: [...papers],
      metrics: [],
      media: [],
      body:
        kind === 'mindmap'
          ? '按 Tab 快速向外发散子节点，按 Enter 新增同级节点，双击任意节点写详细笔记与公式。'
          : `## 核心 Idea\n${coreIdea}\n\n## 当前 Baseline\n\n## 待验证假设\n`,
      createdAt: now,
      updatedAt: now
    },
    {}
  )

  const positions: CanvasState['positions'] = { [rootId]: { x: 340, y: 180 } }
  papers.forEach((pid, idx) => {
    positions[`paper:${pid}`] = { x: 40, y: 120 + idx * 140 }
  })
  await writeCanvas(ctx, id, {}, { positions, pinnedPapers: [...papers], collapsedNodes: [], sections: [], direction: 'LR' })
  return mustLoadProject(ctx, id)
}

async function updateProjectImpl(
  ctx: VaultCtx,
  projectId: string,
  patch: { title?: string; description?: string; coreIdea?: string; status?: ProjectStatus; papers?: string[]; tags?: string[] }
): Promise<ProjectRecord> {
  assertProjectId(projectId)
  const metaFile = join(projectDir(ctx, projectId), 'project.yaml')
  const current = await readMeta(ctx, projectId)
  if (!current) throw new Error('课题不存在或 project.yaml 无法解析')
  const next: Record<string, unknown> = { ...current, id: projectId }
  if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim()
  if (typeof patch.description === 'string') next.description = patch.description
  if (typeof patch.coreIdea === 'string') next.coreIdea = patch.coreIdea
  if (patch.status && PROJECT_STATUS_LIST.includes(patch.status)) next.status = patch.status
  if (Array.isArray(patch.papers)) next.papers = asStringArray(patch.papers)
  if (Array.isArray(patch.tags)) next.tags = asStringArray(patch.tags)
  next.updatedAt = nowIso()
  await writeTracked(metaFile, yaml.dump(next, YAML_OPTS))
  return mustLoadProject(ctx, projectId)
}

/** Only called by the main process after the user picked the folder in a native dialog. */
async function setProjectRepoImpl(ctx: VaultCtx, projectId: string, repoPath: string): Promise<ProjectRecord> {
  assertProjectId(projectId)
  const current = await readMeta(ctx, projectId)
  if (!current) throw new Error('课题不存在或 project.yaml 无法解析')
  const next = { ...current, id: projectId, gitRepoPath: repoPath, updatedAt: nowIso() }
  await writeTracked(join(projectDir(ctx, projectId), 'project.yaml'), yaml.dump(next, YAML_OPTS))
  return mustLoadProject(ctx, projectId)
}

async function deleteProjectImpl(ctx: VaultCtx, projectId: string): Promise<void> {
  assertProjectId(projectId)
  const dir = projectDir(ctx, projectId)
  if (!existsSync(join(dir, 'project.yaml'))) throw new Error('课题不存在')
  await moveToTrash(dir, ctx.trash, ctx.vaultPath)
}

/* ------------------------------------------------------------------ */
/* Node / canvas mutations — each returns the exact ChangeRecord        */
/* ------------------------------------------------------------------ */

async function createNodeImpl(ctx: VaultCtx, input: CreateNodeInput): Promise<CreateNodeResult> {
  assertProjectId(input.projectId)
  const projectId = input.projectId
  const project = await mustLoadProject(ctx, projectId)
  const existing = new Set(project.nodes.map((n) => n.id))
  const title = String(input.title ?? '').trim() || '新探索节点'
  const id = nextNodeId(existing, title)
  const now = nowIso()
  const node = await writeNode(
    ctx,
    projectId,
    id,
    {
      title,
      type: NODE_TYPES.includes(input.type) ? input.type : 'hypothesis',
      status: input.status && NODE_STATUS_LIST.includes(input.status) ? input.status : 'active',
      parents: unique(asStringArray(input.parents).filter((p) => existing.has(p))),
      papers: unique(asStringArray(input.papers)),
      gitBranch: asString(input.gitBranch),
      gitCommit: asString(input.gitCommit),
      metrics: [],
      media: sanitizeMedia(input.media),
      body: typeof input.body === 'string' ? input.body : '## 假设与思路\n\n## 与 Agent 讨论要点\n\n## 实验记录与结论\n',
      createdAt: now,
      updatedAt: now
    },
    {}
  )
  const record: ChangeRecord = { projectId, label: '新建节点', nodes: [{ id, before: null, after: node }] }
  const pos = sanitizePosition(input.position)
  if (pos) {
    const { alias } = await loadNodes(ctx, projectId)
    const file = await readCanvas(ctx, projectId, alias)
    const after = applyCanvasPatch(file.canvas, { positions: { [id]: pos } })
    await writeCanvas(ctx, projectId, file.raw, after)
    record.canvas = { before: file.canvas, after }
  }
  return { record, project: await mustLoadProject(ctx, projectId), nodeId: id }
}

async function patchNodeInternal(
  ctx: VaultCtx,
  projectId: string,
  nodeId: string,
  patch: NodePatch,
  label: string,
  expectedRev?: string
): Promise<SaveNodeResult> {
  assertProjectId(projectId)
  assertNodeId(nodeId)
  const { nodes } = await loadNodes(ctx, projectId)
  const node = nodes.find((n) => n.id === nodeId)
  if (!node) throw new Error('节点不存在（可能已被删除或在外部改名）')
  if (expectedRev !== undefined && node.rev !== expectedRev) return { ok: false, conflict: true, current: node }
  const next = applyPatch(node, patch, nodes)
  if (sameContent(next, contentOf(node))) {
    return { ok: true, record: emptyRecord(projectId, label), project: await mustLoadProject(ctx, projectId) }
  }
  next.updatedAt = nowIso()
  const base = (await currentFrontmatter(node.filePath)) ?? node.extra ?? {}
  const after = await writeNode(ctx, projectId, node.id, next, base)
  return {
    ok: true,
    record: { projectId, label, nodes: [{ id: node.id, before: node, after }] },
    project: await mustLoadProject(ctx, projectId)
  }
}

async function patchNodeImpl(
  ctx: VaultCtx,
  projectId: string,
  nodeId: string,
  patch: NodePatch,
  label = '修改节点'
): Promise<MutationResult> {
  const res = await patchNodeInternal(ctx, projectId, nodeId, patch, label)
  if (!res.ok) throw new Error('节点已被修改')
  return { record: res.record, project: res.project }
}

/**
 * Save from the full editor: refuses to overwrite a file that changed on disk since `baseRev`
 * unless `force` is set. Parents / papers are always taken from the file on disk.
 */
async function saveNodeImpl(
  ctx: VaultCtx,
  projectId: string,
  node: ResearchNode,
  baseRev: string,
  force = false
): Promise<SaveNodeResult> {
  const set = {
    title: node.title,
    type: node.type,
    status: node.status,
    body: node.body,
    gitBranch: node.gitBranch ?? null,
    gitCommit: node.gitCommit ?? null,
    wandbUrl: node.wandbUrl ?? null,
    failureReason: node.failureReason ?? null,
    metrics: node.metrics,
    media: node.media
  }
  return patchNodeInternal(ctx, projectId, node.id, { set }, '编辑节点', force ? undefined : baseRev)
}

async function updateCanvasImpl(
  ctx: VaultCtx,
  projectId: string,
  patch: CanvasPatch,
  label = '调整画布'
): Promise<MutationResult> {
  assertProjectId(projectId)
  await mustLoadProject(ctx, projectId)
  const { alias } = await loadNodes(ctx, projectId)
  const file = await readCanvas(ctx, projectId, alias)
  const after = applyCanvasPatch(file.canvas, patch)
  const record = emptyRecord(projectId, label)
  if (canvasKey(after) !== canvasKey(file.canvas) || JSON.stringify(after.viewport) !== JSON.stringify(file.canvas.viewport)) {
    await writeCanvas(ctx, projectId, file.raw, after)
    if (canvasKey(after) !== canvasKey(file.canvas)) record.canvas = { before: file.canvas, after }
  }
  return { record, project: await mustLoadProject(ctx, projectId) }
}

async function setViewportImpl(ctx: VaultCtx, projectId: string, viewport: CanvasState['viewport']): Promise<void> {
  if (!viewport) return
  assertProjectId(projectId)
  if (!existsSync(join(projectDir(ctx, projectId), 'project.yaml'))) return
  const file = await readCanvas(ctx, projectId, new Map())
  const after = applyCanvasPatch(file.canvas, { viewport })
  if (JSON.stringify(after.viewport) === JSON.stringify(file.canvas.viewport)) return
  // Rewrite only the viewport key so a concurrent canvas edit is never reverted
  await writeTracked(
    join(projectDir(ctx, projectId), 'canvas.json'),
    `${JSON.stringify({ ...file.raw, viewport: after.viewport }, null, 2)}\n`
  )
}

async function deleteCanvasItemsImpl(
  ctx: VaultCtx,
  projectId: string,
  items: { nodeIds?: string[]; paperIds?: string[]; sectionIds?: string[] }
): Promise<MutationResult> {
  assertProjectId(projectId)
  const { nodes, alias } = await loadNodes(ctx, projectId)
  const toDelete = new Set(asStringArray(items.nodeIds).filter((id) => nodes.some((n) => n.id === id)))
  const changes: NodeChange[] = []

  for (const n of nodes) {
    if (!toDelete.has(n.id)) continue
    await moveToTrash(n.filePath, ctx.trash, ctx.vaultPath)
    changes.push({ id: n.id, before: n, after: null })
  }
  for (const n of nodes) {
    if (toDelete.has(n.id) || !n.parents.some((p) => toDelete.has(p))) continue
    const next = contentOf(n)
    next.parents = n.parents.filter((p) => !toDelete.has(p))
    next.updatedAt = nowIso()
    const base = (await currentFrontmatter(n.filePath)) ?? {}
    const after = await writeNode(ctx, projectId, n.id, next, base)
    changes.push({ id: n.id, before: n, after })
  }

  const file = await readCanvas(ctx, projectId, alias)
  const paperIds = asStringArray(items.paperIds)
  const positions: Record<string, null> = {}
  for (const id of toDelete) positions[id] = null
  for (const pid of paperIds) positions[`paper:${pid}`] = null
  const after = applyCanvasPatch(file.canvas, {
    positions,
    expand: [...toDelete],
    unpinPapers: paperIds,
    removeSections: asStringArray(items.sectionIds)
  })
  const record: ChangeRecord = { projectId, label: '删除', nodes: changes }
  if (canvasKey(after) !== canvasKey(file.canvas)) {
    await writeCanvas(ctx, projectId, file.raw, after)
    record.canvas = { before: file.canvas, after }
  }
  return { record, project: await mustLoadProject(ctx, projectId) }
}

/**
 * Apply the inverse of `record` (used for both undo and redo).
 * A node is only touched when its file still has exactly the content the action produced —
 * nodes edited elsewhere afterwards (VS Code, an agent…) are reported as conflicts and left alone,
 * and nodes the action did not touch are never rewritten or deleted.
 */
async function revertChangeImpl(ctx: VaultCtx, projectId: string, record: ChangeRecord): Promise<RevertResult> {
  assertProjectId(projectId)
  if (record.projectId !== projectId) throw new Error('撤销记录不属于当前课题')
  await mustLoadProject(ctx, projectId)
  const { nodes } = await loadNodes(ctx, projectId)
  const current = new Map(nodes.map((n) => [n.id, n]))
  const conflicts: string[] = []
  const inverse: NodeChange[] = []

  for (const change of record.nodes) {
    assertNodeId(change.id)
    const cur = current.get(change.id) ?? null
    const expectedRev = change.after?.rev ?? null
    if ((cur?.rev ?? null) !== expectedRev) {
      conflicts.push(change.after?.title || change.before?.title || change.id)
      continue
    }
    if (change.before === null) {
      if (cur) {
        await moveToTrash(cur.filePath, ctx.trash, ctx.vaultPath)
        inverse.push({ id: change.id, before: cur, after: null })
      }
      continue
    }
    const base = cur ? ((await currentFrontmatter(cur.filePath)) ?? {}) : (change.before.extra ?? {})
    const restored = await writeNode(ctx, projectId, change.id, contentOf(change.before), base)
    inverse.push({ id: change.id, before: cur, after: restored })
  }

  const out: ChangeRecord = { projectId, label: record.label, nodes: inverse }
  if (record.canvas) {
    const { alias } = await loadNodes(ctx, projectId)
    const file = await readCanvas(ctx, projectId, alias)
    const merged = revertCanvasChange(file.canvas, record.canvas.before, record.canvas.after)
    if (canvasKey(merged) !== canvasKey(file.canvas)) {
      await writeCanvas(ctx, projectId, file.raw, merged)
      out.canvas = { before: file.canvas, after: merged }
    }
  }
  return { record: out, conflicts, project: await mustLoadProject(ctx, projectId) }
}

/* ------------------------------------------------------------------ */
/* Public, serialised API                                               */
/* ------------------------------------------------------------------ */

type Ctx = VaultCtx

export const createProject = (ctx: Ctx, input: Parameters<typeof createProjectImpl>[1]): Promise<ProjectRecord> =>
  withLock('projects', () => createProjectImpl(ctx, input))
export const updateProject = (ctx: Ctx, id: string, patch: Parameters<typeof updateProjectImpl>[2]): Promise<ProjectRecord> =>
  withLock(lockKey(id), () => updateProjectImpl(ctx, id, patch))
export const setProjectRepo = (ctx: Ctx, id: string, repoPath: string): Promise<ProjectRecord> =>
  withLock(lockKey(id), () => setProjectRepoImpl(ctx, id, repoPath))
export const deleteProject = (ctx: Ctx, id: string): Promise<void> => withLock(lockKey(id), () => deleteProjectImpl(ctx, id))
export const createNode = (ctx: Ctx, input: CreateNodeInput): Promise<CreateNodeResult> =>
  withLock(lockKey(input.projectId), () => createNodeImpl(ctx, input))
export const patchNode = (ctx: Ctx, projectId: string, nodeId: string, patch: NodePatch, label?: string): Promise<MutationResult> =>
  withLock(lockKey(projectId), () => patchNodeImpl(ctx, projectId, nodeId, patch, label))
export const saveNode = (ctx: Ctx, projectId: string, node: ResearchNode, baseRev: string, force?: boolean): Promise<SaveNodeResult> =>
  withLock(lockKey(projectId), () => saveNodeImpl(ctx, projectId, node, baseRev, force))
export const updateCanvas = (ctx: Ctx, projectId: string, patch: CanvasPatch, label?: string): Promise<MutationResult> =>
  withLock(lockKey(projectId), () => updateCanvasImpl(ctx, projectId, patch, label))
export const setViewport = (ctx: Ctx, projectId: string, viewport: CanvasState['viewport']): Promise<void> =>
  withLock(lockKey(projectId), () => setViewportImpl(ctx, projectId, viewport))
export const deleteCanvasItems = (
  ctx: Ctx,
  projectId: string,
  items: Parameters<typeof deleteCanvasItemsImpl>[2]
): Promise<MutationResult> => withLock(lockKey(projectId), () => deleteCanvasItemsImpl(ctx, projectId, items))
export const revertChange = (ctx: Ctx, projectId: string, record: ChangeRecord): Promise<RevertResult> =>
  withLock(lockKey(projectId), () => revertChangeImpl(ctx, projectId, record))

/* ------------------------------------------------------------------ */
/* Assets                                                               */
/* ------------------------------------------------------------------ */

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'])
const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'm4v'])

export function mediaKindForExt(ext: string): MediaAttachment['kind'] {
  const e = ext.replace(/^\./, '').toLowerCase()
  if (IMAGE_EXT.has(e)) return 'image'
  if (VIDEO_EXT.has(e)) return 'video'
  return 'link'
}

export async function saveProjectAsset(
  ctx: VaultCtx,
  projectId: string,
  bytes: Uint8Array,
  ext = 'png',
  nameHint = ''
): Promise<string> {
  assertProjectId(projectId)
  if (!existsSync(join(projectDir(ctx, projectId), 'project.yaml'))) throw new Error('课题不存在')
  if (!(bytes instanceof Uint8Array)) throw new Error('非法文件内容')
  const safeExt = String(ext).replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'bin'
  const stem = slugify(nameHint.replace(/\.[^.]+$/, ''), 32)
  const prefix = mediaKindForExt(safeExt) === 'image' ? 'img' : mediaKindForExt(safeExt) === 'video' ? 'vid' : 'file'
  const filename = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}${stem ? `-${stem}` : ''}.${safeExt}`
  await atomicWrite(join(projectDir(ctx, projectId), 'assets', filename), bytes)
  return `assets/${filename}`
}

/** Copy a user-picked file into <project>/assets so the vault stays self-contained. */
export async function importFileAsAsset(ctx: VaultCtx, projectId: string, srcPath: string): Promise<MediaAttachment> {
  assertProjectId(projectId)
  if (!existsSync(join(projectDir(ctx, projectId), 'project.yaml'))) throw new Error('课题不存在')
  const ext = extname(srcPath).replace(/^\./, '').toLowerCase()
  const stem = slugify(basename(srcPath, extname(srcPath)), 40) || 'file'
  const assetsDir = join(projectDir(ctx, projectId), 'assets')
  await mkdir(assetsDir, { recursive: true })
  let name = `${stem}.${ext || 'bin'}`
  while (existsSync(join(assetsDir, name))) name = `${stem}-${Math.random().toString(36).slice(2, 5)}.${ext || 'bin'}`
  await copyFile(srcPath, join(assetsDir, name))
  return { label: basename(srcPath), path: `assets/${name}`, kind: mediaKindForExt(ext) }
}

/* ------------------------------------------------------------------ */
/* First run                                                            */
/* ------------------------------------------------------------------ */

/**
 * Create the vault layout. The starter project is only seeded into a brand-new (or empty) folder —
 * never again once the user has deleted it, and never into an existing folder they pointed us to.
 */
export async function ensureVault(ctx: VaultCtx): Promise<void> {
  let wasEmpty = true
  try {
    wasEmpty = (await readdir(ctx.vaultPath)).every((n) => n.startsWith('.'))
  } catch {
    wasEmpty = true
  }
  const hadProjectsDir = existsSync(projectsDir(ctx.vaultPath))
  await mkdir(join(ctx.vaultPath, 'papers'), { recursive: true })
  await mkdir(projectsDir(ctx.vaultPath), { recursive: true })
  if (wasEmpty && !hadProjectsDir) await seedStarterProject(ctx)
}

async function seedStarterProject(ctx: VaultCtx): Promise<void> {
  const projectId = 'vla-action-head'
  const dir = projectDir(ctx, projectId)
  await mkdir(join(dir, 'nodes'), { recursive: true })
  const now = nowIso()
  await writeTracked(
    join(dir, 'project.yaml'),
    yaml.dump({
      id: projectId,
      kind: 'research',
      title: 'VLA Action Head 探索（示例课题）',
      description: '对比不同动作生成头在高频桌面操作任务中的平滑性与泛化表现，可直接修改或删除此示例。',
      coreIdea: '在 Action Chunking 中引入腕部触觉特征与指数加权时序集成，解决高频接触操作中的抖动与滞后问题。',
      status: 'experimenting',
      papers: [],
      tags: ['VLA', 'Embodied AI', 'Action Head'],
      gitRepoPath: '',
      createdAt: now,
      updatedAt: now
    }, YAML_OPTS)
  )

  const seed: (Omit<NodeContent, 'createdAt' | 'updatedAt' | 'media' | 'papers'> & { id: string })[] = [
    {
      id: 'n01-baseline',
      title: 'Baseline: Diffusion Policy Action Head',
      type: 'milestone',
      status: 'active',
      parents: [],
      metrics: [
        { key: 'Success Rate', value: '68.0%' },
        { key: 'Infer Hz', value: '12 Hz' }
      ],
      body: `## 基线设定
采用标准 DDIM 16-step Diffusion Action Head，输入为多视角 RGB + 本体感知状态。

## 观察到的瓶颈
- 推理频率偏低，高频接触任务（插拔/叠衣）出现相位滞后。
- 长时域 Chunk 边界处存在动作跳变。

## 下一步分叉方向
1. 分支 A：改用 Flow Matching 降低采样步数。
2. 分支 B：保留 Chunking，引入触觉状态条件与时序平滑约束。`
    },
    {
      id: 'n02-flow-matching',
      title: '分支 A: 4-step Flow Matching Action Head',
      type: 'experiment',
      status: 'abandoned',
      parents: ['n01-baseline'],
      failureReason: '4 步欧拉积分在高频接触段产生末端抖动，增大平滑项后成功率反降',
      metrics: [
        { key: 'Success Rate', value: '61.5%', delta: '-6.5%' },
        { key: 'Infer Hz', value: '35 Hz', delta: '+23 Hz' }
      ],
      body: `## 假设
用线性插值路径的 Flow Matching 替换 DDIM，将采样步数从 16 降至 4。

## 与 LLM Agent 讨论摘要
- Q: 步数降到 4 后是否需要改用 midpoint solver 或增加速度损失？
- A: 建议先在 Sim 中测 4/8/16 步敏感度，并观察末端加速度曲线。

## 实验结论（Dead-end 记录）
推理速度提升明显，但接触切换瞬间加速度尖峰增大；加入二阶差分惩罚后抓取精度下降。暂放弃纯 4-step 方案，留作论文 Ablation 对照。`
    },
    {
      id: 'n03-chunk-tactile',
      title: '分支 B: Action Chunking + 触觉条件编码',
      type: 'hypothesis',
      status: 'promising',
      parents: ['n01-baseline'],
      metrics: [
        { key: 'Success Rate', value: '76.5%', delta: '+8.5%' },
        { key: 'Infer Hz', value: '18 Hz' }
      ],
      body: `## 核心设计
在 Cross-Attention 条件中显式注入历史 4 帧的腕部力/触觉特征，并对重叠 Chunk 采用指数加权 Temporal Ensembling。

## 阶段结果
- 接触类任务成功率提升至 76.5%。
- 物体滑移恢复能力明显改善。`
    },
    {
      id: 'n04-sim2real',
      title: 'Sim2Real 域随机化与延迟补偿验证',
      type: 'discussion',
      status: 'active',
      parents: ['n03-chunk-tactile'],
      metrics: [{ key: 'Target', value: 'Real Robot 20 trials' }],
      body: `## 当前讨论问题
真机控制链路存在约 35ms 观测延迟，计划在训练期加入随机观测滞后（1–2 control steps）并测试动作预测偏移。

## 待执行实验清单
- [ ] 在仿真器中注入 20–50ms 随机延迟测试鲁棒性
- [ ] 绑定实验代码仓分支并记录对应 Commit Diff
- [ ] 录制真机 rollout 视频挂载到本节点`
    }
  ]
  for (const [i, n] of seed.entries()) {
    const { id, ...rest } = n
    const t = new Date(Date.now() + i).toISOString()
    await writeNode(ctx, projectId, id, { ...rest, papers: [], media: [], createdAt: t, updatedAt: t }, {})
  }
  await writeCanvas(
    ctx,
    projectId,
    {},
    {
      positions: {
        'n01-baseline': { x: 60, y: 180 },
        'n02-flow-matching': { x: 430, y: 40 },
        'n03-chunk-tactile': { x: 430, y: 310 },
        'n04-sim2real': { x: 800, y: 310 }
      },
      pinnedPapers: [],
      collapsedNodes: [],
      sections: [],
      direction: 'LR'
    }
  )
}
