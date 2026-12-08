import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import type { FileTreeNode } from '../shared/types'

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.next',
  'dist',
  'out',
  'build',
  '.idea',
  '.vscode',
  'wandb',
  'checkpoints',
  '__MACOSX'
])

const MAX_READ_BYTES = 1.5 * 1024 * 1024

export function listDirectoryTree(rootPath: string, maxDepth = 4): FileTreeNode[] {
  if (!rootPath || !existsSync(rootPath)) return []
  const root = resolve(rootPath)

  function walk(dir: string, depth: number): FileTreeNode[] {
    if (depth > maxDepth) return []
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      return []
    }

    const dirs: FileTreeNode[] = []
    const files: FileTreeNode[] = []

    for (const name of entries) {
      if (name === '.DS_Store') continue
      if (IGNORED_DIRS.has(name)) continue
      const fullPath = join(dir, name)
      let st
      try {
        st = statSync(fullPath)
      } catch {
        continue
      }
      const relPath = relative(root, fullPath)

      if (st.isDirectory()) {
        dirs.push({
          name,
          path: fullPath,
          relPath,
          isDir: true,
          ext: '',
          children: depth < maxDepth ? walk(fullPath, depth + 1) : []
        })
      } else if (st.isFile()) {
        const ext = extname(name).toLowerCase()
        files.push({
          name,
          path: fullPath,
          relPath,
          isDir: false,
          ext
        })
      }
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name))
    // Surface Markdown docs slightly ahead or neatly sorted alphabetically with .md first
    files.sort((a, b) => {
      const aMd = a.ext === '.md' ? 0 : 1
      const bMd = b.ext === '.md' ? 0 : 1
      if (aMd !== bMd) return aMd - bMd
      return a.name.localeCompare(b.name)
    })

    return [...dirs, ...files]
  }

  return walk(root, 0)
}

export function readLocalTextFile(
  rootPath: string,
  relPath: string
): { content: string; isBinary: boolean; size: number; tooLarge?: boolean } {
  const root = resolve(rootPath)
  const target = resolve(root, relPath)
  const rel = relative(root, target)
  if (rel.startsWith('..') || rel.startsWith('/')) {
    throw new Error('非法文件路径')
  }
  const st = statSync(target)
  if (st.size > MAX_READ_BYTES) {
    return { content: '', isBinary: false, size: st.size, tooLarge: true }
  }
  const buf = readFileSync(target)
  // Quick binary check on first 4KB
  const sampleLen = Math.min(buf.length, 4096)
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      return { content: '', isBinary: true, size: st.size }
    }
  }
  return { content: buf.toString('utf-8'), isBinary: false, size: st.size }
}

export function writeLocalTextFile(rootPath: string, relPath: string, content: string): void {
  const root = resolve(rootPath)
  const target = resolve(root, relPath)
  const rel = relative(root, target)
  if (rel.startsWith('..') || rel.startsWith('/')) {
    throw new Error('非法文件路径')
  }
  writeFileSync(target, content, 'utf-8')
}
