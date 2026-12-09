import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  Link2,
  Maximize2,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Unlink
} from 'lucide-react'
import { commitMatches } from '../../../shared/git'
import type { FileTreeNode, GitRepoSummary, GitStatusFile, ProjectRecord, RepoRef, ResearchNode } from '../../../shared/types'
import { errMsg } from '../lib/files'
import { computeGitGraphRows } from '../lib/gitGraph'
import { renderMarkdown, resolvePosixPath } from '../lib/markdown'

const MonacoCodeModal = lazy(() => import('./MonacoCodeModal'))
const MonacoDiffModal = lazy(() => import('./MonacoDiffModal'))

interface GitSidebarProps {
  project: ProjectRecord
  vaultPath: string
  codeGit: GitRepoSummary | null
  vaultGit: GitRepoSummary | null
  selectedNode: ResearchNode | null
  focusCommit: { hash: string; nonce: number } | null
  width: number
  onResizeWidth: (w: number) => void
  onBindCodeRepo: () => Promise<void>
  onTrustRepo: () => Promise<void>
  onUnbindRepo: () => Promise<void>
  onRefreshGit: () => Promise<void>
  onBindCommitToNode: (commitHash: string, branchName: string) => Promise<void>
  onCheckout: (repo: RepoRef, branch: string) => Promise<void>
  onCommit: (repo: RepoRef, message: string, files?: string[]) => Promise<boolean>
  onCreateBranch: (repo: RepoRef, name: string, startPoint: string) => Promise<boolean>
  onInitVaultGit: () => Promise<void>
  onFocusCanvasNode: (nodeId: string) => void
  onOverlayChange?: (open: boolean) => void
  onToast: (msg: string) => void
}

const ROW_H = 35
const LANE_W = 14
const GRAPH_PAD = 14

const FLAG_LABEL: Record<NonNullable<GitStatusFile['flag']>, string> = {
  secret: '可能含密钥',
  large: '大文件',
  artifact: '模型 / 数据'
}

