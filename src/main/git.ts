import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isCommitHash } from '../shared/git'
import type {
  GitCommitDetail,
  GitCommitFile,
  GitCommitInfo,
  GitFileVersions,
  GitRepoSummary,
  GitStatusFile
} from '../shared/types'
import { atomicWrite, resolveInside } from './fsutil'

const execFileAsync = promisify(execFile)

/** quotePath=false: non-ASCII (e.g. Chinese) file names come back verbatim instead of "\346\226\260" */
const GIT_CONFIG = ['-c', 'core.quotePath=false', '-c', 'color.ui=false', '-c', 'log.showSignature=false']

async function runGit(repoPath: string, args: string[], maxBuffer = 16 * 1024 * 1024): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', repoPath, ...GIT_CONFIG, ...args], {
    maxBuffer,
    env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  })
  return stdout
}

function gitError(err: unknown, fallback: string): Error {
  const e = err as { stderr?: string; message?: string }
  const raw = `${e?.stderr ?? ''}\n${e?.message ?? ''}`
  if (/Please tell me who you are|unable to auto-detect email address/i.test(raw)) {
    return new Error(`${fallback}：Git 还没有设置用户名和邮箱，请先在终端运行 git config --global user.name "你的名字" 与 git config --global user.email "you@example.com"`)
  }
  if (/would be overwritten by checkout/i.test(raw)) {
    return new Error(`${fallback}：工作区有未提交的改动会被覆盖，请先提交或暂存（git stash）`)
  }
  const msg = (e?.stderr || e?.message || '').toString().trim().split('\n').filter(Boolean).slice(-2).join(' ')
  return new Error(msg ? `${fallback}：${msg}` : fallback)
}

export async function isGitRepo(repoPath: string): Promise<boolean> {
  if (!repoPath || !existsSync(repoPath)) return false
  try {
    return (await runGit(repoPath, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'
  } catch {
    return false
  }
}

function emptySummary(repoPath: string, error: string, extra: Partial<GitRepoSummary> = {}): GitRepoSummary {
  return {
    isRepo: false,
    repoPath,
    branch: '',
    detached: false,
    headHash: '',
    headShortHash: '',
    branches: [],
    dirtyFiles: [],
    commits: [],
    error,
    ...extra
  }
}

/* ------------------------------------------------------------------ */
/* Status                                                               */
/* ------------------------------------------------------------------ */

const SECRET_RE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|ed25519|ecdsa)(\.pub)?|credentials?(\..*)?\.json|.*secret.*|\.netrc|\.npmrc|\.pypirc)$/i
const ARTIFACT_RE = /\.(pt|pth|ckpt|safetensors|bin|h5|hdf5|onnx|npz|npy|pkl|pickle|joblib|tar|zip|gz|tgz|7z|mp4|mov|avi|parquet|arrow|tfrecord|lmdb|mdb|db|sqlite)$/i
const LARGE_BYTES = 20 * 1024 * 1024

export function parseStatusZ(out: string): GitStatusFile[] {
  const parts = out.split('\0')
  const files: GitStatusFile[] = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (!entry || entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const path = entry.slice(3)
    let origPath: string | undefined
    if (/[RC]/.test(xy)) origPath = parts[++i] || undefined
    files.push({
      code: xy.trim() || '?',
      path,
      origPath,
      untracked: xy === '??',
      isDir: path.endsWith('/')
    })
  }
  return files
}

async function flagFiles(repoPath: string, files: GitStatusFile[]): Promise<GitStatusFile[]> {
  return Promise.all(
    files.map(async (f) => {
      const out: GitStatusFile = { ...f }
      if (SECRET_RE.test(f.path.replace(/\/$/, ''))) out.flag = 'secret'
      else if (ARTIFACT_RE.test(f.path)) out.flag = 'artifact'
      if (!f.isDir && f.code !== 'D') {
        try {
          const st = await stat(join(repoPath, f.path))
          out.sizeBytes = st.size
          if (!out.flag && st.size > LARGE_BYTES) out.flag = 'large'
        } catch {
          // deleted / unreadable
        }
      }
      return out
    })
  )
}

