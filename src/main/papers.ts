import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type {
  ImportPaperResult,
  PaperIdeaFields,
  PaperPatch,
  PaperRecord,
  SavePaperIdeaInput,
  SavePaperResult
} from '../shared/types'
import { asString, asStringArray, parseDoc, stringifyDoc } from './frontmatter'
import { randomUUID } from 'node:crypto'
import { resolveInside, atomicWrite, hashContent, isInside, slugify } from './fsutil'
import { loadShioriPapers, type ShioriPaperRaw } from './shiori'
import { withLock, withVaultLock } from './vault'

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>

export interface PaperCtx {
  vaultPath: string
  shioriPath: string
  fetch?: FetchLike
}

const papersDir = (vaultPath: string): string => join(vaultPath, 'papers')

export function safeFileId(id: string): string {
  const s = id.replace(/[^a-zA-Z0-9._-]/g, '_')
  return s.startsWith('.') ? `_${s}` : s
}

/* ------------------------------------------------------------------ */
/* Vault paper notes                                                    */
/* ------------------------------------------------------------------ */

interface VaultNote {
  id: string
  filePath: string
  data: Record<string, unknown>
  body: string
  rev: string
}

const noteCache = new Map<string, { mtimeMs: number; size: number; data: Record<string, unknown>; body: string; rev: string }>()

async function readNote(filePath: string): Promise<Omit<VaultNote, 'id'> | null> {
  let st
  try {
    st = await stat(filePath)
  } catch {
    noteCache.delete(filePath)
    return null
  }
  const hit = noteCache.get(filePath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return { filePath, ...hit }
  try {
    const buf = await readFile(filePath)
    const doc = parseDoc(buf.toString('utf-8'))
    const entry = { mtimeMs: st.mtimeMs, size: st.size, data: doc.data, body: doc.body, rev: hashContent(buf) }
    noteCache.set(filePath, entry)
    return { filePath, ...entry }
  } catch {
    return null
  }
}

/**
 * Notes are keyed by frontmatter id (falling back to the file name). When two files claim the same
 * id (a duplicated file), the one whose name matches the id keeps it and the copy is listed under
 * its own file name — so saving one never writes into the other.
 */
async function loadVaultNotes(vaultPath: string): Promise<VaultNote[]> {
  const dir = papersDir(vaultPath)
  let files: string[] = []
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.md') && !f.startsWith('.'))
  } catch {
    return []
  }
  const raw = (
    await Promise.all(
      files.map(async (f) => {
        const note = await readNote(join(dir, f))
        if (!note) return null
        const stem = f.slice(0, -3)
        return { ...note, stem, claimed: asString(note.data.id) ?? stem }
      })
    )
  ).filter((n): n is NonNullable<typeof n> => n !== null)

  const byClaim = new Map<string, typeof raw>()
  for (const n of raw) byClaim.set(n.claimed, [...(byClaim.get(n.claimed) ?? []), n])
  const out: VaultNote[] = []
  const taken = new Set<string>()
  for (const [claim, group] of byClaim) {
    const owner = group.find((n) => n.stem === safeFileId(claim)) ?? group[0]
    for (const n of group) {
      let id = n === owner ? claim : n.stem
      while (taken.has(id)) id = `${id}_dup`
      taken.add(id)
      out.push({ id, filePath: n.filePath, data: n.data, body: n.body, rev: n.rev })
    }
  }
  return out
}

function ideaOf(d: Record<string, unknown>): PaperIdeaFields {
  return {
    coreProblem: asString(d.coreProblem) ?? '',
    keyMechanism: asString(d.keyMechanism) ?? '',
    limitations: asString(d.limitations) ?? '',
    reusableComponents: asString(d.reusableComponents) ?? ''
  }
}

function notePdf(vaultPath: string, note: VaultNote | undefined): string | undefined {
  const rel = note ? asString(note.data.pdf) : undefined
  if (!rel) return undefined
  const abs = resolve(papersDir(vaultPath), rel)
  return isInside(abs, papersDir(vaultPath)) ? abs : undefined
}

async function existing(p: string | undefined): Promise<string | undefined> {
  if (!p) return undefined
  try {
    await stat(p)
    return p
  } catch {
    return undefined
  }
}

