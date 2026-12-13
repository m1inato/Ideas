import { createHash, randomBytes } from 'node:crypto'
import { link, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type TrashFn = (absPath: string) => Promise<void>

export function hashContent(data: string | Uint8Array): string {
  return createHash('sha1').update(data).digest('hex').slice(0, 16)
}

/* ------------------------------------------------------------------ */
/* Own-write registry: lets the file watcher ignore writes made by us  */
/* ------------------------------------------------------------------ */

const DELETED = '<deleted>'
const recentWrites = new Map<string, { hash: string; at: number }>()

function remember(absPath: string, hash: string): void {
  const now = Date.now()
  recentWrites.set(resolve(absPath), { hash, at: now })
  if (recentWrites.size > 500) {
    for (const [k, v] of recentWrites) if (now - v.at > 10_000) recentWrites.delete(k)
  }
}

export function noteOwnDelete(absPath: string): void {
  remember(absPath, DELETED)
}

/** True when the file currently on disk is exactly what this app wrote a moment ago. */
export async function isOwnWrite(absPath: string): Promise<boolean> {
  const rec = recentWrites.get(resolve(absPath))
  if (!rec || Date.now() - rec.at > 10_000) return false
  try {
    return hashContent(await readFile(absPath)) === rec.hash
  } catch {
    return rec.hash === DELETED
  }
}

export class ChangedOnDisk extends Error {
  constructor(readonly path: string, readonly rev: string | null) {
    super('文件已变化，请重读后合并：' + path)
  }
}

export async function verifyRevision(path: string, expected: string | null): Promise<void> {
  const current = await readFile(path).then(hashContent, (err) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (current !== expected) throw new ChangedOnDisk(path, current)
}

/** Publish complete bytes only. A null precondition means create exclusively. */
export async function atomicWrite(absPath: string, data: string | Uint8Array, expected?: string | null): Promise<string> {
  const dir = dirname(absPath)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.${basename(absPath)}.${randomBytes(4).toString('hex')}.tmp`)
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf-8') : data
  const hash = hashContent(bytes)
  await writeFile(tmp, bytes, { flag: 'wx' })
  try {
    if (expected === null) {
      // Atomic exclusive creation, even against a writer outside Ideas.
      await link(tmp, absPath)
    } else {
      if (expected !== undefined) await verifyRevision(absPath, expected)
      await rename(tmp, absPath)
    }
    remember(absPath, hash)
  } finally {
    await rm(tmp, { force: true })
  }
  return hash
}

/* ------------------------------------------------------------------ */
/* Path safety                                                          */
/* ------------------------------------------------------------------ */

export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  if (rel === '') return true
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/** A single path segment usable as a file / folder name (no separators, no dot-files). */
export function isSafeSegment(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length < 200 &&
    !/[/\\\0]/.test(name) &&
    !name.startsWith('.')
  )
}

export async function realpathOrResolve(p: string): Promise<string> {
  try {
    return await realpath(p)
  } catch {
    return resolve(p)
  }
}

/**
 * Resolve `relPath` against `root` and guarantee the result stays inside `root`,
 * also after following symlinks (checked on the nearest existing ancestor).
 */
export async function resolveInside(root: string, relPath: string): Promise<string> {
  if (typeof relPath !== 'string' || relPath.includes('\0')) throw new Error('非法文件路径')
  const rootReal = await realpath(root)
  const target = resolve(rootReal, relPath)
  if (!isInside(target, rootReal)) throw new Error('非法文件路径')
  let probe = target
  for (;;) {
    try {
      const real = await realpath(probe)
      if (!isInside(real, rootReal)) throw new Error('非法文件路径')
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      const parent = dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }
  return target
}

/** Real path of `p` if it lies inside one of `roots` (after symlink resolution), else null. */
export async function insideAnyRoot(p: string, roots: string[]): Promise<string | null> {
  if (!p || p.includes('\0')) return null
  const real = await realpathOrResolve(p)
  for (const root of roots) {
    if (!root) continue
    const rootReal = await realpathOrResolve(root)
    if (isInside(real, rootReal)) return real
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Deleting with a safety net                                           */
/* ------------------------------------------------------------------ */

/**
 * Move to the system Trash; if that is impossible (unsupported volume…) move the item into
 * `<fallbackDir>/.ideas-trash/` instead of deleting it for good.
 */
export async function moveToTrash(absPath: string, trash: TrashFn, fallbackDir: string): Promise<void> {
  noteOwnDelete(absPath)
  try {
    await trash(absPath)
    return
  } catch {
    // fall through
  }
  const bin = join(fallbackDir, '.ideas-trash')
  await mkdir(bin, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await rename(absPath, join(bin, `${stamp}-${basename(absPath)}`))
}

export function slugify(input: string, maxLen = 48): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9぀-ヿ㐀-鿿가-힯]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '')
}
