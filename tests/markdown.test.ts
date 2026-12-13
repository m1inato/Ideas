// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderMarkdown, resolvePosixPath } from '../src/renderer/src/lib/markdown'

describe('markdown rendering', () => {
  it('rewrites relative images to the local file protocol', () => {
    const html = renderMarkdown('![x](assets/a%20b.png)', '/vault/projects/p')
    expect(html).toContain('ideas-file://local/?path=%2Fvault%2Fprojects%2Fp%2Fassets%2Fa%20b.png')
  })

  it('strips scripts and javascript: links', () => {
    const html = renderMarkdown('<script>alert(1)</script> [x](javascript:alert(1)) <img src=x onerror=alert(1)>')
    expect(html).not.toContain('<script')
    expect(html).not.toMatch(/href="javascript:/i)
    expect(html).not.toMatch(/<img[^>]*onerror/i)
  })

  it('keeps relative links (sidebar reader navigation relies on them)', () => {
    expect(renderMarkdown('[配置](configs/base.yaml) [up](../README.md)')).toMatch(/href="configs\/base\.yaml"[\s\S]*href="\.\.\/README\.md"/)
  })

  it('keeps data: images but not data: links', () => {
    const html = renderMarkdown('![x](data:image/png;base64,AAAA) [y](data:text/html,<b>x</b>)')
    expect(html).toContain('src="data:image/png')
    expect(html).not.toMatch(/href="data:/)
  })

  it('renders KaTeX', () => {
    expect(renderMarkdown('$x^2$')).toContain('katex')
  })

  it('wraps GFM tables in a scrollable container and preserves column alignment', () => {
    const html = renderMarkdown('| 指标 | 数值 |\n|---|---:|\n| AUC | 0.442 |')
    expect(html).toContain('<div class="md-table-wrap"><table>')
    expect(html).toContain('text-align:right')
    expect(html).toContain('0.442')
  })

  it('resolves relative paths', () => {
    expect(resolvePosixPath('/a/b', '../c/d.md')).toBe('/a/c/d.md')
    expect(resolvePosixPath('/a/b', './e.png#x')).toBe('/a/b/e.png')
  })
})