export async function listPapers(ctx: PaperCtx): Promise<PaperRecord[]> {
  const [shiori, notes] = await Promise.all([loadShioriPapers(ctx.shioriPath), loadVaultNotes(ctx.vaultPath)])
  const noteById = new Map(notes.map((n) => [n.id, n]))
  const usedNotes = new Set<string>()
  const merged = new Map<string, PaperRecord>()

  for (const sp of shiori) {
    const v = noteById.get(sp.id) ?? (sp.arxiv ? noteById.get(sp.arxiv) : undefined)
    if (v) usedNotes.add(v.id)
    const d = v?.data ?? {}
    merged.set(sp.id, {
      id: sp.id,
      source: 'shiori',
      title: asString(d.title) ?? sp.title,
      titleZh: asString(d.titleZh) ?? sp.titleZh,
      authors: sp.authors,
      venue: asString(d.venue) ?? sp.venue,
      year: asString(d.year) ?? sp.year,
      arxiv: asString(d.arxiv) ?? sp.arxiv,
      abstract: sp.abstract,
      tags: Array.isArray(d.tags) ? asStringArray(d.tags) : sp.tags,
      progress: sp.progress,
      shioriDir: sp.shioriDir,
      thumbPath: sp.thumbPath,
      pdfPath: sp.pdfPath ?? (await existing(notePdf(ctx.vaultPath, v))),
      hasShioriSummary: Boolean(sp.summaryPath),
      idea: ideaOf(d),
      notesBody: v?.body ?? '',
      hasVaultNote: Boolean(v),
      vaultFilePath: v?.filePath,
      updatedAt: asString(d.updatedAt),
      rev: v?.rev ?? ''
    })
  }

  for (const v of notes) {
    if (usedNotes.has(v.id) || merged.has(v.id)) continue
    const d = v.data
    merged.set(v.id, {
      id: v.id,
      source: 'vault',
      title: asString(d.title) ?? v.id,
      titleZh: asString(d.titleZh),
      authors: asStringArray(d.authors),
      venue: asString(d.venue),
      year: asString(d.year),
      arxiv: asString(d.arxiv),
      abstract: asString(d.abstract),
      tags: asStringArray(d.tags),
      pdfPath: await existing(notePdf(ctx.vaultPath, v)),
      hasShioriSummary: false,
      idea: ideaOf(d),
      notesBody: v.body,
      hasVaultNote: true,
      vaultFilePath: v.filePath,
      updatedAt: asString(d.updatedAt),
      rev: v.rev
    })
  }

  return Array.from(merged.values()).sort((a, b) => {
    if (a.hasVaultNote !== b.hasVaultNote) return a.hasVaultNote ? -1 : 1
    return (b.updatedAt || b.year || '').localeCompare(a.updatedAt || a.year || '')
  })
}

