import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type {
  GitCommitDetail,
  GitCommitInfo,
  GitFileVersions,
  GitRepoSummary,
  GitStatusFile
} from '../shared/types'

const execFileAsync = promisify(execFile)

async function runGit(repoPath: string, args: string[], maxBuffer = 10 * 1024 * 1024): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
    maxBuffer,
    env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
  })
  return stdout
}

export async function isGitRepo(repoPath: string): Promise<boolean> {
  if (!repoPath || !existsSync(repoPath)) return false
  try {
    const out = await runGit(repoPath, ['rev-parse', '--is-inside-work-tree'])
    return out.trim() === 'true'
  } catch {
    return false
  }
}

export async function getGitRepoSummary(repoPath: string, limit = 120): Promise<GitRepoSummary> {
  if (!repoPath || !existsSync(repoPath)) {
    return {
      isRepo: false,
      repoPath: repoPath || '',
      branch: '',
      headHash: '',
      headShortHash: '',
      branches: [],
      dirtyFiles: [],
      commits: [],
      error: repoPath ? '目录不存在' : '未绑定代码仓库'
    }
  }

  const ok = await isGitRepo(repoPath)
  if (!ok) {
    return {
      isRepo: false,
      repoPath,
      branch: '',
      headHash: '',
      headShortHash: '',
      branches: [],
      dirtyFiles: [],
      commits: [],
      error: '当前目录尚未初始化 Git 仓库'
    }
  }

  let branch = ''
  try {
    branch = (await runGit(repoPath, ['symbolic-ref', '--short', 'HEAD'])).trim()
  } catch {
    try {
      branch = (await runGit(repoPath, ['rev-parse', '--short', 'HEAD'])).trim()
    } catch {
      branch = '(empty)'
    }
  }

  let headHash = ''
  let headShortHash = ''
  try {
    headHash = (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim()
    headShortHash = headHash.slice(0, 7)
  } catch {
    headHash = ''
    headShortHash = ''
  }

  let branches: string[] = []
  try {
    const out = await runGit(repoPath, ['branch', '--format=%(refname:short)'])
    branches = out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  } catch {
    branches = []
  }

  let dirtyFiles: GitStatusFile[] = []
  try {
    const out = await runGit(repoPath, ['status', '--porcelain'])
    dirtyFiles = out
      .split('\n')
      .filter((line) => line.length >= 4)
      .map((line) => ({
        code: line.slice(0, 2).trim() || '?',
        path: line.slice(3).trim()
      }))
  } catch {
    dirtyFiles = []
  }

  let commits: GitCommitInfo[] = []
  try {
    const sep = '\x1f'
    const recSep = '\x1e'
    const fmt = ['%H', '%h', '%P', '%an', '%aI', '%ar', '%s', '%D'].join(sep) + recSep
    const out = await runGit(repoPath, [
      'log',
      '--all',
      '--topo-order',
      `--max-count=${limit}`,
      `--format=${fmt}`
    ])
    commits = out
      .split(recSep)
      .map((rec) => rec.trim())
      .filter(Boolean)
      .map((rec) => {
        const parts = rec.split(sep)
        const refsRaw = parts[7] || ''
        const refs = refsRaw
          .split(',')
          .map((r) => r.trim())
          .filter(Boolean)
        return {
          hash: parts[0] || '',
          shortHash: parts[1] || '',
          parents: (parts[2] || '').split(' ').filter(Boolean),
          author: parts[3] || '',
          date: parts[4] || '',
          relativeDate: parts[5] || '',
          subject: parts[6] || '',
          refs
        }
      })
  } catch {
    commits = []
  }

  return {
    isRepo: true,
    repoPath,
    branch,
    headHash,
    headShortHash,
    branches,
    dirtyFiles,
    commits
  }
}

export async function getGitCommitDetail(repoPath: string, hash: string): Promise<GitCommitDetail> {
  const sep = '\x1f'
  const metaOut = await runGit(repoPath, [
    'show',
    '-s',
    `--format=%H${sep}%h${sep}%s${sep}%b${sep}%an${sep}%aI`,
    hash
  ])
  const [fullHash, shortHash, subject, body, author, date] = metaOut.split(sep)

  let stat = ''
  try {
    stat = await runGit(repoPath, ['show', '--stat', '--format=', hash])
  } catch {
    stat = ''
  }

  const files: { status: string; path: string; additions?: number; deletions?: number }[] = []
  try {
    const statusOut = await runGit(repoPath, ['show', '--name-status', '--format=', hash])
    const numstatOut = await runGit(repoPath, ['show', '--numstat', '--format=', hash])
    const counts = new Map<string, { add?: number; del?: number }>()
    for (const line of numstatOut.split('\n')) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
      if (m) {
        counts.set(m[3], {
          add: m[1] === '-' ? undefined : Number(m[1]),
          del: m[2] === '-' ? undefined : Number(m[2])
        })
      }
    }
    for (const line of statusOut.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parts = trimmed.split('\t')
      const status = parts[0]
      const filePath = parts[parts.length - 1]
      const c = counts.get(filePath)
      files.push({
        status,
        path: filePath,
        additions: c?.add,
        deletions: c?.del
      })
    }
  } catch {
    // ignore file parsing errors
  }

  let diff = ''
  try {
    diff = await runGit(repoPath, ['show', '--patch', '--format=', '--unified=3', hash])
    if (diff.length > 180000) {
      diff = diff.slice(0, 180000) + '\n\n... [Diff 内容过长，已截断显示] ...'
    }
  } catch (err) {
    diff = `无法获取 Diff: ${String(err)}`
  }

  return {
    hash: (fullHash || hash).trim(),
    shortHash: (shortHash || hash.slice(0, 7)).trim(),
    subject: (subject || '').trim(),
    body: (body || '').trim(),
    author: (author || '').trim(),
    date: (date || '').trim(),
    stat: stat.trim(),
    diff,
    files
  }
}

