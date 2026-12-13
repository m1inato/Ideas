import { imagePaths } from '../../../shared/research'
import type { ResearchNode } from '../../../shared/types'

export interface CardMediaItem {
  url: string
  kind: 'image' | 'video'
  label: string
}

const IMG_RE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g

function toUrl(projectDir: string, path: string): string {
  if (/^(https?:|data:)/i.test(path)) return path
  let p = path
  try {
    p = decodeURIComponent(path)
  } catch {
    // keep raw
  }
  const abs = p.startsWith('/') ? p : `${projectDir.replace(/\/+$/, '')}/${p.replace(/^\.\//, '')}`
  return window.ideas.fileUrl(abs)
}

/** Images / videos of a node: attachments first, then images embedded in the Markdown body. */
export function cardMediaItems(node: ResearchNode, projectDir: string): CardMediaItem[] {
  const items: CardMediaItem[] = []
  const seen = new Set<string>()
  const push = (path: string, kind: CardMediaItem['kind'], label: string): void => {
    if (!path || seen.has(path)) return
    seen.add(path)
    items.push({ url: toUrl(projectDir, path), kind, label })
  }
  for (const m of node.media) {
    if (m.kind === 'image' || m.kind === 'video') push(m.path, m.kind, m.label || m.path.split('/').pop() || '')
  }
  const assets = imagePaths(node)
  for (const match of node.body.matchAll(IMG_RE)) {
    let path = match[2]
    try { path = decodeURIComponent(path) } catch { /* keep spelling */ }
    push(Object.hasOwn(assets, path) && typeof assets[path] === 'string' ? assets[path] : match[2], 'image', match[1] || path.split('/').pop() || '')
  }
  return items
}

/** Extra card height used by auto layout so cards with thumbnails do not overlap. */
export function cardMediaHeight(count: number): number {
  if (count === 0) return 0
  // thumbnail height + divider spacing
  return count === 1 ? 214 : 138
}

