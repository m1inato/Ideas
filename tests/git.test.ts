import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  checkoutBranch,
  commitChanges,
  createBranchFrom,
  getGitCommitDetail,
  getGitCommitFileVersions,
  getGitRepoSummary,
  parseStatusZ
} from '../src/main/git'
import { commitMatches } from '../src/shared/git'
import { git, initRepo, tempDir } from './helpers'

let repo: string

beforeEach(() => {
  repo = join(tempDir(), 'repo')
  initRepo(repo)
  writeFileSync(join(repo, 'train.py'), 'print(1)\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'init')
})

describe('non-ASCII file names', () => {
  it('commit details and file versions work for Chinese node files', async () => {
    mkdirSync(join(repo, 'nodes'))
    writeFileSync(join(repo, 'nodes', 'n05-新分支.md'), '# 新分支\n')
    const summary = await getGitRepoSummary(repo)
    expect(summary.dirtyFiles.map((f) => f.path)).toContain('nodes/')
    await commitChanges(repo, 'add node', 'all')
    const head = (await getGitRepoSummary(repo)).headHash
    const detail = await getGitCommitDetail(repo, head)
    expect(detail.files).toEqual([{ status: 'A', path: 'nodes/n05-新分支.md', additions: 1, deletions: 0 }])
    const v = await getGitCommitFileVersions(repo, head, detail.files[0].path)
    expect(v.modified).toBe('# 新分支\n')
    expect(v.fileExists).toBe(true)
  })
})

describe('status parsing', () => {
  it('handles spaces, renames and untracked folders', () => {
    const out = ' M b c.txt\0R  new.txt\0old.txt\0?? outputs/\0'
    expect(parseStatusZ(out)).toEqual([
      { code: 'M', path: 'b c.txt', origPath: undefined, untracked: false, isDir: false },
      { code: 'R', path: 'new.txt', origPath: 'old.txt', untracked: false, isDir: false },
      { code: '??', path: 'outputs/', origPath: undefined, untracked: true, isDir: true }
    ])
  })
})

describe('committing a code repository', () => {
  it('commits only the selected files and flags secrets / artifacts', async () => {
    writeFileSync(join(repo, 'train.py'), 'print(2)\n')
    writeFileSync(join(repo, '.env'), 'OPENAI_API_KEY=sk-x\n')
    writeFileSync(join(repo, 'model.pt'), 'weights')
    const summary = await getGitRepoSummary(repo)
    const byPath = new Map(summary.dirtyFiles.map((f) => [f.path, f]))
    expect(byPath.get('.env')?.flag).toBe('secret')
    expect(byPath.get('model.pt')?.flag).toBe('artifact')
    expect(byPath.get('train.py')?.flag).toBeUndefined()
    await commitChanges(repo, 'tweak', ['train.py'])
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('train.py')
    expect(git(repo, 'status', '--porcelain')).toContain('?? .env')
  })

  it('refuses paths that are not part of the current changes', async () => {
    await expect(commitChanges(repo, 'x', ['../../etc/passwd'])).rejects.toThrow('不在当前改动列表')
    await expect(commitChanges(repo, 'x', ['--amend'])).rejects.toThrow()
  })
})

describe('branches', () => {
  it('validates names and refuses option injection', async () => {
    await expect(createBranchFrom(repo, '-bad')).rejects.toThrow('不合法')
    await createBranchFrom(repo, 'exp/flow matching')
    expect(git(repo, 'branch', '--show-current').trim()).toBe('exp/flow-matching')
    await expect(checkoutBranch(repo, '--orphan=evil')).rejects.toThrow('分支不存在')
    await checkoutBranch(repo, 'main')
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main')
  })

  it('reports a detached HEAD', async () => {
    const head = git(repo, 'rev-parse', 'HEAD').trim()
    git(repo, 'checkout', '-q', head)
    const s = await getGitRepoSummary(repo)
    expect(s.detached).toBe(true)
    expect(s.branch).toBe('')
  })
})

describe('commit matching', () => {
  it('matches abbreviations of any length (git prints longer %h in big repos)', () => {
    const full = 'c377d6b95a1f2e3d4c5b6a79881726354a5b6c7d'
    expect(commitMatches('c377d6b95a', full)).toBe(true)
    expect(commitMatches('c377d6b', full)).toBe(true)
    expect(commitMatches(full, full)).toBe(true)
    expect(commitMatches('c377d6', full)).toBe(false)
    expect(commitMatches('d377d6b95a', full)).toBe(false)
  })
})
