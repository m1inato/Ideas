import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join, sep } from 'node:path'
import type { ExternalChange } from '../shared/types'
import { isOwnWrite } from './fsutil'

/**
 * Watch the vault and Shiori for edits made by other programs (VS Code, Obsidian, agents, Shiori).
 * Writes made by this app are recognised by content hash — not by a time window — so an external
 * edit that happens right after an in-app save is still reported.
 */
export function startWatching(
  vaultPath: string,
  shioriPath: string,
  onChange: (change: ExternalChange) => void
): () => void {
  const watchers: FSWatcher[] = []
  let pendingPapers = false
  let pendingPrompts = false
  const pendingProjects = new Set<string>()
  let allProjects = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = (): void => {
    timer = null
    if (!pendingPapers && !pendingPrompts && !allProjects && pendingProjects.size === 0) return
    const change: ExternalChange = {
      papers: pendingPapers,
      prompts: pendingPrompts,
      projects: allProjects ? 'all' : Array.from(pendingProjects)
    }
    pendingPapers = false
    pendingPrompts = false
    allProjects = false
    pendingProjects.clear()
    onChange(change)
  }
  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, 300)
  }

  const hidden = (rel: string): boolean => rel.split(/[\\/]/).some((seg) => seg.startsWith('.'))

  const handle = async (root: 'vault' | 'shiori', base: string, rel: string): Promise<void> => {
    if (!rel || hidden(rel)) return
    if (await isOwnWrite(join(base, rel))) return
    if (root === 'shiori') {
      pendingPapers = true
    } else {
      const parts = rel.split(/[\\/]/)
      if (parts[0] === 'papers') pendingPapers = true
      else if (parts[0] === 'prompts') pendingPrompts = true
      else if (parts[0] === 'projects') {
        if (parts[1]) pendingProjects.add(parts[1])
        else allProjects = true
        if (parts.length <= 2) allProjects = true // a project folder itself was added / removed
      } else return
    }
    schedule()
  }

  const targets: [string, 'vault' | 'shiori'][] = [
    [vaultPath, 'vault'],
    [join(shioriPath, 'papers'), 'shiori']
  ]
  for (const [dir, kind] of targets) {
    if (!dir || !existsSync(dir)) continue
    try {
      const w = watch(dir, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const rel = kind === 'shiori' ? join('papers', filename.toString()) : filename.toString()
        void handle(kind, kind === 'shiori' ? join(dir, '..') : dir, rel.split(sep).join('/'))
      })
      w.on('error', () => undefined)
      watchers.push(w)
    } catch {
      // unsupported file system — the window-focus refresh still keeps things in sync
    }
  }

  return () => {
    if (timer) clearTimeout(timer)
    for (const w of watchers) {
      try {
        w.close()
      } catch {
        // ignore
      }
    }
  }
}