/* ------------------------------------------------------------------ */
/* Summary / log                                                        */
/* ------------------------------------------------------------------ */

export async function getGitRepoSummary(repoPath: string, limit = 120): Promise<GitRepoSummary> {
  if (!repoPath) return emptySummary('', '未绑定代码仓库')
  if (!existsSync(repoPath)) return emptySummary(repoPath, '目录不存在')
  if (!(await isGitRepo(repoPath))) return emptySummary(repoPath, '当前目录尚未初始化 Git 仓库')

  let branch = ''
  let detached = false
  try {
    branch = (await runGit(repoPath, ['symbolic-ref', '--short', '-q', 'HEAD'])).trim()
  } catch {
    detached = true
  }

  let headHash = ''
  try {
    headHash = (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim()
  } catch {
    headHash = ''
  }
  if (!branch && !detached) detached = Boolean(headHash)

  let branches: string[] = []
  try {
    branches = (await runGit(repoPath, ['branch', '--format=%(refname:short)']))
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('('))
  } catch {
    branches = []
  }

  let dirtyFiles: GitStatusFile[] = []
  try {
    dirtyFiles = await flagFiles(repoPath, parseStatusZ(await runGit(repoPath, ['status', '--porcelain=v1', '-z'])))
  } catch {
    dirtyFiles = []
  }

  let commits: GitCommitInfo[] = []
  try {
    const fmt = ['%H', '%h', '%P', '%an', '%aI', '%ar', '%s', '%D'].join('%x1f') + '%x1e'
    const out = await runGit(repoPath, ['log', '--all', '--topo-order', `--max-count=${Math.max(1, Math.min(2000, limit))}`, `--format=${fmt}`])
    commits = out
      .split('\x1e')
      .map((rec) => rec.replace(/^\n/, ''))
      .filter((rec) => rec.trim())
      .map((rec) => {
        const p = rec.split('\x1f')
        return {
          hash: p[0] || '',
          shortHash: p[1] || '',
          parents: (p[2] || '').split(' ').filter(Boolean),
          author: p[3] || '',
          date: p[4] || '',
          relativeDate: p[5] || '',
          subject: p[6] || '',
          refs: (p[7] || '')
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
        }
      })
  } catch {
    commits = []
  }

  return {
    isRepo: true,
    repoPath,
    branch,
    detached,
    headHash,
    headShortHash: headHash.slice(0, 7),
    branches,
    dirtyFiles,
    commits
  }
}

/* ------------------------------------------------------------------ */
/* Commit detail / file versions                                        */
/* ------------------------------------------------------------------ */

function assertHash(hash: string): void {
  if (typeof hash !== 'string' || !isCommitHash(hash)) throw new Error('非法的 Commit 哈希')
}

async function parentsOf(repoPath: string, hash: string): Promise<string[]> {
  return (await runGit(repoPath, ['rev-list', '--parents', '-n', '1', hash])).trim().split(' ').slice(1).filter(Boolean)
}

function diffTreeArgs(hash: string, parents: string[]): string[] {
  // First-parent diff for merges, "everything added" for root commits
  return parents.length === 0 ? ['--no-commit-id', '--root', hash] : [`${hash}^1`, hash]
}

export function parseNameStatusZ(out: string): GitCommitFile[] {
  const parts = out.split('\0')
  const files: GitCommitFile[] = []
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i]
    if (!status) continue
    if (/^[RC]/.test(status)) {
      const origPath = parts[++i]
      const path = parts[++i]
      if (path) files.push({ status, path, origPath })
    } else {
      const path = parts[++i]
      if (path) files.push({ status, path })
    }
  }
  return files
}

