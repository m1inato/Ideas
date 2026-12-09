import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

export interface ShioriPaperRaw {
  id: string
  title: string
  titleZh?: string
  authors: string[]
  venue?: string
  year?: string
  arxiv?: string
  abstract?: string
  tags: string[]
  progress?: number
  shioriDir: string
  thumbPath?: string
  pdfPath?: string
  summaryPath?: string
}

interface ShioriMetaJson {
  id?: string
  title?: string
  titleZh?: string
  authors?: unknown
  venue?: string
  year?: string | number
  arxiv?: string
  abstract?: string
  tags?: unknown
  progress?: number
}

const metaCache = new Map<string, { mtimeMs: number; size: number; meta: ShioriMetaJson | null }>()

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

async function readMeta(metaPath: string): Promise<ShioriMetaJson | null> {
  let st
  try {
    st = await stat(metaPath)
  } catch {
    metaCache.delete(metaPath)
    return null
  }
  const hit = metaCache.get(metaPath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.meta
  let meta: ShioriMetaJson | null = null
  try {
    const parsed = JSON.parse(await readFile(metaPath, 'utf-8'))
    meta = parsed && typeof parsed === 'object' ? (parsed as ShioriMetaJson) : null
  } catch {
    meta = null
  }
  metaCache.set(metaPath, { mtimeMs: st.mtimeMs, size: st.size, meta })
  return meta
}

const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter(Boolean) : [])

/** Read-only view of ~/Documents/Shiori/papers/<folder>/{meta.json,thumb.png,paper.pdf,summary.md} */
export async function loadShioriPapers(shioriRoot: string): Promise<ShioriPaperRaw[]> {
  if (!shioriRoot) return []
  const papersDir = join(shioriRoot, 'papers')
  let entries: string[] = []
  try {
    entries = (await readdir(papersDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
  } catch {
    return []
  }

  const results = await Promise.all(
    entries.map(async (folder): Promise<ShioriPaperRaw | null> => {
      const dir = join(papersDir, folder)
      const meta = await readMeta(join(dir, 'meta.json'))
      if (!meta) return null
      const id = String(meta.id || folder)
      const thumbPath = join(dir, 'thumb.png')
      const pdfPath = join(dir, 'paper.pdf')
      const summaryPath = join(dir, 'summary.md')
      const [hasThumb, hasPdf, hasSummary] = await Promise.all([exists(thumbPath), exists(pdfPath), exists(summaryPath)])
      return {
        id,
        title: meta.title || id,
        titleZh: meta.titleZh || undefined,
        authors: strArr(meta.authors),
        venue: meta.venue || undefined,
        year: meta.year !== undefined && meta.year !== null ? String(meta.year) : undefined,
        arxiv: meta.arxiv || undefined,
        abstract: meta.abstract || undefined,
        tags: strArr(meta.tags),
        progress: typeof meta.progress === 'number' ? meta.progress : undefined,
        shioriDir: dir,
        thumbPath: hasThumb ? thumbPath : undefined,
        pdfPath: hasPdf ? pdfPath : undefined,
        summaryPath: hasSummary ? summaryPath : undefined
      }
    })
  )
  return results.filter((r): r is ShioriPaperRaw => r !== null)
}
