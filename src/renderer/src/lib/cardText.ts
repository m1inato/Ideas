import { isWork, receipts } from '../../../shared/research'
import type { ResearchNode } from '../../../shared/types'

export type CardTextBlock =
  | { kind: 'h'; text: string }
  | { kind: 'li'; text: string }
  | { kind: 'task'; text: string; done: boolean }
  | { kind: 'p'; text: string }

/** Plain text of one Markdown line: keeps the words, drops the syntax. */
export function stripInline(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-zA-Z][\w-]*(?:\s+[^<>]*)?\/?>/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * What a canvas card shows of a node body: headings, list items, to-dos and paragraphs in
 * reading order, without images or code, limited by block count and total characters.
 */
export function summarizeForCard(body: string, maxBlocks = 7, maxChars = 360): CardTextBlock[] {
  const blocks: CardTextBlock[] = []
  let chars = 0
  let inFence = false
  let para: string[] = []

  const push = (b: CardTextBlock): boolean => {
    if (!b.text || blocks.length >= maxBlocks || chars >= maxChars) return blocks.length < maxBlocks && chars < maxChars
    blocks.push(b)
    chars += b.text.length
    return blocks.length < maxBlocks && chars < maxChars
  }
  const flush = (): boolean => {
    if (para.length === 0) return true
    const text = stripInline(para.join(' '))
    para = []
    return push({ kind: 'p', text })
  }

  for (const raw of body.split('\n')) {
    const line = raw.trimEnd()
    if (/^\s*(```|~~~)/.test(line)) {
      if (!flush()) break
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (!line.trim() || /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) || /^\s*(!\[[^\]]*\]\([^)]*\)\s*)+$/.test(line)) {
      if (!flush()) break
      continue
    }
    const h = /^\s*#{1,6}\s+(.*)$/.exec(line)
    const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line)
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)
    const quote = /^\s*>\s?(.*)$/.exec(line)
    let ok = true
    if (h) ok = flush() && push({ kind: 'h', text: stripInline(h[1]) })
    else if (task) ok = flush() && push({ kind: 'task', text: stripInline(task[2]), done: task[1].toLowerCase() === 'x' })
    else if (li) ok = flush() && push({ kind: 'li', text: stripInline(li[1]) })
    else para.push(quote ? quote[1] : line)
    if (!ok) break
  }
  flush()
  // A heading with nothing under it (e.g. the empty template sections of a new node) is noise
  return blocks.filter((b, i) => b.kind !== 'h' || (i + 1 < blocks.length && blocks[i + 1].kind !== 'h'))
}

export function firstParagraph(body: string, title = ''): string {
  const text = body.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\n---[ \t]*\r?\n/, '')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/^\$\$[\s\S]*?\$\$/gm, '')
  const clean = (s: string) => s.replace(/[\s。!！?？]+/g, '').replace(/\.$/, '').toLowerCase()
  const blocks = summarizeForCard(text, 36, 4000)
  for (const b of blocks) {
    if (b.kind === 'h' || clean(b.text) === clean(title)) continue
    if (/^(?:[.·…_—\s-]+|待[补填写定][充写完善]*|暂无(?:内容)?|todo|tbd|placeholder|\[待[补填写定][充写完善]*\]|\|.*\|)\s*[：:。.]*$/i.test(b.text)) continue
    return b.text.slice(0, 260)
  }
  return ''
}

export function cardPreview(n: ResearchNode): string {
  const latest = isWork(n) ? receipts(n).filter((r) => r.work === n.id).at(-1) : undefined
  const result = isWork(n) && typeof n.extra?.result === 'string' ? n.extra.result : ''
  const summary = typeof n.extra?.summary === 'string' ? n.extra.summary : ''
  if (latest) return firstParagraph(latest.body, n.title)
  return firstParagraph(result, n.title) || firstParagraph(summary, n.title) || firstParagraph(n.body, n.title)
}
