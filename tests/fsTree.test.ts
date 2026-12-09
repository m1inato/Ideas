import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { listDirectory, readLocalTextFile, searchFiles, writeLocalTextFile } from '../src/main/fsTree'
import { insideAnyRoot, resolveInside } from '../src/main/fsutil'
import { git, initRepo, tempDir } from './helpers'

let root: string
let outside: string

beforeEach(() => {
  const base = tempDir()
  root = join(base, 'repo')
  outside = join(base, 'secret')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true })
  mkdirSync(join(root, 'data', 'train'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(outside, 'id_rsa'), 'PRIVATE')
  writeFileSync(join(root, 'README.md'), '# hi')
  writeFileSync(join(root, 'src', 'model.py'), 'x = 1')
  for (let i = 0; i < 30; i++) writeFileSync(join(root, 'data', 'train', `${i}.jpg`), '')
})

describe('directory listing', () => {
  it('returns one level, folders first, hides node_modules', async () => {
    const { entries } = await listDirectory(root, '')
    expect(entries.map((e) => e.name)).toEqual(['data', 'src', 'README.md'])
    const sub = await listDirectory(root, 'data/train')
    expect(sub.entries).toHaveLength(30)
  })

  it('search respects .gitignore in repositories', async () => {
    initRepo(root)
    writeFileSync(join(root, '.gitignore'), 'data/\n')
    git(root, 'add', '-A')
    const hits = await searchFiles(root, 'model')
    expect(hits.map((h) => h.relPath)).toEqual(['src/model.py'])
    expect(await searchFiles(root, '.jpg')).toEqual([])
  })
})

describe('path safety', () => {
  it('rejects traversal, absolute paths and symlink escapes', async () => {
    await expect(resolveInside(root, '../secret/id_rsa')).rejects.toThrow('非法')
    await expect(resolveInside(root, join(outside, 'id_rsa'))).rejects.toThrow('非法')
    symlinkSync(outside, join(root, 'link'))
    await expect(readLocalTextFile(root, 'link/id_rsa')).rejects.toThrow('非法')
    await expect(writeLocalTextFile(root, 'link/evil.sh', 'x')).rejects.toThrow('非法')
    await expect(readLocalTextFile(root, 'src/model.py')).resolves.toMatchObject({ content: 'x = 1' })
  })

  it('symlinked folders pointing outside are not listed', async () => {
    symlinkSync(outside, join(root, 'link'))
    const { entries } = await listDirectory(root, '')
    expect(entries.map((e) => e.name)).not.toContain('link')
  })

  it('file protocol roots are enforced', async () => {
    expect(await insideAnyRoot(join(root, 'README.md'), [root])).toBeTruthy()
    expect(await insideAnyRoot(join(outside, 'id_rsa'), [root])).toBeNull()
    expect(await insideAnyRoot(`${root}/../secret/id_rsa`, [root])).toBeNull()
  })
})