export function parseNumstatZ(out: string): Map<string, { add?: number; del?: number }> {
  const parts = out.split('\0')
  const counts = new Map<string, { add?: number; del?: number }>()
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/)
    if (!m) continue
    let path = m[3]
    if (path === '') {
      i++ // old path of a rename
      path = parts[++i] ?? ''
    }
    counts.set(path, {
      add: m[1] === '-' ? undefined : Number(m[1]),
      del: m[2] === '-' ? undefined : Number(m[2])
    })
  }
  return counts
}

export async function getGitCommitDetail(repoPath: string, hash: string): Promise<GitCommitDetail> {
  assertHash(hash)
  const meta = await runGit(repoPath, ['show', '-s', '--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%aI', hash])
  const [fullHash, shortHash, subject, body, author, date] = meta.split('\x1f')
  const parents = await parentsOf(repoPath, hash)
  let files: GitCommitFile[] = []
  try {
    const range = diffTreeArgs(hash, parents)
    const [nameStatus, numstat] = await Promise.all([
      runGit(repoPath, ['diff-tree', '-r', '-z', '-M', '--name-status', ...range]),
      runGit(repoPath, ['diff-tree', '-r', '-z', '-M', '--numstat', ...range])
    ])
    const counts = parseNumstatZ(numstat)
    files = parseNameStatusZ(nameStatus).map((f) => ({
      ...f,
      additions: counts.get(f.path)?.add,
      deletions: counts.get(f.path)?.del
    }))
  } catch {
    files = []
  }
  return {
    hash: (fullHash || hash).trim(),
    shortHash: (shortHash || hash.slice(0, 7)).trim(),
    subject: (subject || '').trim(),
    body: (body || '').trim(),
    author: (author || '').trim(),
    date: (date || '').trim(),
    files
  }
}

const MAX_TEXT = 4 * 1024 * 1024
const looksBinary = (s: string): boolean => s.slice(0, 8000).includes('\0')

async function showBlob(repoPath: string, spec: string): Promise<string> {
  try {
    return await runGit(repoPath, ['show', spec], MAX_TEXT + 1024)
  } catch {
    return ''
  }
}

export async function getGitCommitFileVersions(
  repoPath: string,
  hash: string,
  filePath: string,
  origPath?: string
): Promise<GitFileVersions> {
  assertHash(hash)
  if (typeof filePath !== 'string' || !filePath || filePath.startsWith('-')) throw new Error('非法文件路径')
  const parents = await parentsOf(repoPath, hash)
  const original = parents.length > 0 ? await showBlob(repoPath, `${hash}^1:${origPath || filePath}`) : ''
  const modified = await showBlob(repoPath, `${hash}:${filePath}`)

  let workingTree: string | null = null
  let fileExists = false
  try {
    const abs = await resolveInside(repoPath, filePath)
    const st = await stat(abs)
    if (st.isFile()) {
      fileExists = true
      if (st.size <= MAX_TEXT) workingTree = await readFile(abs, 'utf-8')
    }
  } catch {
    fileExists = false
  }
  const isBinary = looksBinary(original) || looksBinary(modified) || (workingTree !== null && looksBinary(workingTree))
  if (isBinary) return { original: '', modified: '', workingTree: null, fileExists, isBinary: true }
  return { original, modified, workingTree, fileExists, isBinary: false }
}

/* ------------------------------------------------------------------ */
/* Write operations                                                     */
/* ------------------------------------------------------------------ */

export async function initGitRepo(repoPath: string, ignoreLines = ['.DS_Store', '*.tmp']): Promise<void> {
  if (await isGitRepo(repoPath)) return
  await runGit(repoPath, ['init'])
  const gi = join(repoPath, '.gitignore')
  if (!existsSync(gi)) await writeFile(gi, `${ignoreLines.join('\n')}\n`, 'utf-8')
}

/**
 * `files === 'all'`: stage everything (only used for the notes vault).
 * Otherwise only the given paths — which must be part of the current status — are committed,
 * leaving anything else (including files the user staged elsewhere) untouched.
 */