export async function getPaperSummary(ctx: PaperCtx, paperId: string): Promise<string | null> {
  const sp = (await loadShioriPapers(ctx.shioriPath)).find((p: ShioriPaperRaw) => p.id === paperId)
  if (!sp?.summaryPath) return null
  try {
    return await readFile(sp.summaryPath, 'utf-8')
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Writing notes                                                        */
/* ------------------------------------------------------------------ */

function setOrDelete(obj: Record<string, unknown>, key: string, value: unknown): void {
  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)
  if (empty) delete obj[key]
  else obj[key] = value
}

async function writeNote(
  ctx: PaperCtx,
  current: PaperRecord | undefined,
  input: SavePaperIdeaInput,
  extra: { pdf?: string } = {}
): Promise<void> {
  const target = current?.vaultFilePath ?? join(papersDir(ctx.vaultPath), `${safeFileId(input.id)}.md`)
  if (!isInside(resolve(target), papersDir(ctx.vaultPath))) throw new Error('非法论文笔记路径')
  // Start from the note as it is on disk now: unknown keys and their order are preserved
  const onDisk = current?.vaultFilePath ? await readNote(current.vaultFilePath) : null
  const data: Record<string, unknown> = { ...(onDisk?.data ?? {}) }
  data.id = asString(onDisk?.data.id) ?? input.id
  data.title = input.title
  setOrDelete(data, 'titleZh', input.titleZh)
  setOrDelete(data, 'authors', input.authors)
  setOrDelete(data, 'venue', input.venue)
  setOrDelete(data, 'year', input.year)
  setOrDelete(data, 'arxiv', input.arxiv)
  data.tags = input.tags ?? []
  if (extra.pdf) data.pdf = extra.pdf
  data.coreProblem = input.idea.coreProblem ?? ''
  data.keyMechanism = input.idea.keyMechanism ?? ''
  data.limitations = input.idea.limitations ?? ''
  data.reusableComponents = input.idea.reusableComponents ?? ''
  data.updatedAt = new Date().toISOString()
  // Serialize publication with CLI writes without holding the vault lock over a network request.
  await withVaultLock(ctx, () => atomicWrite(target, stringifyDoc(data, input.notesBody ?? ''), current?.rev || null))
}

function validateInput(input: SavePaperIdeaInput): void {
  if (!input || typeof input.id !== 'string' || !input.id.trim() || input.id.length > 300) throw new Error('非法论文 ID')
  if (typeof input.title !== 'string') throw new Error('缺少论文标题')
}

async function findPaper(ctx: PaperCtx, id: string): Promise<PaperRecord | undefined> {
  return (await listPapers(ctx)).find((p) => p.id === id)
}

export function savePaper(ctx: PaperCtx, input: SavePaperIdeaInput, baseRev: string): Promise<SavePaperResult> {
  return withLock('papers', async () => {
    validateInput(input)
    const current = await findPaper(ctx, input.id)
    if ((current?.rev ?? '') !== (baseRev ?? '')) {
      const candidate = await resolveInside(ctx.vaultPath, join('.ideas-conflicts', 'papers', randomUUID() + '.md'))
      const { notesBody, idea, ...meta } = input
      await atomicWrite(candidate, stringifyDoc({ ...meta, ...idea }, notesBody), null)
      if (current) return { ok: false, conflict: true, current, candidate }
      throw new Error('论文已删除或改名，候选稿保存在 ' + candidate)
    }
    await writeNote(ctx, current, input)
    const paper = await findPaper(ctx, input.id)
    if (!paper) throw new Error('保存后未能重新读取论文笔记')
    return { ok: true, paper }
  })
}

/** Field-level update applied to the note as it is on disk right now (no stale overwrite). */
export function patchPaper(ctx: PaperCtx, paperId: string, patch: PaperPatch): Promise<PaperRecord> {
  return withLock('papers', async () => {
    const current = await findPaper(ctx, paperId)
    if (!current) throw new Error('论文不存在')
    const input: SavePaperIdeaInput = {
      id: current.id,
      title: current.title,
      titleZh: current.titleZh,
      authors: current.authors,
      venue: current.venue,
      year: current.year,
      arxiv: current.arxiv,
      tags: Array.isArray(patch.tags) ? asStringArray(patch.tags) : current.tags,
      idea: { ...current.idea, ...(patch.idea ?? {}) },
      notesBody: typeof patch.notesBody === 'string' ? patch.notesBody : current.notesBody
    }
    for (const field of Object.keys(patch.expectedIdea ?? {}) as (keyof PaperIdeaFields)[]) {
      if ((current.idea[field] ?? '') === patch.expectedIdea?.[field]) continue
      const candidate = await resolveInside(ctx.vaultPath, join('.ideas-conflicts', 'papers', randomUUID() + '.md'))
      await atomicWrite(candidate, stringifyDoc({ id: paperId, ...patch.idea }, ''), null)
      throw new Error('此字段已在外部修改，候选稿保存在 ' + candidate)
    }
    await writeNote(ctx, current, input)
    const paper = await findPaper(ctx, paperId)
    if (!paper) throw new Error('保存后未能重新读取论文笔记')
    return paper
  })
}

/* ------------------------------------------------------------------ */
/* arXiv / PDF import                                                   */
/* ------------------------------------------------------------------ */

/** New-style (2310.06825v2) and old-style (hep-th/9901001, math.GT/0309136) ids, bare or inside a URL. */
export function parseArxivId(raw: string): string | null {
  const s = String(raw ?? '').trim()
  const modern = s.match(/(?<![\d.])(\d{4}\.\d{4,5})(?:v\d+)?(?!\d)/)
  if (modern) return modern[1]
  const old = s.match(/(?<![A-Za-z-])([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?(?!\d)/i)
  if (old) return old[1]
  return null
}

export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
    const lower = e.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const code = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : _m
  })
}

