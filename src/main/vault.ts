import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import { realpath, lstat } from 'node:fs/promises'
import lockfile from 'proper-lockfile'
import { computeAutoLayout, computeResearchLayout, discussionSlot, PAPER_NODE_W, PAPER_NODE_H, estimatedHeight, nearby, subtreeRightEdge } from '../shared/layout'
import { nodeStatusOption } from '../shared/status'
import {
  cleanJudgment,
  deriveBranchTitle,
  proposalsFor,
  proposalTopic,
  decisionsFor,
  progressAt,
  proposalActionLabel,
  isDiscussion,
  isIdea,
  isWork,
  nodeById,
  owners,
  pendingFor,
  PROPOSAL_ACTIONS,
  receipts
} from '../shared/research'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises'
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
  NodeProposal,
  NodeStatus,
  NodeType,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  ProposalAction,
  ResearchNode,
  RevertResult,
  SaveNodeResult
} from '../shared/types'
import { editDoc, asString, asStringArray, mergeFrontmatter, parseDoc, pickUnknown, stringifyDoc, type ParsedDoc } from './frontmatter'
import { contentRev, priorRevsOf, sameContentSince } from './revs'
import { ChangedOnDisk, verifyRevision, resolveInside, atomicWrite, hashContent, isSafeSegment, moveToTrash, slugify, type TrashFn } from './fsutil'

/** Never fold long strings (paths, ideas) — keeps project.yaml easy to edit and grep by hand */
const YAML_OPTS = { lineWidth: -1 }

export interface VaultCtx {
  vaultPath: string
  paperExists?: (id: string) => Promise<boolean>
  trash: TrashFn
  isRepoTrusted: (repoPath: string) => boolean
}

const NODE_KEYS = [
  'id',
  'title',
  'type',
  'status',
  'frozen',
  'judgment',
  'judgmentAt',
  'proposal',
  'parents',
  'triggeredBy',
  'papers',
  'gitBranch',
  'gitCommit',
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
  ctimeMs: number
  ino: number
  mtimeMs: number
  size: number
  raw: string
  rev: string
  doc?: ParsedDoc
}

interface Transaction {
  root: string
  revisions: Map<string, string | null>
  saved: string[]
  compromised?: Error
}
const transaction = new AsyncLocalStorage<Transaction>()
const fileCache = new Map<string, FileSnap>()

