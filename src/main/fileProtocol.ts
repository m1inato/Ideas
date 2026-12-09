import { protocol } from 'electron'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { insideAnyRoot } from './fsutil'

export const FILE_SCHEME = 'ideas-file'

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
}

export function registerFileSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: FILE_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
    }
  ])
}

/**
 * Read-only access to media inside the vault, Shiori and authorised code folders.
 * Anything outside those roots (e.g. ~/.ssh) is refused. Supports Range requests so videos can seek.
 */
export function registerFileProtocol(getRoots: () => string[]): void {
  protocol.handle(FILE_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const requested = url.searchParams.get('path') || ''
      const real = await insideAnyRoot(requested, getRoots())
      if (!real) return new Response('Forbidden', { status: 403 })
      const st = await stat(real)
      if (!st.isFile()) return new Response('Not found', { status: 404 })
      const headers: Record<string, string> = {
        'Content-Type': MIME[extname(real).toLowerCase()] ?? 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache'
      }
      const range = request.headers.get('range')
      const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
      if (m && (m[1] || m[2])) {
        let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
        let end = m[1] && m[2] ? Number(m[2]) : st.size - 1
        if (start >= st.size || start > end) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } })
        }
        end = Math.min(end, st.size - 1)
        start = Math.max(0, start)
        const stream = Readable.toWeb(createReadStream(real, { start, end })) as ReadableStream
        return new Response(stream, {
          status: 206,
          headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': String(end - start + 1) }
        })
      }
      const stream = Readable.toWeb(createReadStream(real)) as ReadableStream
      return new Response(stream, { status: 200, headers: { ...headers, 'Content-Length': String(st.size) } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