function formatBytes(n?: number): string {
  if (n === undefined) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const ModalFallback: React.FC = () => (
  <div className="modal-backdrop">
    <div className="modal-loading">加载编辑器…</div>
  </div>
)

export const GitSidebar: React.FC<GitSidebarProps> = ({
  project,
  vaultPath,
  codeGit,
  vaultGit,
  selectedNode,
  focusCommit,
  width,
  onResizeWidth,
  onBindCodeRepo,
  onTrustRepo,
  onUnbindRepo,
  onRefreshGit,
  onBindCommitToNode,
  onCheckout,
  onCommit,
  onCreateBranch,
  onInitVaultGit,
  onFocusCanvasNode,
  onOverlayChange,
  onToast
}) => {
  const [panelTab, setPanelTab] = useState<'files' | 'git'>('files')
  const [gitSubMode, setGitSubMode] = useState<'code' | 'vault'>(project.gitRepoPath ? 'code' : 'vault')

  // Lazy directory tree
  const [children, setChildren] = useState<Record<string, FileTreeNode[]>>({})
  const [truncated, setTruncated] = useState<Record<string, number>>({})
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [showFileSearch, setShowFileSearch] = useState(false)
  const [fileQuery, setFileQuery] = useState('')
  const [searchResults, setSearchResults] = useState<FileTreeNode[] | null>(null)
  const [activeMdRelPath, setActiveMdRelPath] = useState<string | null>(null)
  const [activeMdContent, setActiveMdContent] = useState('')
  const [codeModalRelPath, setCodeModalRelPath] = useState<string | null>(null)

  // Git
  const [selectedHash, setSelectedHash] = useState<string | null>(null)
  const [diffModalHash, setDiffModalHash] = useState<string | null>(null)
  const [snapshotMsg, setSnapshotMsg] = useState('')
  const [commitPanelOpen, setCommitPanelOpen] = useState(false)
  const [commitSelection, setCommitSelection] = useState<Set<string>>(new Set())
  const [branchFrom, setBranchFrom] = useState<string | null>(null)
  const [branchName, setBranchName] = useState('')
  const graphScrollRef = useRef<HTMLDivElement>(null)

  const repoBound = Boolean(project.gitRepoPath)
  const repoUsable = repoBound && project.repoTrusted
  const dirRoot = project.gitRepoPath || ''

  useEffect(() => {
    onOverlayChange?.(Boolean(codeModalRelPath || diffModalHash))
  }, [codeModalRelPath, diffModalHash, onOverlayChange])
  useEffect(() => () => onOverlayChange?.(false), [onOverlayChange])

  const loadDir = useCallback(
    async (relDir: string) => {
      try {
        const res = await window.ideas.listDir(project.id, relDir)
        setChildren((prev) => ({ ...prev, [relDir]: res.entries }))
        setTruncated((prev) => ({ ...prev, [relDir]: res.truncated }))
      } catch (err) {
        if (relDir === '') setChildren({})
        onToast(errMsg(err, '读取目录失败'))
      }
    },
    [project.id, onToast]
  )

  useEffect(() => {
    setActiveMdRelPath(null)
    setActiveMdContent('')
    setChildren({})
    setTruncated({})
    setExpandedDirs(new Set())
    setSearchResults(null)
    setFileQuery('')
    if (repoUsable) void loadDir('')
  }, [project.id, dirRoot, repoUsable, loadDir])

  // File-name search runs in the main process (git ls-files respects .gitignore)
  useEffect(() => {
    const q = fileQuery.trim()
    if (!q || !repoUsable) {
      setSearchResults(null)
      return
    }
    const t = setTimeout(() => {
      window.ideas
        .searchFiles(project.id, q)
        .then(setSearchResults)
        .catch(() => setSearchResults([]))
    }, 180)
    return () => clearTimeout(t)
  }, [fileQuery, project.id, repoUsable])

  const refreshTree = async (): Promise<void> => {
    await loadDir('')
    for (const d of expandedDirs) await loadDir(d)
  }

  // A folder was just bound (or the project changed): show its repository rather than the notes vault
  useEffect(() => {
    setGitSubMode(project.gitRepoPath ? 'code' : 'vault')
  }, [project.id, project.gitRepoPath])

  // Canvas commit badge clicked → show it in the Git tab
  useEffect(() => {
    if (!focusCommit) return
    setPanelTab('git')
    setGitSubMode('code')
    setSelectedHash(focusCommit.hash)
  }, [focusCommit])

  useEffect(() => {
    if (gitSubMode === 'code' && selectedNode?.gitCommit) setSelectedHash(selectedNode.gitCommit)
  }, [selectedNode?.id, selectedNode?.gitCommit, gitSubMode])

  const openMarkdown = async (relPath: string): Promise<boolean> => {
    try {
      const res = await window.ideas.readRepoFile(project.id, relPath)
      if (res.isBinary || res.tooLarge) return false
      setActiveMdRelPath(relPath)
      setActiveMdContent(res.content)
      return true
    } catch (err) {
      onToast(errMsg(err, `未找到文档：${relPath}`))
      return true
    }
  }

  const openTreeFile = async (node: FileTreeNode): Promise<void> => {
    if (node.isDir) {
      const next = new Set(expandedDirs)
      if (next.has(node.relPath)) next.delete(node.relPath)
      else {
        next.add(node.relPath)
        if (!children[node.relPath]) void loadDir(node.relPath)
      }
      setExpandedDirs(next)
      return
    }
    if (['.md', '.mdx', '.txt'].includes(node.ext)) {
      if (!(await openMarkdown(node.relPath))) {
        onToast('文件过大或为二进制，改用大窗口打开')
        setCodeModalRelPath(node.relPath)
      }
    } else {
      setCodeModalRelPath(node.relPath)
    }
  }

  const activeMdBaseDir = useMemo(() => {
    if (!dirRoot || !activeMdRelPath) return dirRoot
    const idx = activeMdRelPath.lastIndexOf('/')
    return idx === -1 ? dirRoot : `${dirRoot}/${activeMdRelPath.slice(0, idx)}`
  }, [dirRoot, activeMdRelPath])

  // Relative .md links stay inside the sidebar reader; code files open in the editor window
  const handleSidebarMarkdownClick = async (e: React.MouseEvent<HTMLDivElement>): Promise<void> => {
    const anchor = (e.target as HTMLElement | null)?.closest('a')
    const href = anchor?.getAttribute('href') || ''
    if (!anchor || !href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return
    e.preventDefault()
    let decoded = href
    try {
      decoded = decodeURIComponent(href)
    } catch {
      // keep raw
    }
    const absTarget = resolvePosixPath(activeMdBaseDir, decoded)
    const root = dirRoot.replace(/\/+$/, '')
    if (!absTarget.startsWith(`${root}/`)) {
      onToast('链接指向绑定目录之外')
      return
    }
    const rel = absTarget.slice(root.length + 1)
    if (/\.(md|mdx|txt)$/i.test(rel)) {
      if (!(await openMarkdown(rel))) setCodeModalRelPath(rel)
    } else {
      setCodeModalRelPath(rel)
    }
  }

  const renderTreeNodes = (relDir: string, depth: number): React.ReactNode => {
    const list = children[relDir]
    if (!list) return <div className="ft-row ft-loading" style={{ paddingLeft: 10 + depth * 14 }}>加载中…</div>
    return (
      <>
        {list.map((n) => {
          const isExpanded = expandedDirs.has(n.relPath)
          const isMd = n.ext === '.md' || n.ext === '.mdx'
          return (
            <React.Fragment key={n.relPath}>
              <button
                className={`ft-row ${activeMdRelPath === n.relPath ? 'active' : ''}`}
                style={{ paddingLeft: 10 + depth * 14 }}
                onClick={() => void openTreeFile(n)}
                title={n.isDir ? n.relPath : isMd ? '在边栏阅读 Markdown' : '放大到代码编辑器打开'}
              >
                {n.isDir ? (
                  <>
                    {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <Folder size={13} className="ft-icon dir" />
                  </>
                ) : (
                  <>
                    <span style={{ width: 12 }} />
                    {isMd ? <FileText size={13} className="ft-icon md" /> : <FileCode2 size={13} className="ft-icon code" />}
                  </>
                )}
                <span className="truncate ft-name">{n.name}</span>
                {!n.isDir && !isMd && <Maximize2 size={10} className="ft-pop-hint" />}
              </button>
              {n.isDir && isExpanded && renderTreeNodes(n.relPath, depth + 1)}
            </React.Fragment>
          )
        })}
        {(truncated[relDir] ?? 0) > 0 && (
          <div className="ft-row ft-loading" style={{ paddingLeft: 10 + depth * 14 }}>
            … 还有 {truncated[relDir]} 项未显示（用搜索查找）
          </div>
        )}
        {list.length === 0 && depth > 0 && (
          <div className="ft-row ft-loading" style={{ paddingLeft: 10 + depth * 14 }}>
            空文件夹
          </div>
        )}
      </>
    )
  }

  // ---------------- Git ----------------
  const activeRepo: RepoRef = gitSubMode === 'code' ? { kind: 'code', projectId: project.id } : { kind: 'vault' }
  const activeSummary = gitSubMode === 'code' ? codeGit : vaultGit
  const activeRepoRoot = gitSubMode === 'code' ? dirRoot : vaultPath

  const nodesByCommitPrefix = useMemo(() => {
    const map = new Map<string, ResearchNode[]>()
    if (gitSubMode !== 'code') return map
    for (const n of project.nodes) {
      if (!n.gitCommit || n.gitCommit.length < 7) continue
      const key = n.gitCommit.slice(0, 7).toLowerCase()
      map.set(key, [...(map.get(key) ?? []), n])
    }
    return map
  }, [project.nodes, gitSubMode])

  const { rows, maxLanes } = useMemo(() => computeGitGraphRows(activeSummary?.commits || []), [activeSummary?.commits])
  const svgWidth = Math.max(36, GRAPH_PAD * 2 + maxLanes * LANE_W)

  // Pre-select what is safe to commit: tracked changes and small new files, never secrets / artifacts
  const dirtyKey = (activeSummary?.dirtyFiles ?? []).map((f) => `${f.code}:${f.path}`).join('|')
  useEffect(() => {
    const files = activeSummary?.dirtyFiles ?? []
    setCommitSelection(new Set(files.filter((f) => !f.flag && !f.isDir).map((f) => f.path)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirtyKey, gitSubMode])

  useEffect(() => {
    if (!selectedHash || panelTab !== 'git') return
    const idx = rows.findIndex((r) => commitMatches(selectedHash, r.commit.hash))
    if (idx >= 0) graphScrollRef.current?.scrollTo({ top: Math.max(0, idx * ROW_H - 120), behavior: 'smooth' })
  }, [selectedHash, rows, panelTab])

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    const onMove = (ev: MouseEvent): void => onResizeWidth(Math.min(620, Math.max(270, startW + (startX - ev.clientX))))
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const defaultMsg = (): string => `Snapshot ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`

  const handleVaultSnapshot = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (await onCommit(activeRepo, snapshotMsg.trim() || defaultMsg())) setSnapshotMsg('')
  }

  const handleCodeCommit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const files = Array.from(commitSelection)
    if (files.length === 0) {
      onToast('请至少勾选一个文件')
      return
    }
    if (await onCommit(activeRepo, snapshotMsg.trim() || defaultMsg(), files)) {
      setSnapshotMsg('')
      setCommitPanelOpen(false)
    }
  }

  const submitBranch = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!branchFrom || !branchName.trim()) return
    if (await onCreateBranch(activeRepo, branchName.trim(), branchFrom)) {
      setBranchFrom(null)
      setBranchName('')
    }
  }

  const needsTrust = repoBound && !project.repoTrusted

  const trustPanel = (
    <div className="git-sb-empty">
      <ShieldCheck size={24} />
      <div className="muted-text">需要授权访问这个目录</div>
      <div className="muted-text mono-meta" style={{ wordBreak: 'break-all' }}>
        {project.gitRepoPath}
      </div>
      <div className="muted-text" style={{ fontSize: 11.5 }}>
        路径来自 project.yaml（可能由其他电脑同步而来），确认后 Ideas 才会读写其中的文件
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-primary btn-xs" onClick={() => void onTrustRepo()}>
          授权访问
        </button>
        <button className="btn btn-secondary btn-xs" onClick={() => void onBindCodeRepo()}>
          重新选择目录
        </button>
      </div>
    </div>
  )

  return (
    <aside className="git-sidebar minimal-git-sb" style={{ width }}>
      <div className="sidebar-resizer" onMouseDown={startResize} />

      <div className="mgit-header">
        <div className="mgit-mode-tabs">
          <button className={`mgit-tab ${panelTab === 'files' ? 'active' : ''}`} onClick={() => setPanelTab('files')}>
            文档
          </button>
          <button className={`mgit-tab ${panelTab === 'git' ? 'active' : ''}`} onClick={() => setPanelTab('git')}>
            Git
          </button>
        </div>
        <div className="mgit-header-right">
          {panelTab === 'files' ? (
            <>
              {repoUsable && !activeMdRelPath && (
                <button
                  className={`icon-btn ${showFileSearch ? 'is-on' : ''}`}
                  onClick={() => {
                    setShowFileSearch((v) => !v)
                    setFileQuery('')
                  }}
                  title="搜索文件名"
                >
                  <Search size={13} />
                </button>
              )}
              <button className="icon-btn" onClick={() => void onBindCodeRepo()} title={dirRoot ? `当前目录：${dirRoot}（点击更换）` : '选择代码/文档目录'}>
                <FolderOpen size={13} />
              </button>
              {repoBound && (
                <button className="icon-btn" onClick={() => void onUnbindRepo()} title="解除绑定（不会删除任何文件）">
                  <Unlink size={12} />
                </button>
              )}
              {repoUsable && (
                <button className="icon-btn" onClick={() => void refreshTree()} title="刷新目录">
                  <RefreshCw size={12} />
                </button>
              )}
            </>
          ) : (
            <>
              <div className="git-sub-pills">
                <button className={gitSubMode === 'code' ? 'active' : ''} onClick={() => setGitSubMode('code')}>
                  代码
                </button>
                <button className={gitSubMode === 'vault' ? 'active' : ''} onClick={() => setGitSubMode('vault')}>
                  笔记
                </button>
              </div>
              <button className="icon-btn" onClick={() => void onRefreshGit()} title="刷新 Git">
                <RefreshCw size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {panelTab === 'files' ? (
        !repoBound ? (
          <div className="git-sb-empty">
            <FolderGit2 size={24} />
            <div className="muted-text">绑定一个代码或文档目录</div>
            <div className="muted-text" style={{ fontSize: 11.5 }}>
              边栏直接浏览目录树和 Markdown 文档，点代码文件自动放大到 VS Code 编辑器
            </div>
            <button className="btn btn-secondary btn-xs" onClick={() => void onBindCodeRepo()}>
              选择目录
            </button>
          </div>
        ) : needsTrust ? (
          trustPanel
        ) : activeMdRelPath ? (
          <div className="sb-md-reader">
            <div className="sb-md-bar">
              <button className="back-link-btn" style={{ padding: '2px 5px', fontSize: 12 }} onClick={() => setActiveMdRelPath(null)}>
                <ArrowLeft size={12} /> 目录
              </button>
              <span className="mono-meta truncate" style={{ flex: 1 }} title={activeMdRelPath}>
                {activeMdRelPath.split('/').pop()}
              </span>
              <button
                className="icon-btn"
                onClick={async () => {
                  await window.ideas.copyText(`# ${activeMdRelPath}\n\n${activeMdContent}`)
                  onToast('已复制该文档内容给 AI')
                }}
                title="复制给 AI"
              >
                <Copy size={12} />
              </button>
              <button className="icon-btn" onClick={() => setCodeModalRelPath(activeMdRelPath)} title="放大窗口阅读 / 编辑">
                <Maximize2 size={12} />
              </button>
            </div>
            <div className="sb-md-scroll">
              <div
                className="markdown-preview"
                data-base-dir={activeMdBaseDir}
                onClick={(e) => void handleSidebarMarkdownClick(e)}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(activeMdContent || '*空文档*', activeMdBaseDir) }}
              />
            </div>
          </div>
        ) : (
          <div className="ft-container">
            {showFileSearch && (
              <div className="ft-search-wrap">
                <Search size={13} className="muted-icon" />
                <input type="text" autoFocus placeholder="按文件名搜索（遵循 .gitignore）..." value={fileQuery} onChange={(e) => setFileQuery(e.target.value)} />
              </div>
            )}
            <div className="ft-scroll">
              {searchResults ? (
                searchResults.length === 0 ? (
                  <div className="empty-state compact">未找到匹配文件</div>
                ) : (
                  searchResults.map((n) => (
                    <button key={n.relPath} className="ft-row" style={{ paddingLeft: 10 }} onClick={() => void openTreeFile(n)} title={n.relPath}>
                      {n.ext === '.md' ? <FileText size={13} className="ft-icon md" /> : <FileCode2 size={13} className="ft-icon code" />}
                      <span className="truncate ft-name">{n.relPath}</span>
                    </button>
                  ))
                )
              ) : (
                renderTreeNodes('', 0)
              )}
            </div>
          </div>
        )
      ) : gitSubMode === 'code' && (needsTrust || activeSummary?.needsTrust) ? (
        trustPanel
      ) : !activeSummary || !activeSummary.isRepo ? (
        <div className="git-sb-empty">
          <GitBranch size={22} />
          <div className="muted-text">
            {gitSubMode === 'code' ? (repoBound ? activeSummary?.error || '该目录还不是 Git 仓库' : '绑定代码仓后显示提交图') : '初始化 Vault Git 快照'}
          </div>
          {gitSubMode === 'code' ? (
            <button className="btn btn-secondary btn-xs" onClick={() => void onBindCodeRepo()}>
              选择仓库目录
            </button>
          ) : (
            <button className="btn btn-secondary btn-xs" onClick={() => void onInitVaultGit()}>
              初始化 Git
            </button>
          )}
        </div>
      ) : (
        <div className="git-sb-body">
          <div className="mgit-branch-strip">
            <GitBranch size={11} className="muted-icon" />
            <select
              className="mgit-branch-select"
              value={activeSummary.detached ? '' : activeSummary.branch}
              onChange={(e) => e.target.value && void onCheckout(activeRepo, e.target.value)}
            >
              {activeSummary.detached && <option value="">(detached @ {activeSummary.headShortHash})</option>}
              {activeSummary.branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <span className="mono-meta" style={{ marginLeft: 'auto' }}>
              {activeSummary.headShortHash}
            </span>
          </div>

          {activeSummary.dirtyFiles.length > 0 &&
            (gitSubMode === 'vault' ? (
              <form className="mgit-dirty-bar" onSubmit={(e) => void handleVaultSnapshot(e)}>
                <span className="status-dot dirty" />
                <input
                  type="text"
                  placeholder={`${activeSummary.dirtyFiles.length} 处笔记改动，输入备注回车提交...`}
                  value={snapshotMsg}
                  onChange={(e) => setSnapshotMsg(e.target.value)}
                />
                <button className="icon-btn" type="submit" title="提交全部笔记改动">
                  <Save size={12} />
                </button>
              </form>
            ) : (
              <div className="mgit-commit-panel">
                <button type="button" className="mgit-commit-toggle" onClick={() => setCommitPanelOpen((v) => !v)}>
                  <span className="status-dot dirty" />
                  <span>{activeSummary.dirtyFiles.length} 处代码改动</span>
                  {activeSummary.dirtyFiles.some((f) => f.flag) && (
                    <span className="commit-flag-hint">
                      <AlertTriangle size={11} /> 含敏感/大文件
                    </span>
                  )}
                  <span className="mgit-commit-toggle-action">{commitPanelOpen ? '收起' : '选择文件提交'}</span>
                </button>
                {commitPanelOpen && (
                  <form className="mgit-commit-form" onSubmit={(e) => void handleCodeCommit(e)}>
                    <div className="mgit-commit-files">
                      {activeSummary.dirtyFiles.map((f) => (
                        <label key={f.path} className={`mgit-commit-file ${f.flag ? `flag-${f.flag}` : ''}`} title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}>
                          <input
                            type="checkbox"
                            checked={commitSelection.has(f.path)}
                            onChange={(e) => {
                              const next = new Set(commitSelection)
                              if (e.target.checked) next.add(f.path)
                              else next.delete(f.path)
                              setCommitSelection(next)
                            }}
                          />
                          <span className={`file-status-tag st-${f.code[0] === '?' ? 'A' : f.code[0]}`}>{f.code === '??' ? 'U' : f.code[0]}</span>
                          <span className="truncate">{f.path}</span>
                          {f.flag && <span className={`commit-flag flag-${f.flag}`}>{FLAG_LABEL[f.flag]}</span>}
                          {f.sizeBytes !== undefined && f.sizeBytes > 1024 * 1024 && <span className="mono-meta">{formatBytes(f.sizeBytes)}</span>}
                        </label>
                      ))}
                    </div>
                    <div className="mgit-commit-actions">
                      <input type="text" placeholder="提交说明（回车提交）" value={snapshotMsg} onChange={(e) => setSnapshotMsg(e.target.value)} />
                      <button className="btn btn-primary btn-xs" type="submit" disabled={commitSelection.size === 0}>
                        提交 {commitSelection.size} 个
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ))}

          <div className="git-sb-graph-full" ref={graphScrollRef}>
            {rows.length === 0 ? (
              <div className="empty-state compact">暂无提交</div>
            ) : (
              <div style={{ position: 'relative' }}>
                <svg width={svgWidth} height={rows.length * ROW_H} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
                  {rows.map((row) => {
                    const cy = row.rowIndex * ROW_H + ROW_H / 2
                    const nextCy = (row.rowIndex + 1) * ROW_H + ROW_H / 2
                    const cx = GRAPH_PAD + row.lane * LANE_W
                    return (
                      <g key={row.commit.hash}>
                        {row.segments.map((seg, idx) => {
                          const x1 = GRAPH_PAD + seg.fromLane * LANE_W
                          const x2 = GRAPH_PAD + seg.toLane * LANE_W
                          if (x1 === x2) {
                            return <line key={idx} x1={x1} y1={cy} x2={x2} y2={nextCy} stroke={seg.color} strokeWidth={1.8} strokeOpacity={0.8} />
                          }
                          const midY = (cy + nextCy) / 2
                          return (
                            <path
                              key={idx}
                              d={`M ${x1} ${cy} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${nextCy}`}
                              fill="none"
                              stroke={seg.color}
                              strokeWidth={1.8}
                              strokeOpacity={0.8}
                            />
                          )
                        })}
                        <circle
                          cx={cx}
                          cy={cy}
                          r={row.commit.hash === activeSummary.headHash ? 4.4 : 3.2}
                          fill={row.color}
                          stroke="hsl(var(--background))"
                          strokeWidth={1.5}
                        />
                      </g>
                    )
                  })}
                </svg>

                {rows.map((row) => {
                  const c = row.commit
                  const isSelected = Boolean(selectedHash && commitMatches(selectedHash, c.hash))
                  const linkedNodes = (nodesByCommitPrefix.get(c.hash.slice(0, 7).toLowerCase()) ?? []).filter((n) =>
                    commitMatches(n.gitCommit, c.hash)
                  )
                  return (
                    <React.Fragment key={c.hash}>
                      <div
                        className={`mgit-row ${isSelected ? 'selected' : ''}`}
                        style={{ height: ROW_H, paddingLeft: svgWidth + 4 }}
                        onClick={() => setSelectedHash(c.hash)}
                        onDoubleClick={() => setDiffModalHash(c.hash)}
                        title={`${c.subject}\n${c.author} · ${c.relativeDate}\n双击打开 Diff 编辑器`}
                      >
                        <div className="mgit-row-main">
                          {c.refs[0] && <span className={`git-ref-pill ${c.refs[0].includes('HEAD') ? 'head' : ''}`}>{c.refs[0].replace('HEAD -> ', '')}</span>}
                          {linkedNodes.map((ln) => (
                            <button
                              key={ln.id}
                              className="git-node-anchor"
                              onClick={(e) => {
                                e.stopPropagation()
                                onFocusCanvasNode(ln.id)
                              }}
                              title={`画布节点：${ln.title}`}
                            >
                              <Link2 size={9} />
                              {ln.title.slice(0, 8)}
                            </button>
                          ))}
                          <span className="mgit-subject truncate">{c.subject}</span>
                        </div>
                        <div className="mgit-row-right">
                          <span className="mono-meta mgit-hash">{c.shortHash}</span>
                          <div className="mgit-hover-btns">
                            {gitSubMode === 'code' && selectedNode && (
                              <button
                                className="icon-btn"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void onBindCommitToNode(c.hash, activeSummary.branch)
                                }}
                                title={`锚定到「${selectedNode.title}」`}
                              >
                                <Check size={12} />
                              </button>
                            )}
                            {gitSubMode === 'code' && (
                              <button
                                className="icon-btn"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setBranchFrom(branchFrom === c.hash ? null : c.hash)
                                  setBranchName('')
                                }}
                                title="从此提交新建分支并切换"
                              >
                                <GitBranchPlus size={12} />
                              </button>
                            )}
                            <button
                              className="icon-btn"
                              onClick={(e) => {
                                e.stopPropagation()
                                setDiffModalHash(c.hash)
                              }}
                              title="打开 Diff 编辑器"
                            >
                              <Code2 size={12} />
                            </button>
                          </div>
                        </div>
                      </div>
                      {branchFrom === c.hash && (
                        <form className="mgit-branch-form" style={{ paddingLeft: svgWidth + 4 }} onSubmit={(e) => void submitBranch(e)}>
                          <GitBranchPlus size={12} className="muted-icon" />
                          <input
                            autoFocus
                            placeholder={`从 ${c.shortHash} 新建分支，例如 exp/flow-matching`}
                            value={branchName}
                            onChange={(e) => setBranchName(e.target.value)}
                            onKeyDown={(e) => e.key === 'Escape' && setBranchFrom(null)}
                          />
                          <button className="btn btn-primary btn-xs" type="submit" disabled={!branchName.trim()}>
                            创建
                          </button>
                        </form>
                      )}
                    </React.Fragment>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {codeModalRelPath && repoUsable && (
        <Suspense fallback={<ModalFallback />}>
          <MonacoCodeModal
            projectId={project.id}
            rootPath={dirRoot}
            relPath={codeModalRelPath}
            onClose={() => setCodeModalRelPath(null)}
            onSaved={() => {
              if (activeMdRelPath === codeModalRelPath) void openMarkdown(codeModalRelPath)
              void onRefreshGit()
            }}
            onToast={onToast}
          />
        </Suspense>
      )}

      {diffModalHash && activeRepoRoot && (
        <Suspense fallback={<ModalFallback />}>
          <MonacoDiffModal
            repo={activeRepo}
            repoRoot={activeRepoRoot}
            commitHash={diffModalHash}
            onClose={() => setDiffModalHash(null)}
            onSavedWorkingFile={() => void onRefreshGit()}
            onToast={onToast}
          />
        </Suspense>
      )}
    </aside>
  )
}