async function readCached(absPath: string): Promise<FileSnap | null> {
  let st
  try {
    st = await lstat(absPath)
    if (st.isSymbolicLink()) throw new Error('请使用普通文件：' + absPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    transaction.getStore()?.revisions.set(absPath, null)
    fileCache.delete(absPath)
    return null
  }
  if (!st.isFile()) return null
  const hit = fileCache.get(absPath)
  if (hit && hit.ino === st.ino && hit.ctimeMs === st.ctimeMs && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    transaction.getStore()?.revisions.set(absPath, hit.rev)
    return hit
  }
  const buf = await readFile(absPath)
  const snap: FileSnap = { ino: st.ino, ctimeMs: st.ctimeMs, mtimeMs: st.mtimeMs, size: st.size, raw: buf.toString('utf-8'), rev: hashContent(buf) }
  transaction.getStore()?.revisions.set(absPath, snap.rev)
  fileCache.set(absPath, snap)
  return snap
}

function docOf(snap: FileSnap): ParsedDoc {
  if (!snap.doc) snap.doc = parseDoc(snap.raw)
  return snap.doc
}

async function writeTracked(absPath: string, content: string, expected?: string | null): Promise<string> {
  const tx = transaction.getStore()
  if (tx?.compromised) throw tx.compromised
  const rev = await atomicWrite(absPath, content, expected === undefined ? tx?.revisions.get(absPath) ?? null : expected)
  tx?.revisions.set(absPath, rev)
  tx?.saved.push(absPath)
  fileCache.delete(absPath)
  return rev
}

export class PartialWrite extends Error {
  constructor(readonly saved: string[], readonly cause: unknown) {
    super('已保存 ' + saved.join('、') + '。未完成后续写入或刷新，请先核对磁盘：' + String(cause))
  }
}

export async function withVaultLock<T>(ctx: Pick<VaultCtx, 'vaultPath'>, fn: () => Promise<T>): Promise<T> {
  const root = await realpath(ctx.vaultPath)
  if (transaction.getStore()?.root === root) return fn()
  return withLock(root, async () => {
    const tx: Transaction = { root, revisions: new Map(), saved: [] }
    const release = await lockfile.lock(root, {
      lockfilePath: join(root, '.ideas-write.lock'),
      stale: 30000, retries: { retries: 45, minTimeout: 40, maxTimeout: 250, factor: 1.3 },
      onCompromised: (err) => { tx.compromised = err }
    })
    try {
      return await transaction.run(tx, fn)
    } catch (error) {
      if (tx.saved.length) throw new PartialWrite(tx.saved, error)
      throw error
    } finally {
      await release()
    }
  })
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

function sanitizeProposal(input: unknown): NodeProposal | undefined {
  if (!isRecord(input)) return undefined
  const rawAction = asString(input.action)?.trim() as ProposalAction | undefined
  const action: ProposalAction = rawAction && PROPOSAL_ACTIONS.includes(rawAction) ? rawAction : 'review'
  const summary = (asString(input.summary) ?? '').trim()
  if (!summary) return undefined
  const id = asString(input.id)?.trim() || undefined
  const topic = asString(input.topic)?.trim() || undefined
  const title = asString(input.title)?.trim() || undefined
  const basis = unique(asStringArray(input.basis))
  const createdAt = asString(input.createdAt) ?? nowIso()
  return {
    ...(id ? { id } : {}),
    ...(topic ? { topic } : {}),
    ...(title ? { title } : {}),
    action,
    author: asString(input.author)?.trim() || 'Agent',
    summary,
    ...(basis.length > 0 ? { basis } : {}),
    createdAt
  }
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
  return { x, y }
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


/* ------------------------------------------------------------------ */
/* Nodes                                                                */
/* ------------------------------------------------------------------ */

type NodeContent = Omit<ResearchNode, 'id' | 'projectId' | 'filePath' | 'rev' | 'extra' | 'authoredAt'>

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
  const rawTriggers = asStringArray(d.triggeredBy)
  const triggeredBy = unique(rawTriggers.map((p) => alias.get(p) ?? p)).filter((p) => p !== fileId)
  const fallbackTime = new Date(snap.mtimeMs).toISOString()
  const frozen = d.frozen === true ? true : undefined
  const judgment = asString(d.judgment)?.trim() || undefined
  const judgmentAt = judgment ? asString(d.judgmentAt) : undefined
  const proposal = sanitizeProposal(d.proposal)
  return {
    id: fileId,
    projectId,
    title: asString(d.title) ?? /^#\s+(.+)$/m.exec(doc.body)?.[1]?.trim() ?? fileId,
    type: String(d.type).toLowerCase() === 'work' ? 'experiment' : NODE_TYPES.includes(d.type as NodeType) ? (d.type as NodeType) : 'hypothesis',
    status: NODE_STATUS_LIST.includes(d.status as NodeStatus) ? (d.status as NodeStatus) : 'active',
    ...(frozen ? { frozen } : {}),
    ...(judgment ? { judgment } : {}),
    ...(judgmentAt ? { judgmentAt } : {}),
    ...(proposal ? { proposal } : {}),
    parents: unique(rawParents.map((p) => alias.get(p) ?? p)).filter((p) => p !== fileId),
    ...(triggeredBy.length > 0 ? { triggeredBy } : {}),
    papers: unique(asStringArray(d.papers)),
    gitBranch: asString(d.gitBranch),
    gitCommit: asString(d.gitCommit),
    failureReason: asString(d.failureReason),
    metrics: sanitizeMetrics(d.metrics),
    media: sanitizeMedia(d.media),
    body: doc.body,
    filePath,
    authoredAt: asString(d.createdAt),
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
  baseData: Record<string, unknown>,
  previous?: ResearchNode,
  extraChanges: Record<string, unknown> = {}
): Promise<ResearchNode> {
  const filePath = join(nodesDirOf(ctx, projectId), `${fileId}.md`)
  const metrics = sanitizeMetrics(content.metrics)
  const media = sanitizeMedia(content.media)
  const triggeredBy = content.triggeredBy?.length ? unique(content.triggeredBy) : undefined
  const proposal = sanitizeProposal(content.proposal)
  const judgment = content.judgment?.trim() || undefined
  const judgmentAt = judgment ? content.judgmentAt || content.updatedAt : undefined
  const frozen = content.frozen ? true : undefined
  const known: Record<string, unknown> = {
    id: fileId,
    title: content.title,
    type: content.type,
    status: content.status,
    frozen,
    judgment,
    judgmentAt,
    proposal,
    parents: content.parents,
    triggeredBy,
    papers: content.papers,
    gitBranch: content.gitBranch || undefined,
    gitCommit: content.gitCommit || undefined,
    failureReason: content.failureReason || undefined,
    metrics: metrics.length > 0 ? metrics : undefined,
    media: media.length > 0 ? media : undefined,
    createdAt: content.createdAt,
    updatedAt: content.updatedAt,
    parent: undefined
  }
  let raw: string
  if (previous) {
    const disk = await readCached(filePath)
    if (!disk || disk.rev !== previous.rev) throw new ChangedOnDisk(filePath, disk?.rev ?? null)
    const fields: Record<string, unknown> = { ...extraChanges }
    for (const key of new Set([...Object.keys(previous), ...Object.keys(content)]) as Set<keyof NodeContent>) {
      if (key === 'body' || key === 'createdAt' || key === 'updatedAt' || !(key in known)) continue
      if (!isDeepStrictEqual(previous[key], content[key])) fields[key] = known[key]
    }
    if (Array.isArray(baseData.parents) && !isDeepStrictEqual(asStringArray(baseData.parents), previous.parents)) {
      fields.parents = content.parents
    }
    if ('parents' in fields) fields.parent = undefined
    if (isSafeSegment(baseData.id) && baseData.id !== fileId && existsSync(join(nodesDirOf(ctx, projectId), baseData.id + '.md'))) fields.id = fileId
    if (baseData.updatedAt) fields.updatedAt = content.updatedAt
    raw = editDoc(disk.raw, fields, content.body)
  } else {
    raw = stringifyDoc(mergeFrontmatter(baseData, known, NODE_KEYS), content.body)
  }
  const parsed = parseDoc(raw)
  const rev = await writeTracked(filePath, raw, previous?.rev ?? null)
  return {
    ...content,
    ...(frozen ? { frozen: true } : { frozen: undefined }),
    ...(judgment ? { judgment, judgmentAt } : { judgment: undefined, judgmentAt: undefined }),
    ...(proposal ? { proposal } : { proposal: undefined }),
    ...(triggeredBy ? { triggeredBy } : { triggeredBy: undefined }),
    metrics,
    media,
    authoredAt: asString(parsed.data.createdAt),
    id: fileId,
    projectId,
    filePath,
    rev,
    extra: pickUnknown(parsed.data, NODE_KEYS)
  }
}

function contentOf(node: ResearchNode): NodeContent {
  const { id: _id, projectId: _p, filePath: _f, rev: _r, extra: _e, authoredAt: _a, ...rest } = node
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
  const full = slugify(title, 48)
  const cut = full.length > 20 ? full.lastIndexOf('-', 20) : -1
  const slug = full.length <= 20 ? full : cut >= 8 ? full.slice(0, cut) : full.slice(0, 20).replace(/-+$/, '')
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
    const upstream = nodes.get(cur)
    if (upstream) stack.push(...upstream.parents, ...(upstream.triggeredBy ?? []))
  }
  return false
}

function applyPatch(node: ResearchNode, patch: NodePatch, all: ResearchNode[]): NodeContent {
  const out = contentOf(node)
  const s = patch.set ?? {}
  if (typeof s.title === 'string') out.title = s.title.trim() || node.title
  if (s.type && NODE_TYPES.includes(s.type)) out.type = s.type
  if (s.status && NODE_STATUS_LIST.includes(s.status)) out.status = s.status
  if (typeof s.frozen === 'boolean') out.frozen = s.frozen ? true : undefined
  if (s.judgment !== undefined) {
    const j = s.judgment == null ? '' : cleanJudgment(String(s.judgment))
    out.judgment = j || undefined
    out.judgmentAt = j ? (s.judgmentAt || nowIso()) : undefined
  } else if (s.judgmentAt !== undefined) {
    out.judgmentAt = s.judgmentAt || undefined
  }
  if (typeof s.body === 'string') out.body = s.body
  for (const key of ['gitBranch', 'gitCommit', 'failureReason'] as const) {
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
    if (!byId.has(p)) throw new Error('上游节点不存在，请重新选择')
    if (p === node.id) throw new Error('不能形成循环连线')
    if (parents.includes(p)) continue
    if (isAncestor(byId, node.id, p)) throw new Error('不能形成循环连线')
    parents.push(p)
  }
  if (patch.removeParents?.length) parents = parents.filter((p) => !patch.removeParents!.includes(p))
  out.parents = parents

  let triggers = [...(out.triggeredBy ?? [])]
  for (const t of patch.addTriggers ?? []) {
    if (!byId.has(t)) throw new Error('触发来源节点不存在，请重新选择')
    if (t === node.id) throw new Error('不能将节点连接到自身')
    if (triggers.includes(t)) continue
    if (isAncestor(byId, node.id, t)) throw new Error('触发关系不能形成循环')
    triggers.push(t)
  }
  if (patch.removeTriggers?.length) triggers = triggers.filter((t) => !patch.removeTriggers!.includes(t))
  out.triggeredBy = triggers.length > 0 ? triggers : undefined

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
      if (!isRecord(parsed)) throw new Error()
      raw = parsed
    } catch {
      if (transaction.getStore()) throw new Error('canvas.json 无法解析，请先修复画布文件')
      raw = {}
    }
  }
  return { raw, canvas: normalizeCanvas(raw, alias) }
}

