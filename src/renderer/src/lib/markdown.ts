import MarkdownIt from 'markdown-it'
import katexPlugin from '@vscode/markdown-it-katex'
import DOMPurify from 'dompurify'

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false
})

md.use(katexPlugin)

const defaultTableOpen = md.renderer.rules.table_open || ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
const defaultTableClose = md.renderer.rules.table_close || ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
  `<div class="md-table-wrap">${defaultTableOpen(tokens, idx, options, env, self)}`
md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
  `${defaultTableClose(tokens, idx, options, env, self)}</div>`

/** Resolve posix relative path against an absolute base directory (browser-safe, no node:path needed) */
export function resolvePosixPath(baseDir: string, relPath: string): string {
  const cleanRel = relPath.split(/[?#]/)[0]
  if (cleanRel.startsWith('/')) return cleanRel
  const baseParts = baseDir.replace(/\/+$/, '').split('/').filter(Boolean)
  const relParts = cleanRel.split('/')
  const out = [...baseParts]
  for (const part of relParts) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return '/' + out.join('/')
}

export function renderMarkdown(source: string, baseDir?: string, assets: Record<string, string> = {}, original = ''): string {
  if (!source.trim()) return ''
  let rawHtml = md.render(source.replace(/^<!-- \/?ideas-(?:result|binding)\b.*?-->[ \t]*\r?$/gm, ''))
  if (original) {
    const from = original.slice(0, original.lastIndexOf('/'))
    rawHtml = rawHtml.replace(/(<a\b[^>]*?\bhref=")([^"]+)"/gi, (all, prefix, href) => {
      if (/^(?:[a-z][a-z\d+.-]*:|#|\/|handoffs\/)/i.test(href)) return all
      try {
        const path = resolvePosixPath(from, decodeURIComponent(href))
        return prefix + encodeURI(path) + '"'
      } catch { return all }
    })
  }

  if (baseDir) {
    // Rewrite relative <img src="..."> to ideas-file:// so local images render inside Electron
    rawHtml = rawHtml.replace(
      /(<img\b[^>]*?\bsrc=["'])([^"']+)(["'])/gi,
      (_match, prefix: string, src: string, suffix: string) => {
        if (/^(https?:|data:|blob:|ideas-file:)/i.test(src)) {
          return `${prefix}${src}${suffix}`
        }
        try {
          const decoded = decodeURIComponent(src)
          const mapped = Object.hasOwn(assets, decoded) && typeof assets[decoded] === 'string' ? assets[decoded] : decoded
          const abs = resolvePosixPath(baseDir, mapped)
          const url = `ideas-file://local/?path=${encodeURIComponent(abs)}`
          return `${prefix}${url}${suffix}`
        } catch {
          return `${prefix}${src}${suffix}`
        }
      }
    )
  }

  return DOMPurify.sanitize(rawHtml, {
    // The hyphen must be escaped: an unescaped `.-:` is a character range that also covers `/` and digits,
    // which made DOMPurify strip every relative link such as `configs/base.yaml`.
    // (data: images are still allowed through DOMPurify's DATA_URI_TAGS.)
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|ideas-file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
    ADD_TAGS: ['math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'annotation'],
    ADD_ATTR: ['class', 'style', 'aria-hidden', 'encoding', 'data-rel-href']
  })
}
