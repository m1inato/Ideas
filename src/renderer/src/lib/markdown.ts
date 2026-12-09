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

export function renderMarkdown(source: string, baseDir?: string): string {
  if (!source.trim()) return ''
  let rawHtml = md.render(source)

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
          const abs = resolvePosixPath(baseDir, decoded)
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