async function writeCanvas(ctx: VaultCtx, projectId: string, raw: Record<string, unknown>, canvas: CanvasState): Promise<void> {
  const out = { ...raw }
  const original = normalizeCanvas(raw, new Map())
  for (const key of Object.keys(canvas) as (keyof CanvasState)[]) {
    if (!Object.keys(raw).length || !isDeepStrictEqual(canvas[key], original[key])) out[key] = canvas[key]
  }
  if (isRecord(raw.positions) && isRecord(out.positions) && raw.positions !== out.positions) {
    for (const [id, pos] of Object.entries(raw.positions)) {
      if (isDeepStrictEqual(original.positions[id], canvas.positions[id])) out.positions[id] = pos
    }
  }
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
    if (isDeepStrictEqual(a, b) || !isDeepStrictEqual(current.positions[k], a)) continue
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
  for (const name of ['nodes', 'handoffs']) {
    await resolveInside(ctx.vaultPath, join('projects', projectId, name))
  }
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
  input: { title: string; kind?: ProjectKind; coreIdea?: string; description?: string; status?: ProjectStatus; papers?: string[]; tags?: string[]; empty?: boolean }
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

  const positions: CanvasState['positions'] = {}
  if (!input.empty) {
    const rootId = 'n01-root'
    await writeNode(
      ctx,
      id,
      rootId,
      {
        title: kind === 'mindmap' ? title : '研究起点 / 核心假设',
        type: kind === 'mindmap' ? 'milestone' : 'hypothesis',
        status: 'active',
        parents: [],
        papers: [...papers],
        metrics: [],
        media: [],
        body: kind === 'mindmap' ? '' : coreIdea,
        createdAt: now,
        updatedAt: now
      },
      {}
    )
    positions[rootId] = { x: 340, y: 180 }
  }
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
  const parent = input.deriveFrom ? nodeById(project, input.deriveFrom) : undefined
  if (parent && isWork(parent)) throw new Error('请从对应 Idea 留新版本')
  const parents = parent ? [parent.id] : unique(asStringArray(input.parents))
  for (const id of parents) nodeById(project, id)
  await mkdir(nodesDirOf(ctx, projectId), { recursive: true })
  const existing = new Set((await readdir(nodesDirOf(ctx, projectId))).map((f) => f.replace(/\.md$/i, '')))
  const title = String(input.title ?? '').trim() || '新想法'
  const id = nextNodeId(existing, title)
  const now = nowIso()
  const work = !parent && input.type === 'experiment'
  const discussion = !parent && input.type === 'discussion'
  const triggeredBy = unique(asStringArray(input.triggeredBy)).filter((t) => t !== id)
  if (triggeredBy.length > 0) {
    if (work || discussion) throw new Error('只有 Idea 方案节点可以设置触发来源工作')
    for (const tid of triggeredBy) {
      const src = nodeById(project, tid)
      if (project.kind === 'research' && !isWork(src)) throw new Error('触发虚线来源必须是 Work 工作节点')
    }
  }
  const body = input.body ?? parent?.body ?? ''
  // A derived version that copies the parent text keeps its source; a rewritten one does not.
  const copied = parent && input.body === undefined ? parent : undefined
  const media = sanitizeMedia(input.media)
  const metadata = {
    identity: randomUUID(),
    ideasWork: work || undefined,
    derivedFrom: parent ? { id: parent.id, rev: parent.rev } : undefined,
    sourcePath: input.sourcePath ?? copied?.extra?.sourcePath,
    sourceAssets: input.sourceAssets ?? copied?.extra?.sourceAssets,
    unresolved: input.unresolved ?? copied?.extra?.unresolved,
    summary: input.summary?.trim() || copied?.extra?.summary,
    result: input.result?.trim() || undefined
  }
  const { alias } = await loadNodes(ctx, projectId)
  const file = await readCanvas(ctx, projectId, alias)
  const { positions, pinnedPapers, direction } = file.canvas
  const collapsedSet = new Set(file.canvas.collapsedNodes)
  const missing = [...project.nodes.map((n) => n.id), ...pinnedPapers.map((p) => 'paper:' + p)]
    .filter((id) => !positions[id])
  const implicit = missing.length
    ? project.kind === 'research'
      ? computeResearchLayout(project.nodes, pinnedPapers, estimatedHeight, collapsedSet)
      : computeAutoLayout(project.nodes, pinnedPapers, direction, estimatedHeight)
    : {}
  const occupied = { ...implicit, ...positions }
  const anchor = parents.length ? nodeById(project, parents[0]) : undefined
  const base = anchor && occupied[anchor.id]
  const explicitPos = sanitizePosition(input.position)
  const start = explicitPos ?? (base && anchor
    ? work
      ? { x: base.x, y: base.y + estimatedHeight(anchor) + 54 }
      : {
          x:
            project.kind === 'research'
              ? Math.round(subtreeRightEdge(project.nodes, occupied, anchor.id, collapsedSet) + 96)
              : base.x + 420,
          y: base.y
        }
    : { x: 400, y: 120 })
  const pos =
    explicitPos ??
    (discussion && base && anchor
      ? discussionSlot(occupied, project.nodes, anchor, base, estimatedHeight({ body, media }))
      : nearby(occupied, project.nodes, start, work ? 'down' : 'right', estimatedHeight({ body, media })))
  if (parent) await verifyRevision(parent.filePath, parent.rev)
  const node = await writeNode(ctx, projectId, id, {
    title, type: parent ? 'hypothesis' : NODE_TYPES.includes(input.type) ? input.type : 'hypothesis',
    failureReason: input.failureReason?.trim(),
    status: input.status && NODE_STATUS_LIST.includes(input.status) ? input.status : 'active',
    parents,
    ...(triggeredBy.length > 0 ? { triggeredBy } : {}),
    papers: parent?.papers ?? unique(asStringArray(input.papers)),
    gitBranch: asString(input.gitBranch), gitCommit: asString(input.gitCommit),
    metrics: sanitizeMetrics(input.metrics), media, body, createdAt: now, updatedAt: now
  }, metadata)
  const positionsPatch = Object.fromEntries(missing.map((id) => [id, implicit[id]]))
  const after = applyCanvasPatch(file.canvas, { positions: { ...positionsPatch, [id]: pos } })
  await writeCanvas(ctx, projectId, file.raw, after)
  const record: ChangeRecord = {
    projectId,
    label: triggeredBy.length > 0 ? '催生新版本' : discussion ? '新建讨论' : parent ? '保留新版本' : work ? '开展工作' : '新建节点',
    nodes: [{ id, before: null, after: node }],
    canvas: { before: file.canvas, after }
  }
  return { record, project: await mustLoadProject(ctx, projectId), nodeId: id }
}