export async function initGitRepo(repoPath: string): Promise<void> {
  if (!(await isGitRepo(repoPath))) {
    await runGit(repoPath, ['init'])
    const gi = join(repoPath, '.gitignore')
    if (!existsSync(gi)) {
      writeFileSync(gi, '.DS_Store\n*.tmp\n', 'utf-8')
    }
  }
}

export async function commitAll(repoPath: string, message: string): Promise<{ committed: boolean; output: string }> {
  await initGitRepo(repoPath)
  await runGit(repoPath, ['add', '-A'])
  const status = (await runGit(repoPath, ['status', '--porcelain'])).trim()
  if (!status) {
    return { committed: false, output: '没有需要提交的变更' }
  }
  const msg = message.trim() || `Snapshot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`
  const out = await runGit(repoPath, ['commit', '-m', msg])
  return { committed: true, output: out.trim() }
}

export async function createBranchFrom(
  repoPath: string,
  branchName: string,
  startPoint?: string
): Promise<string> {
  const cleanName = branchName.trim().replace(/\s+/g, '-')
  if (!cleanName) throw new Error('分支名不能为空')
  const args = startPoint ? ['checkout', '-b', cleanName, startPoint] : ['checkout', '-b', cleanName]
  return (await runGit(repoPath, args)).trim()
}

export async function checkoutRef(repoPath: string, ref: string): Promise<string> {
  const cleanRef = ref.trim()
  if (!cleanRef) throw new Error('目标分支或 Commit 不能为空')
  return (await runGit(repoPath, ['checkout', cleanRef])).trim()
}

export async function getGitCommitFileVersions(
  repoPath: string,
  hash: string,
  filePath: string
): Promise<GitFileVersions> {
  let original = ''
  try {
    original = await runGit(repoPath, ['show', `${hash}^:${filePath}`])
  } catch {
    original = ''
  }

  let modified = ''
  try {
    modified = await runGit(repoPath, ['show', `${hash}:${filePath}`])
  } catch {
    modified = ''
  }

  const absPath = resolve(repoPath, filePath)
  const rel = relative(resolve(repoPath), absPath)
  const isSafe = !rel.startsWith('..') && !rel.startsWith('/')
  const fileExists = isSafe && existsSync(absPath)
  let workingTree: string | null = null
  if (fileExists) {
    try {
      workingTree = readFileSync(absPath, 'utf-8')
    } catch {
      workingTree = null
    }
  }

  return { original, modified, workingTree, fileExists }
}

export function writeRepoFile(repoPath: string, filePath: string, content: string): void {
  const root = resolve(repoPath)
  const absPath = resolve(root, filePath)
  const rel = relative(root, absPath)
  if (rel.startsWith('..') || rel.startsWith('/')) {
    throw new Error('非法文件路径')
  }
  writeFileSync(absPath, content, 'utf-8')
}
