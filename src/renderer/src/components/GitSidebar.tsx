import React, { useEffect, useMemo, useState } from 'react'
import {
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
  Link2,
  Maximize2,
  RefreshCw,
  Save,
  Search
} from 'lucide-react'
import type { FileTreeNode, GitRepoSummary, ProjectRecord, ResearchNode } from '../../../shared/types'
import { computeGitGraphRows } from '../lib/gitGraph'
import { renderMarkdown, resolvePosixPath } from '../lib/markdown'
import { MonacoCodeModal } from './MonacoCodeModal'
import { MonacoDiffModal } from './MonacoDiffModal'

interface GitSidebarProps {
  project: ProjectRecord
  vaultPath: string
  codeGit: GitRepoSummary | null
  vaultGit: GitRepoSummary | null
  selectedNode: ResearchNode | null
  focusCommitHash?: string | null
  width: number
  onResizeWidth: (w: number) => void
  onBindCodeRepo: () => Promise<void>
  onRefreshGit: () => Promise<void>
  onBindCommitToNode: (commitHash: string, branchName: string) => Promise<void>
  onCheckoutRef: (repoPath: string, ref: string) => Promise<void>
  onCommitSnapshot: (repoPath: string, message: string) => Promise<void>
  onInitGitRepo: (repoPath: string) => Promise<void>
  onFocusCanvasNode: (nodeId: string) => void
  onOverlayChange?: (open: boolean) => void
  onToast: (msg: string) => void
}

const ROW_H = 35
const LANE_W = 14
const GRAPH_PAD = 14

function filterTree(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  if (!query) return nodes
  const q = query.toLowerCase()
  const out: FileTreeNode[] = []
  for (const n of nodes) {
    if (n.isDir) {
      const children = filterTree(n.children || [], query)
      if (children.length > 0 || n.name.toLowerCase().includes(q)) {
        out.push({ ...n, children })
      }
    } else if (n.name.toLowerCase().includes(q) || n.relPath.toLowerCase().includes(q)) {
      out.push(n)
    }
  }
  return out
}