export interface ArxivMeta {
  id: string
  title: string
  authors: string[]
  year: string
  arxiv: string
  abstract: string
}

export async function fetchArxivMetadata(arxivId: string, fetchImpl?: FetchLike): Promise<ArxivMeta> {
  const doFetch: FetchLike = fetchImpl ?? ((url, init) => fetch(url, init))
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`
  let res: Response
  try {
    res = await doFetch(url, { signal: AbortSignal.timeout(15000) })
  } catch (err) {
    const name = (err as Error)?.name
    throw new Error(name === 'TimeoutError' || name === 'AbortError' ? 'arXiv 请求超时，请检查网络或代理' : `无法连接 arXiv：${(err as Error)?.message ?? err}`)
  }
  if (!res.ok) throw new Error(res.status === 400 ? `arXiv 无法识别编号「${arxivId}」` : `arXiv 请求失败 (${res.status})`)
  const xml = await res.text()
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)?.[1]
  if (!entry || /\/api\/errors/.test(entry)) throw new Error(`未找到 arXiv 论文：${arxivId}`)
  const tag = (name: string): string => {
    const m = entry.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`))
    return m ? decodeXmlEntities(m[1].replace(/\s+/g, ' ').trim()) : ''
  }
  const published = tag('published')
  return {
    id: arxivId,
    title: tag('title') || arxivId,
    authors: Array.from(entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)).map((m) =>
      decodeXmlEntities(m[1].replace(/\s+/g, ' ').trim())
    ),
    year: published ? published.slice(0, 4) : '',
    arxiv: arxivId,
    abstract: tag('summary')
  }
}

const emptyIdea = (): PaperIdeaFields => ({ coreProblem: '', keyMechanism: '', limitations: '', reusableComponents: '' })

/** Import from arXiv. A paper already in the library is returned as-is — its notes are never overwritten. */
export function importArxiv(ctx: PaperCtx, raw: string): Promise<ImportPaperResult> {
  return withLock('papers', async () => {
    const id = parseArxivId(raw)
    if (!id) throw new Error('请输入有效的 arXiv 编号或链接（例如 2310.06825 或 hep-th/9901001）')
    const papers = await listPapers(ctx)
    const found = papers.find((p) => p.id === id || p.arxiv === id)
    if (found) return { paper: found, existed: true }
    const meta = await fetchArxivMetadata(id, ctx.fetch)
    await writeNote(ctx, undefined, {
      id: meta.id,
      title: meta.title,
      authors: meta.authors,
      year: meta.year,
      arxiv: meta.arxiv,
      tags: [],
      idea: emptyIdea(),
      notesBody: meta.abstract ? `## Abstract\n${meta.abstract}` : ''
    })
    const paper = await findPaper(ctx, meta.id)
    if (!paper) throw new Error('导入后未能读取论文笔记')
    return { paper, existed: false }
  })
}

export interface UpsertPaperInput {
  id?: string
  arxiv?: string
  title?: string
  titleZh?: string
  authors?: string[]
  venue?: string
  year?: string
  tags?: string[]
  idea?: Partial<PaperIdeaFields>
  notesBody?: string
}

