import { existsSync, readdirSync, readFileSync } from 'node:fs'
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
  summaryMd?: string
}

interface ShioriMetaJson {
  id?: string
  title?: string
  titleZh?: string
  authors?: string[]
  venue?: string
  year?: string | number
  arxiv?: string
  abstract?: string
  tags?: string[]
  progress?: number
}

export function loadShioriPapers(shioriRoot: string): ShioriPaperRaw[] {
  const papersDir = join(shioriRoot, 'papers')
  if (!existsSync(papersDir)) return []

  const results: ShioriPaperRaw[] = []
  let entries: string[] = []
  try {
    entries = readdirSync(papersDir)
  } catch {
    return []
  }

  for (const folder of entries) {
    if (folder.startsWith('.')) continue
    const dir = join(papersDir, folder)
    const metaPath = join(dir, 'meta.json')
    if (!existsSync(metaPath)) continue

    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf-8')) as ShioriMetaJson
      const id = String(meta.id || folder)
      const thumbPath = join(dir, 'thumb.png')
      const pdfPath = join(dir, 'paper.pdf')
      const summaryPath = join(dir, 'summary.md')

      let summaryMd: string | undefined
      if (existsSync(summaryPath)) {
        try {
          summaryMd = readFileSync(summaryPath, 'utf-8')
        } catch {
          summaryMd = undefined
        }
      }

      results.push({
        id,
        title: meta.title || id,
        titleZh: meta.titleZh,
        authors: Array.isArray(meta.authors) ? meta.authors : [],
        venue: meta.venue,
        year: meta.year !== undefined ? String(meta.year) : undefined,
        arxiv: meta.arxiv,
        abstract: meta.abstract,
        tags: Array.isArray(meta.tags) ? meta.tags : [],
        progress: typeof meta.progress === 'number' ? meta.progress : undefined,
        shioriDir: dir,
        thumbPath: existsSync(thumbPath) ? thumbPath : undefined,
        pdfPath: existsSync(pdfPath) ? pdfPath : undefined,
        summaryMd
      })
    } catch {
      // Skip malformed meta.json safely
    }
  }

  return results
}