export const GitSidebar: React.FC<GitSidebarProps> = ({
  project,
  vaultPath,
  codeGit,
  vaultGit,
  selectedNode,
  focusCommitHash,
  width,
  onResizeWidth,
  onBindCodeRepo,
  onRefreshGit,
  onBindCommitToNode,
  onCheckoutRef,
  onCommitSnapshot,
  onInitGitRepo,
  onFocusCanvasNode,
  onOverlayChange,
  onToast
}) => {
  // Primary tabs: 'files' (Directory & Markdown/Code viewer) | 'git' (Code Git + Vault Git combined!)
  const [panelTab, setPanelTab] = useState<'files' | 'git'>('files')
  const [gitSubMode, setGitSubMode] = useState<'code' | 'vault'>(
    project.gitRepoPath ? 'code' : 'vault'
  )

  // File tree & inline Markdown viewer state
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [showFileSearch, setShowFileSearch] = useState(false)
  const [fileQuery, setFileQuery] = useState('')
  const [activeMdRelPath, setActiveMdRelPath] = useState<string | null>(null)
  const [activeMdContent, setActiveMdContent] = useState<string>('')
  const [codeModalRelPath, setCodeModalRelPath] = useState<string | null>(null)
  const [codeModalInitialPreview, setCodeModalInitialPreview] = useState(false)

  // Git state
  const [selectedHash, setSelectedHash] = useState<string | null>(null)
  const [diffModalHash, setDiffModalHash] = useState<string | null>(null)
  const [snapshotMsg, setSnapshotMsg] = useState('')

  const dirRoot = project.gitRepoPath || ''

  const loadTree = async (root: string) => {
    if (!root) {
      setTree([])
      return
    }
    try {
      const list = await window.ideas.listDirTree(root, 4)
      setTree(list)
    } catch {
      setTree([])
    }
  }

  useEffect(() => {
    onOverlayChange?.(Boolean(codeModalRelPath || diffModalHash))
    return () => onOverlayChange?.(false)
  }, [codeModalRelPath, diffModalHash, onOverlayChange])

  const activeMdBaseDir = useMemo(() => {
    if (!dirRoot || !activeMdRelPath) return dirRoot
    const idx = activeMdRelPath.lastIndexOf('/')
    return idx === -1 ? dirRoot : `${dirRoot}/${activeMdRelPath.slice(0, idx)}`
  }, [dirRoot, activeMdRelPath])

  const handleSidebarMarkdownClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement | null)?.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href') || ''
    if (!href) return
    e.preventDefault()

    if (/^https?:\/\//i.test(href)) {
      window.ideas.openExternal(href)
      return
    }
    if (href.startsWith('#')) return

    // Resolve relative .md or code links inside the repo directory
    if (dirRoot && activeMdBaseDir) {
      const absTarget = resolvePosixPath(activeMdBaseDir, decodeURIComponent(href))
      const normalizedRoot = dirRoot.replace(/\/+$/, '')
      if (absTarget.startsWith(normalizedRoot + '/')) {
        const nextRel = absTarget.slice(normalizedRoot.length + 1)
        if (/\.(md|mdx|txt)$/i.test(nextRel)) {
          try {
            const res = await window.ideas.readLocalFile(dirRoot, nextRel)
            if (!res.isBinary && !res.tooLarge) {
              setActiveMdRelPath(nextRel)
              setActiveMdContent(res.content)
              return
            }
          } catch {
            onToast(`未找到文档：${nextRel}`)
            return
          }
        } else {
          setCodeModalInitialPreview(false)
          setCodeModalRelPath(nextRel)
        }
      }
    }
  }

  useEffect(() => {
    setActiveMdRelPath(null)
    setActiveMdContent('')
    loadTree(dirRoot)
  }, [dirRoot, project.id])

  // If user clicks a Git Commit badge on Canvas, switch right sidebar to Git -> Code
  useEffect(() => {
    if (focusCommitHash) {
      setPanelTab('git')
      setGitSubMode('code')
      setSelectedHash(focusCommitHash)
    }
  }, [focusCommitHash])

  useEffect(() => {
    if (gitSubMode === 'code' && selectedNode?.gitCommit) {
      setSelectedHash(selectedNode.gitCommit)
    }
  }, [selectedNode?.id, selectedNode?.gitCommit, gitSubMode])

  const openTreeFile = async (node: FileTreeNode) => {
    if (node.isDir) {
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        if (next.has(node.relPath)) next.delete(node.relPath)
        else next.add(node.relPath)
        return next
      })
      return
    }

    if (node.ext === '.md' || node.ext === '.mdx' || node.ext === '.txt') {
      try {
        const res = await window.ideas.readLocalFile(dirRoot, node.relPath)
        if (res.isBinary || res.tooLarge) {
          onToast('文件过大或为二进制，改用大窗口打开')
          setCodeModalInitialPreview(false)
          setCodeModalRelPath(node.relPath)
          return
        }
        setActiveMdRelPath(node.relPath)
        setActiveMdContent(res.content)
      } catch {
        onToast('读取文档失败')
      }
    } else {
      // Code files directly open in a large VS Code (Monaco) modal window!
      setCodeModalInitialPreview(false)
      setCodeModalRelPath(node.relPath)
    }
  }

  const visibleTree = useMemo(() => filterTree(tree, fileQuery.trim()), [tree, fileQuery])

  const renderTreeNodes = (nodes: FileTreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((n) => {
      const isExpanded = Boolean(fileQuery.trim()) || expandedDirs.has(n.relPath)
      const isMd = n.ext === '.md' || n.ext === '.mdx'
      return (
        <React.Fragment key={n.relPath}>
          <button
            className={`ft-row ${activeMdRelPath === n.relPath ? 'active' : ''}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            onClick={() => openTreeFile(n)}
            title={n.isDir ? n.relPath : isMd ? '在边栏阅读 Markdown' : '放大到代码编辑器打开'}
          >
            {n.isDir ? (
              <>
                {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <Folder size={13} className="ft-icon dir" />
              </>
            ) : isMd ? (
              <>
                <span style={{ width: 12 }} />
                <FileText size={13} className="ft-icon md" />
              </>
            ) : (
              <>
                <span style={{ width: 12 }} />
                <FileCode2 size={13} className="ft-icon code" />
              </>
            )}
            <span className="truncate ft-name">{n.name}</span>
            {!n.isDir && !isMd && <Maximize2 size={10} className="ft-pop-hint" />}
          </button>
          {n.isDir && isExpanded && n.children && n.children.length > 0 && (
            <>{renderTreeNodes(n.children, depth + 1)}</>
          )}
        </React.Fragment>
      )
    })
  }

  // Git computed values
  const activeSummary = gitSubMode === 'code' ? codeGit : vaultGit
  const activeRepoPath = gitSubMode === 'code' ? project.gitRepoPath || '' : vaultPath

  const nodesByCommit = useMemo(() => {
    const map = new Map<string, ResearchNode[]>()
    if (gitSubMode !== 'code') return map
    for (const n of project.nodes) {
      if (!n.gitCommit) continue
      const key = n.gitCommit.slice(0, 7)
      const list = map.get(key) || []
      list.push(n)
      map.set(key, list)
    }
    return map
  }, [project.nodes, gitSubMode])

  const { rows, maxLanes } = useMemo(
    () => computeGitGraphRows(activeSummary?.commits || []),
    [activeSummary?.commits]
  )

  const svgWidth = Math.max(36, GRAPH_PAD * 2 + maxLanes * LANE_W)

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    const onMove = (ev: MouseEvent) => {
      onResizeWidth(Math.min(620, Math.max(270, startW + (startX - ev.clientX))))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeRepoPath) return
    await onCommitSnapshot(
      activeRepoPath,
      snapshotMsg.trim() || `Snapshot ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`
    )
    setSnapshotMsg('')
  }

  return (
    <aside className="git-sidebar minimal-git-sb" style={{ width }}>
      <div className="sidebar-resizer" onMouseDown={startResize} />

      {/* Single Quiet Header Bar (no stacked sub-bars!) */}
      <div className="mgit-header">
        <div className="mgit-mode-tabs">
          <button
            className={`mgit-tab ${panelTab === 'files' ? 'active' : ''}`}
            onClick={() => setPanelTab('files')}
          >
            文档
          </button>
          <button
            className={`mgit-tab ${panelTab === 'git' ? 'active' : ''}`}
            onClick={() => setPanelTab('git')}
          >
            Git
          </button>
        </div>

        <div className="mgit-header-right">
          {panelTab === 'files' ? (
            <>
              {dirRoot && !activeMdRelPath && (
                <button
                  className={`icon-btn ${showFileSearch ? 'is-on' : ''}`}
                  onClick={() => {
                    setShowFileSearch((v) => {
                      if (v) setFileQuery('')
                      return !v
                    })
                  }}
                  title="搜索文件"
                >
                  <Search size={13} />
                </button>
              )}
              <button
                className="icon-btn"
                onClick={onBindCodeRepo}
                title={dirRoot ? `当前目录：${dirRoot}（点击更换）` : '选择代码/文档目录'}
              >
                <FolderOpen size={13} />
              </button>
              <button className="icon-btn" onClick={() => loadTree(dirRoot)} title="刷新目录">
                <RefreshCw size={12} />
              </button>
            </>
          ) : (
            <>
              <div className="git-sub-pills">
                <button
                  className={gitSubMode === 'code' ? 'active' : ''}
                  onClick={() => setGitSubMode('code')}
                >
                  代码
                </button>
                <button
                  className={gitSubMode === 'vault' ? 'active' : ''}
                  onClick={() => setGitSubMode('vault')}
                >
                  笔记
                </button>
              </div>
              <button className="icon-btn" onClick={onRefreshGit} title="刷新 Git">
                <RefreshCw size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* TAB 1: Directory Structure + Inline Markdown Reader + Big Code Modal */}
      {panelTab === 'files' ? (
        !dirRoot ? (
          <div className="git-sb-empty">
            <FolderGit2 size={24} />
            <div className="muted-text">绑定一个代码或文档目录</div>
            <div className="muted-text" style={{ fontSize: 11.5 }}>
              边栏直接浏览目录树和 Markdown 文档，点代码文件自动放大到 VS Code 编辑器
            </div>
            <button className="btn btn-secondary btn-xs" onClick={onBindCodeRepo}>
              选择目录
            </button>
          </div>
        ) : activeMdRelPath ? (
          /* Inline Markdown Document Reader inside Right Sidebar */
          <div className="sb-md-reader">
            <div className="sb-md-bar">
              <button
                className="back-link-btn"
                style={{ padding: '2px 5px', fontSize: 12 }}
                onClick={() => setActiveMdRelPath(null)}
              >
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
              <button
                className="icon-btn"
                onClick={() => {
                  setCodeModalInitialPreview(false)
                  setCodeModalRelPath(activeMdRelPath)
                }}
                title="放大窗口阅读 / 编辑"
              >
                <Maximize2 size={12} />
              </button>
            </div>
            <div className="sb-md-scroll">
              <div
                className="markdown-preview"
                onClick={handleSidebarMarkdownClick}
                dangerouslySetInnerHTML={{
                  __html: renderMarkdown(activeMdContent || '*空文档*', activeMdBaseDir)
                }}
              />
            </div>
          </div>
        ) : (
          /* Clean Directory Tree View — full height for files! */
          <div className="ft-container">
            {showFileSearch && (
              <div className="ft-search-wrap">
                <Search size={13} className="muted-icon" />
                <input
                  type="text"
                  autoFocus
                  placeholder="过滤文件..."
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                />
              </div>
            )}
            <div className="ft-scroll">
              {visibleTree.length === 0 ? (
                <div className="empty-state compact">未找到匹配文件</div>
              ) : (
                renderTreeNodes(visibleTree)
              )}
            </div>
          </div>
        )
      ) : (
        /* TAB 2: Combined Git Sub-tab (Code Git + Vault Git) */
        !activeSummary || !activeSummary.isRepo ? (
          <div className="git-sb-empty">
            <GitBranch size={22} />
            <div className="muted-text">
              {gitSubMode === 'code' ? '绑定代码仓后显示提交图' : '初始化 Vault Git 快照'}
            </div>
            {gitSubMode === 'code' ? (
              <button className="btn btn-secondary btn-xs" onClick={onBindCodeRepo}>
                选择仓库目录
              </button>
            ) : (
              <button className="btn btn-secondary btn-xs" onClick={() => onInitGitRepo(vaultPath)}>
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
                value={activeSummary.branch}
                onChange={(e) => onCheckoutRef(activeRepoPath, e.target.value)}
              >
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

            {activeSummary.dirtyFiles.length > 0 && (
              <form className="mgit-dirty-bar" onSubmit={handleSaveSnapshot}>
                <span className="status-dot dirty" />
                <input
                  type="text"
                  placeholder={`${activeSummary.dirtyFiles.length} 处改动，输入备注回车提交...`}
                  value={snapshotMsg}
                  onChange={(e) => setSnapshotMsg(e.target.value)}
                />
                <button className="icon-btn" type="submit" title="提交快照">
                  <Save size={12} />
                </button>
              </form>
            )}

            <div className="git-sb-graph-full">
              {rows.length === 0 ? (
                <div className="empty-state compact">暂无提交</div>
              ) : (
                <div style={{ position: 'relative' }}>
                  <svg
                    width={svgWidth}
                    height={rows.length * ROW_H}
                    style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}
                  >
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
                              return (
                                <line
                                  key={idx}
                                  x1={x1}
                                  y1={cy}
                                  x2={x2}
                                  y2={nextCy}
                                  stroke={seg.color}
                                  strokeWidth={1.8}
                                  strokeOpacity={0.8}
                                />
                              )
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
                    const isSelected = Boolean(
                      selectedHash && (c.hash === selectedHash || c.hash.startsWith(selectedHash))
                    )
                    const linkedNodes = nodesByCommit.get(c.shortHash) || []

                    return (
                      <div
                        key={c.hash}
                        className={`mgit-row ${isSelected ? 'selected' : ''}`}
                        style={{ height: ROW_H, paddingLeft: svgWidth + 4 }}
                        onClick={() => setSelectedHash(c.hash)}
                        onDoubleClick={() => setDiffModalHash(c.hash)}
                        title="双击打开 VS Code Diff 编辑器"
                      >
                        <div className="mgit-row-main">
                          {c.refs[0] && (
                            <span
                              className={`git-ref-pill ${c.refs[0].includes('HEAD') ? 'head' : ''}`}
                            >
                              {c.refs[0].replace('HEAD -> ', '')}
                            </span>
                          )}
                          {linkedNodes.map((ln) => (
                            <button
                              key={ln.id}
                              className="git-node-anchor"
                              onClick={(e) => {
                                e.stopPropagation()
                                onFocusCanvasNode(ln.id)
                              }}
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
                                  onBindCommitToNode(c.hash, activeSummary.branch)
                                }}
                                title={`锚定到「${selectedNode.title}」`}
                              >
                                <Check size={12} />
                              </button>
                            )}
                            <button
                              className="icon-btn"
                              onClick={(e) => {
                                e.stopPropagation()
                                setDiffModalHash(c.hash)
                              }}
                              title="打开 VS Code Diff 编辑器"
                            >
                              <Code2 size={12} />
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )
      )}

      {/* Large VS Code (Monaco) Code / Document Modal */}
      {codeModalRelPath && dirRoot && (
        <MonacoCodeModal
          rootPath={dirRoot}
          relPath={codeModalRelPath}
          initialPreview={codeModalInitialPreview}
          onClose={() => setCodeModalRelPath(null)}
          onSaved={() => {
            if (activeMdRelPath === codeModalRelPath) {
              window.ideas
                .readLocalFile(dirRoot, codeModalRelPath)
                .then((r) => setActiveMdContent(r.content))
                .catch(() => {})
            }
            onRefreshGit()
          }}
          onToast={onToast}
        />
      )}

      {/* Large VS Code (Monaco) Diff Modal */}
      {diffModalHash && activeRepoPath && (
        <MonacoDiffModal
          repoPath={activeRepoPath}
          commitHash={diffModalHash}
          onClose={() => setDiffModalHash(null)}
          onSavedWorkingFile={onRefreshGit}
          onToast={onToast}
        />
      )}
    </aside>
  )
}