/** Import from arXiv (when given) or create/update a local paper note without overwriting untouched fields. */
export function upsertPaper(ctx: PaperCtx, input: UpsertPaperInput): Promise<ImportPaperResult> {
  return withLock('papers', async () => {
    const arxivId = input.arxiv ? parseArxivId(input.arxiv) : null
    if (input.arxiv && !arxivId) throw new Error('请输入有效的 arXiv 编号或链接（例如 2310.06825 或 hep-th/9901001）')
    const id = arxivId || (input.id ? safeFileId(input.id.trim()) : '')
    if (!id) throw new Error('请指定 --arxiv 或 --id')

    const papers = await listPapers(ctx)
    const current = papers.find((p) => p.id === id || (arxivId ? p.arxiv === arxivId : false))

    let meta: ArxivMeta | null = null
    if (!current && arxivId) {
      try {
        meta = await fetchArxivMetadata(arxivId, ctx.fetch)
      } catch (err) {
        if (!input.title?.trim()) throw err
      }
    }

    const title = input.title?.trim() || current?.title || meta?.title || ''
    if (!title) throw new Error('缺少论文标题，请提供 --title 或可联网获取的 --arxiv')

    const idea: PaperIdeaFields = {
      coreProblem: input.idea?.coreProblem !== undefined ? input.idea.coreProblem : current?.idea.coreProblem ?? '',
      keyMechanism: input.idea?.keyMechanism !== undefined ? input.idea.keyMechanism : current?.idea.keyMechanism ?? '',
      limitations: input.idea?.limitations !== undefined ? input.idea.limitations : current?.idea.limitations ?? '',
      reusableComponents: input.idea?.reusableComponents !== undefined ? input.idea.reusableComponents : current?.idea.reusableComponents ?? ''
    }

    const notesBody =
      input.notesBody !== undefined
        ? input.notesBody
        : current
          ? current.notesBody
          : meta?.abstract
            ? `## Abstract\n${meta.abstract}`
            : ''

    await writeNote(ctx, current, {
      id: current?.id || id,
      title,
      titleZh: input.titleZh?.trim() || current?.titleZh,
      authors: input.authors?.length ? input.authors : current?.authors ?? meta?.authors ?? [],
      venue: input.venue?.trim() || current?.venue,
      year: input.year?.trim() || current?.year || meta?.year,
      arxiv: arxivId || current?.arxiv,
      tags: input.tags?.length ? input.tags : current?.tags ?? [],
      idea,
      notesBody
    })

    const paper = await findPaper(ctx, current?.id || id)
    if (!paper) throw new Error('保存后未能读取论文笔记')
    return { paper, existed: Boolean(current) }
  })
}

const MAX_PDF_BYTES = 300 * 1024 * 1024

async function writePdf(ctx: PaperCtx, id: string, bytes: Uint8Array): Promise<string> {
  const dir = join(papersDir(ctx.vaultPath), 'files')
  await mkdir(dir, { recursive: true })
  const stem = safeFileId(id)
  let name = `${stem}.pdf`
  let n = 1
  for (;;) {
    try {
      await stat(join(dir, name))
      name = `${stem}-${++n}.pdf`
    } catch {
      break
    }
  }
  await atomicWrite(join(dir, name), bytes)
  return `files/${name}`
}

/** A PDF dropped onto the canvas: becomes a vault paper (arXiv metadata when the name has an id). */
export function importPdf(ctx: PaperCtx, bytes: Uint8Array, fileName: string): Promise<ImportPaperResult> {
  return withLock('papers', async () => {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 5) throw new Error('无效的 PDF 文件')
    if (bytes.byteLength > MAX_PDF_BYTES) throw new Error('PDF 文件超过 300MB')
    if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new Error('文件不是 PDF')
    const stem = basename(String(fileName || 'paper.pdf'), extname(String(fileName || 'paper.pdf')))
    const arxiv = parseArxivId(stem)
    const papers = await listPapers(ctx)
    const found = arxiv ? papers.find((p) => p.id === arxiv || p.arxiv === arxiv) : undefined
    if (found) {
      if (!found.pdfPath) {
        const pdf = await writePdf(ctx, found.id, bytes)
        await writeNote(
          ctx,
          found,
          { ...found, tags: found.tags, idea: found.idea, notesBody: found.notesBody },
          { pdf }
        )
      }
      return { paper: (await findPaper(ctx, found.id)) ?? found, existed: true }
    }
    let meta: ArxivMeta | null = null
    if (arxiv) {
      try {
        meta = await fetchArxivMetadata(arxiv, ctx.fetch)
      } catch {
        meta = null
      }
    }
    const taken = new Set(papers.map((p) => p.id))
    let id = arxiv ?? (slugify(stem) || `pdf-${Date.now().toString(36)}`)
    while (taken.has(id)) id = `${id}-${Math.random().toString(36).slice(2, 5)}`
    const pdf = await writePdf(ctx, id, bytes)
    await writeNote(
      ctx,
      undefined,
      {
        id,
        title: meta?.title || stem,
        authors: meta?.authors ?? [],
        year: meta?.year || undefined,
        arxiv: arxiv ?? undefined,
        tags: [],
        idea: emptyIdea(),
        notesBody: meta?.abstract ? `## Abstract\n${meta.abstract}` : ''
      },
      { pdf }
    )
    const paper = await findPaper(ctx, id)
    if (!paper) throw new Error('导入后未能读取论文笔记')
    return { paper, existed: false }
  })
}