export async function commitChanges(
  repoPath: string,
  message: string,
  files: string[] | 'all'
): Promise<{ committed: boolean; output: string }> {
  const msg = String(message ?? '').trim() || `Snapshot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`
  try {
    if (files === 'all') {
      await runGit(repoPath, ['add', '-A', '--', '.', ':(exclude).ideas-conflicts/**', ':(exclude).ideas-write.lock/**'])
      const status = (await runGit(repoPath, ['status', '--porcelain=v1'])).trim()
      if (!status) return { committed: false, output: '没有需要提交的变更' }
      return { committed: true, output: (await runGit(repoPath, ['commit', '-m', msg])).trim() }
    }
    if (!Array.isArray(files) || files.length === 0) return { committed: false, output: '没有选择要提交的文件' }
    const status = parseStatusZ(await runGit(repoPath, ['status', '--porcelain=v1', '-z']))
    const allowed = new Map<string, GitStatusFile>()
    for (const f of status) allowed.set(f.path, f)
    const paths = new Set<string>()
    for (const p of files) {
      const entry = typeof p === 'string' ? allowed.get(p) : undefined
      if (!entry) throw new Error(`文件不在当前改动列表中：${String(p)}`)
      paths.add(entry.path)
      if (entry.origPath) paths.add(entry.origPath)
    }
    const list = Array.from(paths)
    await runGit(repoPath, ['add', '-A', '--', ...list])
    const out = await runGit(repoPath, ['commit', '-m', msg, '--only', '--', ...list])
    return { committed: true, output: out.trim() }
  } catch (err) {
    throw gitError(err, '提交失败')
  }
}

export async function createBranchFrom(repoPath: string, branchName: string, startPoint?: string): Promise<string> {
  const name = String(branchName ?? '').trim().replace(/\s+/g, '-')
  if (!name) throw new Error('分支名不能为空')
  try {
    await runGit(repoPath, ['check-ref-format', '--branch', name])
  } catch {
    throw new Error(`分支名不合法：${name}`)
  }
  if (startPoint !== undefined) {
    const branches = (await runGit(repoPath, ['branch', '--format=%(refname:short)'])).split('\n').map((s) => s.trim())
    if (!isCommitHash(startPoint) && !branches.includes(startPoint)) throw new Error('非法的起点')
  }
  try {
    const args = startPoint ? ['checkout', '-b', name, startPoint] : ['checkout', '-b', name]
    return (await runGit(repoPath, args)).trim()
  } catch (err) {
    throw gitError(err, '创建分支失败')
  }
}

export async function checkoutBranch(repoPath: string, branch: string): Promise<string> {
  const branches = (await runGit(repoPath, ['branch', '--format=%(refname:short)'])).split('\n').map((s) => s.trim())
  if (typeof branch !== 'string' || !branches.includes(branch)) throw new Error(`分支不存在：${String(branch)}`)
  try {
    return (await runGit(repoPath, ['checkout', branch, '--'])).trim()
  } catch (err) {
    throw gitError(err, '切换分支失败')
  }
}

export async function writeRepoFile(repoPath: string, filePath: string, content: string, expected?: string): Promise<void> {
  if (typeof content !== 'string') throw new Error('非法文件内容')
  const abs = await resolveInside(repoPath, filePath)
  await atomicWrite(abs, content, expected)
}

/** Tracked + untracked-but-not-ignored files (respects .gitignore), cached briefly. */
const lsCache = new Map<string, { at: number; files: string[] }>()
export async function listRepoFiles(repoPath: string): Promise<string[]> {
  const hit = lsCache.get(repoPath)
  if (hit && Date.now() - hit.at < 5000) return hit.files
  const out = await runGit(repoPath, ['ls-files', '-co', '--exclude-standard', '-z'], 64 * 1024 * 1024)
  const files = out.split('\0').filter(Boolean)
  lsCache.set(repoPath, { at: Date.now(), files })
  return files
}
