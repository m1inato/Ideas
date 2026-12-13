/**
 * Markdown regions that render literally (fenced/inline code) or as KaTeX math ($…$, $$…$$).
 * Inside them `[a](b)` is not a link: `$[\Phi](s',m')$` is a formula, not a relative file.
 */
export function literalRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const prose: Array<[number, number]> = []
  let fence: { char: string; len: number; start: number } | null = null
  let segStart = 0
  let offset = 0
  for (const line of text.split('\n')) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (open && open[1][0] === fence.char && open[1].length >= fence.len && /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.test(line)) {
        out.push([fence.start, offset + line.length])
        fence = null
        segStart = offset + line.length
      }
    } else if (open && !(open[1][0] === '`' && line.slice(open[0].length).includes('`'))) {
      prose.push([segStart, offset])
      fence = { char: open[1][0], len: open[1].length, start: offset }
    }
    offset += line.length + 1
  }
  if (fence) out.push([fence.start, text.length])
  else prose.push([segStart, text.length])
  for (const [start, end] of prose) scanInline(text, start, end, out)
  return out.sort((a, b) => a[0] - b[0])
}

function scanInline(text: string, start: number, end: number, out: Array<[number, number]>): void {
  let i = start
  while (i < end) {
    const c = text[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '`') {
      let n = 1
      while (text[i + n] === '`') n++
      const close = findRun(text, '`', n, i + n, end)
      if (close < 0) i += n
      else {
        out.push([i, close + n])
        i = close + n
      }
      continue
    }
    if (c === '$' && text[i + 1] === '$') {
      const close = text.indexOf('$$', i + 2)
      if (close >= 0 && close < end) {
        out.push([i, close + 2])
        i = close + 2
      } else i += 2
      continue
    }
    if (c === '$' && text[i + 1] !== undefined && !/\s/.test(text[i + 1])) {
      const close = inlineMathEnd(text, i + 1, end)
      if (close >= 0) {
        out.push([i, close + 1])
        i = close + 1
        continue
      }
    }
    i++
  }
}

/** Closing `$` of inline math: not escaped, not after whitespace, not before a digit, within the paragraph. */
function inlineMathEnd(text: string, from: number, end: number): number {
  for (let j = from; j < end; j++) {
    const c = text[j]
    if (c === '\\') {
      j++
      continue
    }
    if (c === '\n' && /^\n[ \t]*(\n|$)/.test(text.slice(j, j + 64))) return -1
    if (c === '$' && !/\s/.test(text[j - 1]) && !/\d/.test(text[j + 1] ?? '')) return j
  }
  return -1
}

function findRun(text: string, ch: string, n: number, from: number, end: number): number {
  for (let j = from; j < end; j++) {
    if (text[j] !== ch) continue
    let k = 0
    while (text[j + k] === ch) k++
    if (k === n) return j
    j += k - 1
  }
  return -1
}

function inside(ranges: Array<[number, number]>, index: number): boolean {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const [s, e] = ranges[mid]
    if (index < s) hi = mid - 1
    else if (index >= e) lo = mid + 1
    else return true
  }
  return false
}

/** Matches of a global regex that start outside code and math. */
export function proseMatches(text: string, re: RegExp): RegExpMatchArray[] {
  const ranges = literalRanges(text)
  return [...text.matchAll(re)].filter((m) => !inside(ranges, m.index ?? 0))
}

/** `String.replace` for a global regex, leaving code and math untouched. */
export function replaceInProse(text: string, re: RegExp, fn: (...groups: string[]) => string): string {
  const ranges = literalRanges(text)
  return text.replace(re, (...args) => {
    const offset = args.find((a, i) => i > 0 && typeof a === 'number') as number
    const groups = args.slice(0, args.findIndex((a, i) => i > 0 && typeof a === 'number')) as string[]
    return inside(ranges, offset) ? groups[0] : fn(...groups)
  })
}
