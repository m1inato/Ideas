import { describe, expect, it } from 'vitest'
import { literalRanges, proseMatches, replaceInProse } from '../src/shared/mdLiterals'

const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g
const targets = (s: string) => proseMatches(s, LINK).map((m) => m[1])

describe('Markdown literal ranges', () => {
  it('ignores links inside display math, inline math and code', () => {
    const doc = [
      '见 [原文](notes/a.md)。',
      '$$',
      "[\\Phi_t(\\mu,d)](s',m',o')=",
      '\\sum_s \\mu(s)',
      '$$',
      "行内 $[x](y)$ 与 `[c](d)`，以及 [图](img/b.png)。",
      '```',
      '[e](f)',
      '```',
      '最后 [g](h.md)'
    ].join('\n')
    expect(targets(doc)).toEqual(['notes/a.md', 'img/b.png', 'h.md'])
  })

  it('treats prices and escaped dollars as prose', () => {
    expect(targets('花了 $5 和 $6 买 [书](a.md)')).toEqual(['a.md'])
    expect(targets('\\$[a](b.md)\\$')).toEqual(['b.md'])
    expect(literalRanges('$ x $')).toEqual([])
  })

  it('keeps an unterminated fence literal to the end and supports tildes', () => {
    expect(targets('~~~\n[a](b)\n~~~\n[c](d)')).toEqual(['d'])
    expect(targets('```js\n[a](b)\n')).toEqual([])
    expect(targets('```inline``` [a](b)')).toEqual(['b'])
  })

  it('rewrites only prose links', () => {
    const out = replaceInProse('$[a](b)$ [c](d)', /(\[[^\]]*\]\()([^)\s]+)\)/g, (_m, pre, t) => pre + '/abs/' + t + ')')
    expect(out).toBe('$[a](b)$ [c](/abs/d)')
  })
})
