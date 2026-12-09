import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import type { FileTreeNode, ListDirResult } from '../shared/types'
import { atomicWrite, isInside, realpathOrResolve, resolveInside } from './fsutil'
import { isGitRepo, listRepoFiles } from './git'

export const IGNORED_NAMES = new Set([
  '.git',
  '.DS_Store',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.next',
  '.idea',
  '.vscode',
  '__MACOSX'
])

const MAX_DIR_ENTRIES = 2000
const MAX_READ_BYTES = 2 * 1024 * 1024
const MAX_WALK = 20000

function sortEntries(entries: FileTreeNode[]): FileTreeNode[] {
  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    const aMd = a.ext === '.md' ? 0 : 1
    const bMd = b.ext === '.md' ? 0 : 1
    if (!a.isDir && aMd !== bMd) return aMd - bMd
    return a.name.localeCompare(b.name)
  })
}

/**
 * One directory level only — expanding a folder fetches its children on demand, so a huge
 * `data/` folder never blocks the app.
 */
export async function listDirectory(rootPath: string, relDir = ''): Promise<ListDirResult> {
  const rootReal = await realpathOrResolve(rootPath)
  const dir = await resolveInside(rootReal, relDir || '.')
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    return { entries: [], truncated: 0 }
  }
  const visible = dirents.filter((d) => !IGNORED_NAMES.has(d.name))
  const entries: FileTreeNode[] = []
  for (const d of visible.slice(0, MAX_DIR_ENTRIES)) {
    const full = join(dir, d.name)
    let isDir = d.isDirectory()
    if (d.isSymbolicLink()) {
      // Follow symlinks only when they stay inside the folder
      const real = await realpathOrResolve(full)
      if (!isInside(real, rootReal)) continue
      try {
        isDir = (await stat(full)).isDirectory()
      } catch {
        continue
      }
    } else if (!isDir && !d.isFile()) {
      continue
    }
    entries.push({
      name: d.name,
      path: full,
      relPath: relative(rootReal, full),
      isDir,
      ext: isDir ? '' : extname(d.name).toLowerCase()
    })
  }
  return { entries: sortEntries(entries), truncated: Math.max(0, visible.length - MAX_DIR_ENTRIES) }
}

/** File-name search: `git ls-files` (respects .gitignore) for repos, a bounded walk otherwise. */
export async function searchFiles(rootPath: string, query: string, limit = 200): Promise<FileTreeNode[]> {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return []
  const rootReal = await realpathOrResolve(rootPath)
  let rels: string[] = []
  if (await isGitRepo(rootReal)) {
    try {
      rels = await listRepoFiles(rootReal)
    } catch {
      rels = []
    }
  } else {
    const queue = ['']
    while (queue.length > 0 && rels.length < MAX_WALK) {
      const rel = queue.shift()!
      let dirents
      try {
        dirents = await readdir(join(rootReal, rel), { withFileTypes: true })
      } catch {
        continue
      }
      for (const d of dirents) {
        if (IGNORED_NAMES.has(d.name)) continue
        const childRel = rel ? `${rel}/${d.name}` : d.name
        if (d.isDirectory()) queue.push(childRel)
        else if (d.isFile()) rels.push(childRel)
      }
    }
  }
  const out: FileTreeNode[] = []
  for (const rel of rels) {
    if (!rel.toLowerCase().includes(q)) continue
    const name = rel.split('/').pop() || rel
    out.push({ name, path: join(rootReal, rel), relPath: rel, isDir: false, ext: extname(name).toLowerCase() })
    if (out.length >= limit) break
  }
  return out
}

export async function readLocalTextFile(
  rootPath: string,
  relPath: string
): Promise<{ content: string; isBinary: boolean; size: number; tooLarge?: boolean }> {
  const target = await resolveInside(rootPath, relPath)
  const st = await stat(target)
  if (!st.isFile()) throw new Error('不是文件')
  if (st.size > MAX_READ_BYTES) return { content: '', isBinary: false, size: st.size, tooLarge: true }
  const buf = await readFile(target)
  if (buf.subarray(0, 4096).includes(0)) return { content: '', isBinary: true, size: st.size }
  return { content: buf.toString('utf-8'), isBinary: false, size: st.size }
}

export async function writeLocalTextFile(rootPath: string, relPath: string, content: string): Promise<void> {
  if (typeof content !== 'string') throw new Error('非法文件内容')
  const target = await resolveInside(rootPath, relPath)
  await atomicWrite(target, content)
}