export async function preserveDraft(ctx: VaultCtx, projectId: string, nodeId: string, patch: NodePatch): Promise<string> {
  assertProjectId(projectId)
  assertNodeId(nodeId)
  const path = await resolveInside(ctx.vaultPath, join('.ideas-conflicts', projectId, nodeId, randomUUID() + '.md'))
  const { body, ...fields } = patch.set ?? {}
  await atomicWrite(path, stringifyDoc({ nodeId, ...fields, expected: patch.expect, review: patch.review, summary: patch.summary, result: patch.result }, body ?? ''), null)
  return path
}

function writeProposals(next: NodeContent, extra: Record<string, unknown>, list: NodeProposal[]): void {
  next.proposal = list[0]
  extra.otherProposals = list.length > 1 ? list.slice(1) : undefined
}

function nextProposalId(existing: NodeProposal[]): string {
  let max = 0
  for (const p of existing) {
    const m = /^p(\d+)$/.exec(p.id ?? '')
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `p${max + 1}`
}

function matchProposalRef(list: NodeProposal[], ref: string): number {
  const byId = list.findIndex((p) => p.id === ref)
  if (byId >= 0) return byId
  const num = Number(ref)
  if (Number.isInteger(num) && num >= 1 && num <= list.length) return num - 1
  return -1
}

// Manage independent decision groups on a node while preserving multi-model opinions per topic.
function updateReview(
  node: ResearchNode,
  next: NodeContent,
  patch: NodePatch,
  extra: Record<string, unknown>
): { branchProposal?: NodeProposal; note?: string } {
  const pending = proposalsFor(node)
  if (
    (patch.set?.proposal !== undefined || patch.resolveProposal !== undefined || patch.dropProposal !== undefined) &&
    node.extra?.otherProposals !== undefined &&
    (!Array.isArray(node.extra.otherProposals) || pending.length !== node.extra.otherProposals.length + 1)
  ) {
    throw new Error('意见记录格式异常，请先核对原卡 ' + node.id)
  }

  let list = [...pending]
  let listChanged = false

  // 1. Silent drop of expired / obsolete proposal(s)
  if (patch.dropProposal !== undefined) {
    if (patch.dropProposal === 'all') {
      if (list.length > 0) {
        list = []
        listChanged = true
      }
    } else {
      const idx = matchProposalRef(list, patch.dropProposal)
      if (idx < 0) throw new Error('未找到要清理的建议：' + patch.dropProposal)
      list.splice(idx, 1)
      listChanged = true
    }
  }

  // 2. Incoming proposal: supersede same author+topic (or explicit --replace) instead of piling up stale items
  const incoming = sanitizeProposal(patch.set?.proposal)
  if (incoming) {
    const id = incoming.id || nextProposalId(list)
    const normalized: NodeProposal = {
      ...incoming,
      id,
      topic: incoming.topic || proposalTopic({ ...incoming, id }, list.length)
    }
    if (patch.replaceProposal) {
      const idx = matchProposalRef(list, patch.replaceProposal)
      if (idx < 0) throw new Error('未找到要替换的建议：' + patch.replaceProposal)
      const prev = list[idx]
      list[idx] = { ...normalized, id: prev.id || normalized.id, topic: incoming.topic || prev.topic || normalized.topic }
      listChanged = true
    } else {
      const sameAuthorTopic = list.findIndex(
        (p, i) => (p.author || 'Agent') === (normalized.author || 'Agent') && proposalTopic(p, i) === normalized.topic
      )
      if (sameAuthorTopic >= 0) {
        const prev = list[sameAuthorTopic]
        const duplicate =
          prev.action === normalized.action &&
          prev.summary === normalized.summary &&
          prev.title === normalized.title &&
          isDeepStrictEqual(prev.basis, normalized.basis)
        if (!duplicate) {
          list[sameAuthorTopic] = { ...normalized, id: prev.id || normalized.id }
          listChanged = true
        }
      } else {
        const duplicate = list.some(
          (p) =>
            p.action === normalized.action &&
            p.summary === normalized.summary &&
            p.title === normalized.title &&
            p.author === normalized.author &&
            isDeepStrictEqual(p.basis, normalized.basis)
        )
        if (!duplicate) {
          list.push(normalized)
          listChanged = true
        }
      }
    }
  }

  if (listChanged) writeProposals(next, extra, list)

  // 3. Explicit resolution / dismissal (scoped to the chosen proposal's topic!)
  const choice = patch.resolveProposal ?? (patch.set?.proposal === null ? 'dismiss' : undefined)
  const note = patch.decisionNote?.trim()
  let resolvedGroup: NodeProposal[] = []
  let chosenInGroup: number | undefined
  let branchProposal: NodeProposal | undefined

  if (choice !== undefined && list.length) {
    const selected = choice === 'dismiss' ? undefined : list[choice]
    if (choice !== 'dismiss' && !selected) throw new Error('请选择当前待复核意见')
    const targetTopic =
      selected ? (patch.proposalTopic || proposalTopic(selected, choice as number)) : patch.proposalTopic?.trim()

    if (selected) {
      if (isDiscussion(node) && ['adopt', 'abandon'].includes(selected.action)) throw new Error('讨论不设路线状态')
      switch (selected.action) {
        case 'freeze':
          next.frozen = true
          break
        case 'unfreeze':
          next.frozen = undefined
          break
        case 'adopt':
          next.status = 'merged'
          break
        case 'abandon':
          next.status = 'abandoned'
          next.failureReason = note || selected.summary
          break
        case 'branch':
          branchProposal = selected
          break
      }
    }

    if (targetTopic) {
      const remaining: NodeProposal[] = []
      list.forEach((p, idx) => {
        if (proposalTopic(p, idx) === targetTopic) {
          if (selected && idx === choice) chosenInGroup = resolvedGroup.length
          resolvedGroup.push(p)
        } else {
          remaining.push(p)
        }
      })
      if (resolvedGroup.length === 0) throw new Error('未找到对应主题的待复核意见')
      list = remaining
    } else {
      resolvedGroup = list
      list = []
    }
    writeProposals(next, extra, list)
  } else if (choice !== undefined && choice !== 'dismiss') {
    throw new Error('当前没有待复核意见')
  }

  // 4. Auto-sync chat/direct decisions: if researcher already froze/adopted/abandoned via `update`,
  // automatically archive the fulfilled `'route'` proposal without requiring a second click in the UI!
  if (choice === undefined && !incoming && patch.dropProposal === undefined && list.length > 0) {
    const fulfilledAction: ProposalAction | null =
      next.frozen && !node.frozen
        ? 'freeze'
        : !next.frozen && node.frozen
          ? 'unfreeze'
          : next.status === 'merged' && node.status !== 'merged'
            ? 'adopt'
            : next.status === 'abandoned' && node.status !== 'abandoned'
              ? 'abandon'
              : null
    if (fulfilledAction) {
      const hasMatchingRoute = list.some((p, i) => proposalTopic(p, i) === 'route' && p.action === fulfilledAction)
      if (hasMatchingRoute) {
        const remaining: NodeProposal[] = []
        list.forEach((p, i) => {
          if (proposalTopic(p, i) === 'route') {
            if (chosenInGroup === undefined && p.action === fulfilledAction) chosenInGroup = resolvedGroup.length
            resolvedGroup.push(p)
          } else {
            remaining.push(p)
          }
        })
        list = remaining
        writeProposals(next, extra, list)
      }
    }
  }

  const changes: string[] = []
  if (next.status !== node.status) changes.push(nodeStatusOption(next.status).label)
  if (!!next.frozen !== !!node.frozen) changes.push(next.frozen ? '冻结' : '解冻')
  const judgmentChanged = next.judgment !== node.judgment
  if (judgmentChanged) changes.push(next.judgment ? '更新判断' : '清除判断')
  const reviewed = resolvedGroup.length > 0
  if (reviewed && !changes.length) {
    changes.push(
      chosenInGroup !== undefined ? proposalActionLabel(resolvedGroup[chosenInGroup].action).applyLabel : '保留原状'
    )
  }
  if (!changes.length) return { branchProposal, note }
  const log = decisionsFor(node)
  if (node.extra?.decisions !== undefined && (!Array.isArray(node.extra.decisions) || log.length !== node.extra.decisions.length)) {
    throw new Error('已有 decisions 字段格式不兼容，已保留原卡 ' + node.id)
  }
  // Rewording a judgment minutes after writing it is one decision, not two.
  const last = log.at(-1)
  const reword = changes.length === 1 && judgmentChanged && next.judgment && !reviewed && !note && last &&
    last.action === '更新判断' && !last.proposals && !last.note &&
    Date.parse(next.updatedAt) - Date.parse(last.at) < 15 * 60_000
  if (reword) {
    extra.decisions = [...log.slice(0, -1), { ...last, at: next.updatedAt, judgment: next.judgment }]
    return { branchProposal, note }
  }
  extra.decisions = [
    ...log,
    {
      at: next.updatedAt,
      action: changes.join(' · '),
      note: note || (next.status === 'abandoned' && node.status !== next.status ? next.failureReason : undefined),
      ...(reviewed ? { proposals: resolvedGroup, chosen: chosenInGroup } : {}),
      ...(judgmentChanged ? { previousJudgment: node.judgment, judgment: next.judgment } : {})
    }
  ]
  return { branchProposal, note }
}

function trackProgress(node: ResearchNode, next: NodeContent, extra: Record<string, unknown>) {
  if (!isWork(node)) return
  const resultChanged = 'result' in extra
  if (resultChanged) extra.resultReceipt = receipts(next).filter((r) => r.work === node.id).at(-1)?.key
  const changed = resultChanged || next.body !== node.body || !isDeepStrictEqual(next.metrics, node.metrics)
  extra.progressAt = changed ? next.updatedAt : progressAt(node)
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
  const project = await mustLoadProject(ctx, projectId)
  const node = nodeById(project, nodeId)
  const conflict = async (): Promise<SaveNodeResult> => {
    const candidate = await preserveDraft(ctx, projectId, nodeId, { ...patch, expect: expectedRev })
    const current = (await loadNodes(ctx, projectId)).nodes.find((n) => n.id === nodeId)
    if (!current) throw new Error('目标已删除或改名，候选稿保存在 ' + candidate)
    return { ok: false, conflict: true, current, candidate }
  }
  // Picking, replacing or dropping proposals refers to the list the caller saw: that stays strict.
  const queueBound = patch.resolveProposal !== undefined || patch.dropProposal !== undefined || patch.replaceProposal !== undefined
  if (expectedRev !== undefined && node.rev !== expectedRev && (queueBound || !sameContentSince(node, expectedRev))) return conflict()
  if (project.kind === 'research' && isIdea(node) && patch.addParents?.some((id) => isWork(nodeById(project, id)))) {
    throw new Error('工作与 Idea 之间请使用触发虚线，实线父级仅用于同轴演进')
  }
  if (patch.addTriggers?.length) {
    if (!isIdea(node)) throw new Error('只有 Idea 方案节点可以关联来源工作（虚线触发）')
    for (const tid of patch.addTriggers) {
      const src = nodeById(project, tid)
      if (project.kind === 'research' && !isWork(src)) throw new Error('请从 Work 工作节点连出触发虚线到 Idea')
      if (project.kind === 'research' && owners(project, src).some((o) => o.id === node.id)) {
        throw new Error('该工作已隶属于此 Idea；请连向另一版 Idea 表达催生修订')
      }
    }
  }
  if (patch.addPapers?.length) {
    if (isWork(node) || (project.kind === 'research' && isDiscussion(node))) {
      const owner = owners(project, node).map((o) => o.id)
      throw new Error('论文只关联 Idea' + (owner.length ? '：该节点属于 ' + owner.join('、') + '，请关联到对应 Idea，并在正文说明它与本工作的关系' : ''))
    }
    for (const id of patch.addPapers) {
      if (!id || !await ctx.paperExists?.(id)) throw new Error('论文不存在，请先导入：' + id)
    }
  }
  const next = applyPatch(node, patch, project.nodes)
  const pins = (patch.addPapers ?? []).filter((id) => !project.canvas.pinnedPapers.includes(id))
  const extra: Record<string, unknown> = {}
  next.updatedAt = nowIso()
  const { branchProposal, note: branchNote } = updateReview(node, next, patch, extra)
  if (patch.summary !== undefined) extra.summary = patch.summary.trim() || undefined
  if (patch.result !== undefined) extra.result = patch.result ? patch.result.trim() || undefined : undefined
  if (patch.review?.length) {
    const pending = pendingFor(project, node)
    const prior = asStringArray(node.extra?.reviewedResults)
    if (isWork(node) || patch.review.some((id) => !pending.some((r) => r.key === id) && !prior.includes(id))) {
      throw new Error('复核标识与当前 Idea 不匹配，请重新读取 context')
    }
    extra.reviewedResults = unique([...prior, ...patch.review])
  }
  if (sameContent(next, contentOf(node)) && !Object.keys(extra).length && !pins.length) {
    return { ok: true, record: emptyRecord(projectId, label), project }
  }
  trackProgress(node, next, extra)
  const nodeChanged = !(sameContent(next, contentOf(node)) && !Object.keys(extra).length)
  if (nodeChanged) {
    const before = contentRev(node)
    const prior = priorRevsOf(node)
    if (before === contentRev({ ...next, extra: { ...node.extra, ...extra } })) {
      extra.priorRevs = { content: before, revs: [node.rev, ...(prior?.content === before ? prior.revs : [])].slice(0, 8) }
    } else if (node.extra?.priorRevs !== undefined) {
      extra.priorRevs = undefined
    }
  }
  let after: ResearchNode
  try {
    const base = (await currentFrontmatter(node.filePath)) ?? {}
    after = nodeChanged ? await writeNode(ctx, projectId, node.id, next, base, node, extra) : node
  } catch (error) {
    if (error instanceof ChangedOnDisk) return conflict()
    throw error
  }
  const record: ChangeRecord = { projectId, label, nodes: node === after ? [] : [{ id: node.id, before: node, after }] }
  let createdNodeId: string | undefined
  if (branchProposal) {
    const sourceIdea = isIdea(node) ? node : owners(project, node)[0] ?? node
    const workTriggers = unique(
      (branchProposal.basis ?? []).filter((bid) => {
        const bn = project.nodes.find((x) => x.id === bid)
        return Boolean(bn && isWork(bn))
      })
    )
    const branchTitle = deriveBranchTitle(branchProposal)
    const branchBody = [
      '## 分支缘由',
      '',
      branchProposal.summary,
      ...(branchNote ? ['', `> 研究者决定说明：${branchNote}`] : []),
      ...(workTriggers.length ? ['', `依据工作：${workTriggers.join('、')}`] : []),
      ''
    ].join('\n')
    const created = await createNodeImpl(ctx, {
      projectId,
      title: branchTitle,
      type: 'hypothesis',
      parents: [sourceIdea.id],
      deriveFrom: sourceIdea.id,
      triggeredBy: workTriggers.length > 0 ? workTriggers : undefined,
      papers: [...sourceIdea.papers],
      summary: branchProposal.summary,
      body: branchBody
    })
    createdNodeId = created.nodeId
    record.nodes.push(...created.record.nodes)
    if (created.record.canvas) record.canvas = created.record.canvas
  }
  if (pins.length) {
    const { alias } = await loadNodes(ctx, projectId)
    const { raw, canvas } = await readCanvas(ctx, projectId, alias)
    const positions = { ...canvas.positions }
    const missing = project.nodes.filter((n) => !positions[n.id])
    if (missing.length) {
      const layout =
        project.kind === 'research'
          ? computeResearchLayout(project.nodes, canvas.pinnedPapers, estimatedHeight, new Set(canvas.collapsedNodes))
          : computeAutoLayout(project.nodes, canvas.pinnedPapers, canvas.direction, estimatedHeight)
      for (const n of missing) positions[n.id] = layout[n.id]
    }
    const base = positions[node.id]
    const colX = Math.round(base.x - 320)
    for (const id of pins) {
      const key = 'paper:' + id
      positions[key] ??= nearby(positions, project.nodes, { x: colX, y: Math.round(base.y) }, 'down', PAPER_NODE_H, PAPER_NODE_W, 'vertical', true)
    }
    const pinned = applyCanvasPatch(canvas, { positions, pinPapers: pins })
    await writeCanvas(ctx, projectId, raw, pinned)
    record.canvas = { before: record.canvas?.before ?? canvas, after: pinned }
  }
  return { ok: true, record, project: await mustLoadProject(ctx, projectId), ...(createdNodeId ? { createdNodeId } : {}) }
}

export function updateBody(ctx: VaultCtx, projectId: string, nodeId: string, body: string, expect: string,
  options: Pick<NodePatch, 'summary' | 'review'> = {}): Promise<SaveNodeResult> {
  if (!expect) throw new Error('请先读取 context --json 取得 rev')
  return withVaultLock(ctx, () => patchNodeInternal(ctx, projectId, nodeId, { set: { body }, ...options }, '修订正文', expect))
}

export function updateNodeSafe(
  ctx: VaultCtx,
  projectId: string,
  nodeId: string,
  patch: NodePatch,
  expect: string,
  label = '更新节点'
): Promise<SaveNodeResult> {
  if (!expect) throw new Error('请先读取 context --json 取得 rev')
  return withVaultLock(ctx, () => patchNodeInternal(ctx, projectId, nodeId, patch, label, expect))
}

async function patchNodeImpl(
  ctx: VaultCtx,
  projectId: string,
  nodeId: string,
  patch: NodePatch,
  label = '修改节点'
): Promise<MutationResult> {
  const res = await patchNodeInternal(ctx, projectId, nodeId, patch, label, patch.expect)
  if (!res.ok) throw new Error('节点已变化，候选稿保存在 ' + res.candidate)
  return { record: res.record, project: res.project, ...(res.createdNodeId ? { createdNodeId: res.createdNodeId } : {}) }
}

async function saveNodeImpl(
  ctx: VaultCtx,
  projectId: string,
  node: ResearchNode,
  baseRev: string
): Promise<SaveNodeResult> {
  const project = await mustLoadProject(ctx, projectId)
  const current = project.nodes.find((n) => n.id === node.id)
  const set = {
    title: node.title,
    type: node.type,
    status: node.status,
    frozen: Boolean(node.frozen),
    judgment: node.judgment ?? null,
    judgmentAt: node.judgment ? (node.judgmentAt ?? null) : null,
    body: node.body,
    gitBranch: node.gitBranch ?? null,
    gitCommit: node.gitCommit ?? null,
    failureReason: node.failureReason ?? null,
    metrics: node.metrics,
    media: node.media
  }
  const curSummary = typeof current?.extra?.summary === 'string' ? current.extra.summary : ''
  const nextSummary = typeof node.extra?.summary === 'string' ? node.extra.summary : ''
  const curResult = typeof current?.extra?.result === 'string' ? current.extra.result : ''
  const nextResult = typeof node.extra?.result === 'string' ? node.extra.result : ''
  if (!current || (current.rev !== baseRev && !sameContentSince(current, baseRev))) {
    const candidate = await preserveDraft(ctx, projectId, node.id, { set, expect: baseRev, summary: nextSummary, result: nextResult })
    if (!current) throw new Error('目标已删除或改名，候选稿保存在 ' + candidate)
    return { ok: false, conflict: true, current, candidate }
  }
  const patch: NodePatch = {
    set,
    ...(nextSummary !== curSummary ? { summary: nextSummary } : {}),
    ...(nextResult !== curResult ? { result: nextResult || null } : {})
  }
  return patchNodeInternal(ctx, projectId, node.id, patch, '编辑节点', baseRev)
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
    await verifyRevision(n.filePath, n.rev)
    await moveToTrash(n.filePath, ctx.trash, ctx.vaultPath)
    changes.push({ id: n.id, before: n, after: null })
  }
  for (const n of nodes) {
    const parentHit = n.parents.some((p) => toDelete.has(p))
    const triggerHit = (n.triggeredBy ?? []).some((t) => toDelete.has(t))
    if (toDelete.has(n.id) || (!parentHit && !triggerHit)) continue
    const next = contentOf(n)
    next.parents = n.parents.filter((p) => !toDelete.has(p))
    if (triggerHit) {
      const kept = (n.triggeredBy ?? []).filter((t) => !toDelete.has(t))
      next.triggeredBy = kept.length > 0 ? kept : undefined
    }
    next.updatedAt = nowIso()
    const base = (await currentFrontmatter(n.filePath)) ?? {}
    const after = await writeNode(ctx, projectId, n.id, next, base, n)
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
  const protectedIds = new Set<string>()
  const inverse: NodeChange[] = []

  for (const change of record.nodes) {
    assertNodeId(change.id)
    const cur = current.get(change.id) ?? null
    const expectedRev = change.after?.rev ?? null
    if ((cur?.rev ?? null) !== expectedRev) {
      protectedIds.add(change.id)
      conflicts.push(change.after?.title || change.before?.title || change.id)
      continue
    }
    if (change.before === null) {
      if (cur) {
        await verifyRevision(cur.filePath, cur.rev)
        await moveToTrash(cur.filePath, ctx.trash, ctx.vaultPath)
        inverse.push({ id: change.id, before: cur, after: null })
      }
      continue
    }
    const base = cur ? ((await currentFrontmatter(cur.filePath)) ?? {}) : (change.before.extra ?? {})
    // These editable fields live outside NodeContent. Undo only fields changed by this edit.
    const extra: Record<string, unknown> = {}
    for (const key of ['summary', 'result', 'reviewedResults', 'decisions', 'otherProposals', 'progressAt', 'resultReceipt']) {
      if (cur && !isDeepStrictEqual(cur.extra?.[key], change.before.extra?.[key])) extra[key] = change.before.extra?.[key]
    }
    const restored = await writeNode(ctx, projectId, change.id, contentOf(change.before), base, cur ?? undefined, extra)
    inverse.push({ id: change.id, before: cur, after: restored })
  }

  const out: ChangeRecord = { projectId, label: record.label, nodes: inverse }
  if (record.canvas) {
    const { alias } = await loadNodes(ctx, projectId)
    const file = await readCanvas(ctx, projectId, alias)
    const merged = revertCanvasChange(file.canvas, record.canvas.before, record.canvas.after)
    for (const id of protectedIds) {
      if (file.canvas.positions[id]) merged.positions[id] = file.canvas.positions[id]
      else delete merged.positions[id]
    }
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

async function setNodesFrozenImpl(
  ctx: VaultCtx,
  projectId: string,
  nodeIds: string[],
  frozen: boolean
): Promise<MutationResult> {
  assertProjectId(projectId)
  const project = await mustLoadProject(ctx, projectId)
  const targetIds = unique(nodeIds.filter((id) => isSafeSegment(id)))
  const changes: NodeChange[] = []
  const now = nowIso()
  const originals = new Map<string, string>()
  let refreshed: ProjectRecord
  try {
    for (const id of targetIds) {
      const node = nodeById(project, id)
      if (Boolean(node.frozen) === frozen) continue
      const disk = await readCached(node.filePath)
      if (!disk || disk.rev !== node.rev) throw new ChangedOnDisk(node.filePath, disk?.rev ?? null)
      originals.set(node.filePath, disk.raw)
      const next = contentOf(node)
      next.frozen = frozen ? true : undefined
      next.updatedAt = now
      const extra: Record<string, unknown> = {}
      updateReview(node, next, {}, extra)
      trackProgress(node, next, extra)
      const after = await writeNode(ctx, projectId, node.id, next, docOf(disk).data, node, extra)
      changes.push({ id: node.id, before: node, after })
    }
    refreshed = await mustLoadProject(ctx, projectId)
  } catch (error) {
    const tx = transaction.getStore()
    const failed: string[] = []
    for (const { after } of changes.reverse()) {
      if (!after) continue
      try {
        // Never overwrite intervening external edits when restoring the original bytes.
        const rev = await atomicWrite(after.filePath, originals.get(after.filePath)!, after.rev)
        fileCache.delete(after.filePath)
        tx?.revisions.set(after.filePath, rev)
        if (tx) tx.saved = tx.saved.filter((file) => file !== after.filePath)
      } catch { failed.push(after.id) }
    }
    if (failed.length) throw new Error('批量操作回滚未完成，请核对 ' + failed.join('、') + '。' + String(error))
    throw error
  }
  const label = frozen ? (changes.length > 1 ? `冻结 ${changes.length} 个节点` : '冻结节点') : (changes.length > 1 ? `解冻 ${changes.length} 个节点` : '解冻节点')
  return {
    record: { projectId, label, nodes: changes },
    project: refreshed
  }
}

export const createProject = (ctx: Ctx, input: Parameters<typeof createProjectImpl>[1]): Promise<ProjectRecord> =>
  withVaultLock(ctx, () => createProjectImpl(ctx, input))
export const updateProject = (ctx: Ctx, id: string, patch: Parameters<typeof updateProjectImpl>[2]): Promise<ProjectRecord> =>
  withVaultLock(ctx, () => updateProjectImpl(ctx, id, patch))
export const setProjectRepo = (ctx: Ctx, id: string, repoPath: string): Promise<ProjectRecord> =>
  withVaultLock(ctx, () => setProjectRepoImpl(ctx, id, repoPath))
export const deleteProject = (ctx: Ctx, id: string): Promise<void> => withVaultLock(ctx, () => deleteProjectImpl(ctx, id))
export const createNode = (ctx: Ctx, input: CreateNodeInput): Promise<CreateNodeResult> =>
  withVaultLock(ctx, () => createNodeImpl(ctx, input))
export const patchNode = (ctx: Ctx, projectId: string, nodeId: string, patch: NodePatch, label?: string): Promise<MutationResult> =>
  withVaultLock(ctx, () => patchNodeImpl(ctx, projectId, nodeId, patch, label))
export const setNodesFrozen = (ctx: Ctx, projectId: string, nodeIds: string[], frozen: boolean): Promise<MutationResult> =>
  withVaultLock(ctx, () => setNodesFrozenImpl(ctx, projectId, nodeIds, frozen))
export const saveNode = (ctx: Ctx, projectId: string, node: ResearchNode, baseRev: string): Promise<SaveNodeResult> =>
  withVaultLock(ctx, () => saveNodeImpl(ctx, projectId, node, baseRev))
export const updateCanvas = (ctx: Ctx, projectId: string, patch: CanvasPatch, label?: string): Promise<MutationResult> =>
  withVaultLock(ctx, () => updateCanvasImpl(ctx, projectId, patch, label))
export const setViewport = (ctx: Ctx, projectId: string, viewport: CanvasState['viewport']): Promise<void> =>
  withVaultLock(ctx, () => setViewportImpl(ctx, projectId, viewport))
export const deleteCanvasItems = (
  ctx: Ctx,
  projectId: string,
  items: Parameters<typeof deleteCanvasItemsImpl>[2]
): Promise<MutationResult> => withVaultLock(ctx, () => deleteCanvasItemsImpl(ctx, projectId, items))
export const revertChange = (ctx: Ctx, projectId: string, record: ChangeRecord): Promise<RevertResult> =>
  withVaultLock(ctx, () => revertChangeImpl(ctx, projectId, record))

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
  const path = await resolveInside(ctx.vaultPath, join('projects', projectId, 'assets', filename))
  await atomicWrite(path, bytes, null)
  transaction.getStore()?.saved.push(path)
  return `assets/${filename}`
}

/** Copy a user-picked file into <project>/assets so the vault stays self-contained. */
export async function importFileAsAsset(ctx: VaultCtx, projectId: string, srcPath: string): Promise<MediaAttachment> {
  assertProjectId(projectId)
  if (!existsSync(join(projectDir(ctx, projectId), 'project.yaml'))) throw new Error('课题不存在')
  const ext = extname(srcPath).replace(/^\./, '').toLowerCase()
  const stem = slugify(basename(srcPath, extname(srcPath)), 40) || 'file'
  const assetsDir = await resolveInside(ctx.vaultPath, join('projects', projectId, 'assets'))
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
  if (wasEmpty && !hadProjectsDir) await withVaultLock(ctx, () => seedStarterProject(ctx))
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
        'n01-baseline': { x: 60, y: 260 },
        'n02-flow-matching': { x: 480, y: 20 },
        'n03-chunk-tactile': { x: 480, y: 520 },
        'n04-sim2real': { x: 900, y: 520 }
      },
      pinnedPapers: [],
      collapsedNodes: [],
      sections: [],
      direction: 'LR'
    }
  )
}
