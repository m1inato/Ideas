import { resolvePosixPath } from './markdown'

export function emitToast(msg: string): void {
  window.dispatchEvent(new CustomEvent<string>('ideas:toast', { detail: msg }))
}

/**
 * Links inside rendered Markdown must never navigate the app window.
 * http(s) / mailto open in the default browser; relative links open the local file
 * (resolved against the nearest `data-base-dir`). Components that handle a link themselves
 * (e.g. the sidebar Markdown reader) call preventDefault first and are left alone.
 */
export function installGlobalLinkHandler(): void {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return
    const anchor = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!anchor) return
    const href = anchor.getAttribute('href') || ''
    e.preventDefault()
    if (!href || href.startsWith('#')) return
    if (/^(https?:|mailto:)/i.test(href)) {
      void window.ideas.openExternal(href)
      return
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return
    const base = (anchor.closest('[data-base-dir]') as HTMLElement | null)?.dataset.baseDir
    if (!base) return
    let target = href
    try {
      target = decodeURIComponent(href)
    } catch {
      // keep raw href
    }
    window.ideas.openPath(resolvePosixPath(base, target)).catch((err: unknown) => {
      emitToast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '无法打开链接')
    })
  })
}

/** Dropping a file anywhere that does not handle it must not navigate the window to file://… */
export function installDropGuard(): void {
  document.addEventListener('dragover', (e) => {
    if (e.defaultPrevented) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  })
  document.addEventListener('drop', (e) => {
    e.preventDefault()
  })
}
