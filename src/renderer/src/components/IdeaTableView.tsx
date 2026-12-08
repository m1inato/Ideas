import React, { useMemo, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Download,
  ExternalLink,
  FolderGit2,
  GitFork,
  Network,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type {
  PaperIdeaFields,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus
} from '../../../shared/types'
import { PaperDetailDrawer } from './PaperDetailDrawer'

interface IdeaTableViewProps {
  projects: ProjectRecord[]
  papers: PaperRecord[]
  activeProjectId: string | null
  onOpenProjectCanvas: (projectId: string) => void
  onCreateProject: (input: {
    title: string
    kind?: ProjectKind
    coreIdea?: string
    status?: ProjectStatus
    papers?: string[]
    gitRepoPath?: string
  }) => Promise<ProjectRecord>
  onUpdateProject: (
    projectId: string,
    patch: {
      title?: string
      coreIdea?: string
      status?: ProjectStatus
      papers?: string[]
      gitRepoPath?: string
    }
  ) => Promise<void>
  onDeleteProject: (project: ProjectRecord) => Promise<void>
  onSavePaperIdea: (
    paper: PaperRecord,
    patch: { tags: string[]; idea: PaperIdeaFields; notesBody: string }
  ) => Promise<void>
  onAddArxivPaper: (arxivInput: string) => Promise<PaperRecord | null>
  onToast: (msg: string) => void
}

type LightColor = 'blue' | 'green' | 'red'

function projectStatusToLight(status: ProjectStatus): LightColor {
  if (status === 'done' || status === 'writing') return 'green'
  if (status === 'paused') return 'red'
  return 'blue'
}

const LIGHT_TO_PROJECT_STATUS: Record<LightColor, ProjectStatus> = {
  blue: 'exploring',
  green: 'done',
  red: 'paused'
}

function nextProjectLight(status: ProjectStatus): ProjectStatus {
  const cur = projectStatusToLight(status)
  if (cur === 'blue') return LIGHT_TO_PROJECT_STATUS.green
  if (cur === 'green') return LIGHT_TO_PROJECT_STATUS.red
  return LIGHT_TO_PROJECT_STATUS.blue
}

const LIGHT_LABELS: Record<LightColor, string> = {
  blue: '蓝灯（点击切换）',
  green: '绿灯（点击切换）',
  red: '红灯（点击切换）'
}

export const IdeaTableView: React.FC<IdeaTableViewProps> = ({
  projects,
  papers,
  activeProjectId,
  onOpenProjectCanvas,
  onCreateProject,
  onUpdateProject,
  onDeleteProject,
  onSavePaperIdea,
  onAddArxivPaper,
  onToast
}) => {
  const [tab, setTab] = useState<'research' | 'mindmap' | 'papers'>('research')
  const [query, setQuery] = useState('')

  // Inline creation
  const [adding, setAdding] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newIdea, setNewIdea] = useState('')

  // Inline cell edit for Projects / Mindmaps
  const [editProj, setEditProj] = useState<{
    id: string
    field: 'title' | 'coreIdea'
    value: string
  } | null>(null)

  // Inline cell edit for Papers
  const [editPaper, setEditPaper] = useState<{
    id: string
    field: 'keyMechanism' | 'limitations'
    value: string
  } | null>(null)

  // arXiv import & Paper slide-over
  const [showArxiv, setShowArxiv] = useState(false)
  const [arxivInput, setArxivInput] = useState('')
  const [importing, setImporting] = useState(false)
  const [openPaperId, setOpenPaperId] = useState<string | null>(null)

  const researchProjects = useMemo(
    () => projects.filter((p) => p.kind !== 'mindmap'),
    [projects]
  )
  const mindmapProjects = useMemo(
    () => projects.filter((p) => p.kind === 'mindmap'),
    [projects]
  )

  const currentList = useMemo(() => {
    const base = tab === 'mindmap' ? mindmapProjects : researchProjects
    const q = query.trim().toLowerCase()
    if (!q) return base
    return base.filter((p) =>
      `${p.title} ${p.coreIdea} ${p.description}`.toLowerCase().includes(q)
    )
  }, [tab, researchProjects, mindmapProjects, query])

  const filteredPapers = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return papers
    return papers.filter((p) =>
      `${p.title} ${p.titleZh || ''} ${p.venue || ''} ${p.idea.keyMechanism} ${p.idea.limitations}`
        .toLowerCase()
        .includes(q)
    )
  }, [papers, query])

  const openPaper = useMemo(
    () => papers.find((p) => p.id === openPaperId) || null,
    [papers, openPaperId]
  )

  const commitProjEdit = async () => {
    if (!editProj) return
    const target = editProj
    setEditProj(null)
    const proj = projects.find((p) => p.id === target.id)
    if (!proj) return
    const val = target.value.trim()
    if (target.field === 'title' && !val) return
    if (proj[target.field] === val) return
    await onUpdateProject(proj.id, { [target.field]: val })
  }

  const commitPaperEdit = async () => {
    if (!editPaper) return
    const target = editPaper
    setEditPaper(null)
    const paper = papers.find((p) => p.id === target.id)
    if (!paper) return
    const val = target.value.trim()
    if (paper.idea[target.field] === val) return
    await onSavePaperIdea(paper, {
      tags: paper.tags,
      idea: { ...paper.idea, [target.field]: val },
      notesBody: paper.notesBody
    })
  }

  const handleQuickAdd = async (e: React.FormEvent, openNow = false) => {
    e.preventDefault()
    if (!newTitle.trim()) return
    const kind: ProjectKind = tab === 'mindmap' ? 'mindmap' : 'research'
    const created = await onCreateProject({
      title: newTitle.trim(),
      kind,
      coreIdea: newIdea.trim(),
      status: kind === 'mindmap' ? 'exploring' : 'idea'
    })
    setNewTitle('')
    setNewIdea('')
    setAdding(false)
    if (openNow) onOpenProjectCanvas(created.id)
  }

  const handleImportArxiv = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!arxivInput.trim() || importing) return
    setImporting(true)
    try {
      const added = await onAddArxivPaper(arxivInput.trim())
      if (added) {
        setArxivInput('')
        setShowArxiv(false)
        onToast(`已导入：${added.title.slice(0, 28)}`)
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'arXiv 导入失败')
    } finally {
      setImporting(false)
    }
  }

  const handleTurnPaperIntoIdea = async (paper: PaperRecord) => {
    const created = await onCreateProject({
      title: paper.titleZh || paper.title.slice(0, 36),
      kind: 'research',
      coreIdea: paper.idea.limitations || paper.idea.keyMechanism || '',
      status: 'idea',
      papers: [paper.id]
    })
    onOpenProjectCanvas(created.id)
  }

  return (
    <div className="minimal-page">
      <div className="minimal-container">
        {/* Editorial Masthead — Ideas serif brand anchors the page calmly */}
        <div className="overview-masthead">
          <h1 className="editorial-masthead">Ideas</h1>
        </div>

        {/* Single Clean Navigation Bar */}
        <div className="overview-nav-bar">
          <div className="overview-tabs" role="tablist">
            <button
              className={`overview-tab ${tab === 'research' ? 'active' : ''}`}
              onClick={() => {
                setTab('research')
                setAdding(false)
                setShowArxiv(false)
              }}
            >
              <GitFork size={14} />
              <span>研究课题</span>
              <span className="overview-badge">{researchProjects.length}</span>
            </button>

            <button
              className={`overview-tab ${tab === 'mindmap' ? 'active' : ''}`}
              onClick={() => {
                setTab('mindmap')
                setAdding(false)
                setShowArxiv(false)
              }}
            >
              <Network size={14} />
              <span>学习导图</span>
              <span className="overview-badge">{mindmapProjects.length}</span>
            </button>

            <button
              className={`overview-tab ${tab === 'papers' ? 'active' : ''}`}
              onClick={() => {
                setTab('papers')
                setAdding(false)
                setShowArxiv(false)
              }}
            >
              <BookOpen size={14} />
              <span>已读论文</span>
              <span className="overview-badge">{papers.length}</span>
            </button>
          </div>

          <div className="minimal-actions">
            <div className="minimal-search">
              <Search size={14} />
              <input
                type="text"
                placeholder="搜索..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button className="icon-btn tiny" onClick={() => setQuery('')}>
                  <X size={12} />
                </button>
              )}
            </div>

            {tab === 'papers' ? (
              <button className="btn btn-secondary btn-sm" onClick={() => setShowArxiv((v) => !v)}>
                <Plus size={14} /> 导入 arXiv
              </button>
            ) : (
              <button className="btn btn-primary btn-sm" onClick={() => setAdding((v) => !v)}>
                <Plus size={14} /> {tab === 'mindmap' ? '新建导图' : '新建课题'}
              </button>
            )}
          </div>
        </div>

        {/* Inline Add Strip */}
        {tab !== 'papers' && adding && (
          <form className="minimal-add-row" onSubmit={(e) => handleQuickAdd(e, false)}>
            <input
              type="text"
              autoFocus
              placeholder={
                tab === 'mindmap'
                  ? '学习导图主题（如：RLHF / GRPO 推导脉络、VLA 架构综述）...'
                  : '课题或 Idea 名称...'
              }
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              style={{ flex: 1 }}
            />
            <input
              type="text"
              placeholder={tab === 'mindmap' ? '学习范围或核心问题（可选）' : '一句话核心思路（可选）'}
              value={newIdea}
              onChange={(e) => setNewIdea(e.target.value)}
              style={{ flex: 1.4 }}
            />
            <button className="btn btn-secondary btn-xs" type="submit" disabled={!newTitle.trim()}>
              添加
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={!newTitle.trim()}
              onClick={(e) => handleQuickAdd(e, true)}
            >
              创建并打开
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAdding(false)}>
              取消
            </button>
          </form>
        )}

        {tab === 'papers' && showArxiv && (
          <form className="minimal-add-row" onSubmit={handleImportArxiv}>
            <Download size={13} className="muted-icon" />
            <input
              type="text"
              autoFocus
              placeholder="输入 arXiv 编号或链接，例如 2405.12345"
              value={arxivInput}
              onChange={(e) => setArxivInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              className="btn btn-primary btn-xs"
              type="submit"
              disabled={importing || !arxivInput.trim()}
            >
              {importing ? '拉取中...' : '导入'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setShowArxiv(false)}
            >
              取消
            </button>
          </form>
        )}

        {/* Smooth Tab Content Area */}
        <div key={tab} className="overview-tab-panel">
          {tab !== 'papers' ? (
            currentList.length === 0 ? (
              <div className="minimal-empty-card">
                {tab === 'mindmap' ? <Network size={22} /> : <GitFork size={22} />}
                <div className="minimal-empty-title">
                  {tab === 'mindmap' ? '还没有学习导图' : '还没有研究课题'}
                </div>
                <div className="muted-text">
                  {tab === 'mindmap'
                    ? '用来梳理课程知识、论文脉络或算法推导——进入画布后按 Tab 向外发散分支，Enter 新增同级节点'
                    : '记录你的研究 Idea，点击任意一行进入对应画布继续推演'}
                </div>
                <button
                  className="btn btn-primary btn-xs"
                  style={{ marginTop: 6 }}
                  onClick={() => setAdding(true)}
                >
                  <Plus size={12} /> {tab === 'mindmap' ? '新建第一张学习导图' : '新建第一个研究课题'}
                </button>
              </div>
            ) : (
              <div className="minimal-table-wrap">
                <table className="minimal-table">
                  <thead>
                    <tr>
                      <th style={{ width: '32%' }}>{tab === 'mindmap' ? '学习导图' : '课题 / Idea'}</th>
                      <th style={{ width: '53%' }}>{tab === 'mindmap' ? '知识范围 / 核心脉络' : '核心思路'}</th>
                      <th style={{ width: '15%', textAlign: 'right' }}>节点</th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentList.map((proj) => {
                      const isEditingTitle = editProj?.id === proj.id && editProj.field === 'title'
                      const isEditingIdea = editProj?.id === proj.id && editProj.field === 'coreIdea'
                      const activeLight = projectStatusToLight(proj.status)

                      return (
                        <tr
                          key={proj.id}
                          className={`m-row ${activeProjectId === proj.id ? 'is-current' : ''}`}
                          onClick={() => onOpenProjectCanvas(proj.id)}
                        >
                          <td>
                            {isEditingTitle ? (
                              <input
                                className="inline-cell-editor"
                                autoFocus
                                value={editProj.value}
                                onChange={(e) =>
                                  setEditProj((prev) =>
                                    prev ? { ...prev, value: e.target.value } : prev
                                  )
                                }
                                onBlur={commitProjEdit}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') commitProjEdit()
                                  if (e.key === 'Escape') setEditProj(null)
                                }}
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : (
                              <div className="m-title-cell">
                                <button
                                  className={`signal-dot light-${activeLight} active row-single-dot`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onUpdateProject(proj.id, {
                                      status: nextProjectLight(proj.status)
                                    })
                                  }}
                                  title={LIGHT_LABELS[activeLight]}
                                />
                                <div className="min-w-0">
                                  <div
                                    className="m-row-title"
                                    onDoubleClick={(e) => {
                                      e.stopPropagation()
                                      setEditProj({ id: proj.id, field: 'title', value: proj.title })
                                    }}
                                    title="单击进入画布，双击改名"
                                  >
                                    {proj.title}
                                  </div>
                                  {proj.gitRepoPath && (
                                    <div className="m-row-sub">
                                      <FolderGit2 size={11} />
                                      <span>{proj.gitRepoPath.split('/').pop()}</span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                          </td>

                          <td
                            className="m-editable"
                            onClick={(e) => {
                              e.stopPropagation()
                              if (!isEditingIdea) {
                                setEditProj({
                                  id: proj.id,
                                  field: 'coreIdea',
                                  value: proj.coreIdea || ''
                                })
                              }
                            }}
                          >
                            {isEditingIdea ? (
                              <textarea
                                className="inline-cell-editor"
                                autoFocus
                                rows={2}
                                value={editProj.value}
                                onChange={(e) =>
                                  setEditProj((prev) =>
                                    prev ? { ...prev, value: e.target.value } : prev
                                  )
                                }
                                onBlur={commitProjEdit}
                                onKeyDown={(e) => {
                                  if (e.metaKey && e.key === 'Enter') commitProjEdit()
                                  if (e.key === 'Escape') setEditProj(null)
                                }}
                              />
                            ) : proj.coreIdea ? (
                              <div className="m-idea-text">{proj.coreIdea}</div>
                            ) : (
                              <span className="m-placeholder">
                                {tab === 'mindmap' ? '点击记录学习重点...' : '点击补充核心思路...'}
                              </span>
                            )}
                          </td>

                          <td style={{ textAlign: 'right' }}>
                            <div className="m-right-cell">
                              <span className="m-meta-count">{proj.nodes.length} 节点</span>
                              <div
                                className="m-hover-actions"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  className="icon-btn"
                                  onClick={() => onOpenProjectCanvas(proj.id)}
                                  title="打开画布"
                                >
                                  <ArrowRight size={13} />
                                </button>
                                <button
                                  className="icon-btn danger-text"
                                  onClick={() => onDeleteProject(proj)}
                                  title="删除"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            /* TAB 3: Shiori & Vault Papers Table */
            <div className="minimal-table-wrap">
              <table className="minimal-table">
                <thead>
                  <tr>
                    <th style={{ width: '34%' }}>论文</th>
                    <th style={{ width: '32%' }}>Core Idea</th>
                    <th style={{ width: '24%' }}>Limitations / Gap</th>
                    <th style={{ width: '10%', textAlign: 'right' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPapers.map((p) => {
                    const isEditIdea = editPaper?.id === p.id && editPaper.field === 'keyMechanism'
                    const isEditGap = editPaper?.id === p.id && editPaper.field === 'limitations'

                    return (
                      <tr key={p.id} className="m-row" onClick={() => setOpenPaperId(p.id)}>
                        <td>
                          <div className="m-paper-title">{p.titleZh || p.title}</div>
                          <div className="m-row-sub">
                            {[p.venue, p.year, p.source === 'shiori' ? 'Shiori' : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </td>

                        <td
                          className="m-editable"
                          onClick={(e) => {
                            e.stopPropagation()
                            setEditPaper({
                              id: p.id,
                              field: 'keyMechanism',
                              value: p.idea.keyMechanism || ''
                            })
                          }}
                        >
                          {isEditIdea ? (
                            <textarea
                              className="inline-cell-editor"
                              autoFocus
                              rows={2}
                              value={editPaper.value}
                              onChange={(e) =>
                                setEditPaper((prev) =>
                                  prev ? { ...prev, value: e.target.value } : prev
                                )
                              }
                              onBlur={commitPaperEdit}
                              onKeyDown={(e) => {
                                if (e.metaKey && e.key === 'Enter') commitPaperEdit()
                                if (e.key === 'Escape') setEditPaper(null)
                              }}
                            />
                          ) : p.idea.keyMechanism ? (
                            <div className="m-idea-text">{p.idea.keyMechanism}</div>
                          ) : (
                            <span className="m-placeholder">记录核心 Idea...</span>
                          )}
                        </td>

                        <td
                          className="m-editable"
                          onClick={(e) => {
                            e.stopPropagation()
                            setEditPaper({
                              id: p.id,
                              field: 'limitations',
                              value: p.idea.limitations || ''
                            })
                          }}
                        >
                          {isEditGap ? (
                            <textarea
                              className="inline-cell-editor"
                              autoFocus
                              rows={2}
                              value={editPaper.value}
                              onChange={(e) =>
                                setEditPaper((prev) =>
                                  prev ? { ...prev, value: e.target.value } : prev
                                )
                              }
                              onBlur={commitPaperEdit}
                              onKeyDown={(e) => {
                                if (e.metaKey && e.key === 'Enter') commitPaperEdit()
                                if (e.key === 'Escape') setEditPaper(null)
                              }}
                            />
                          ) : p.idea.limitations ? (
                            <div className="m-idea-text muted">{p.idea.limitations}</div>
                          ) : (
                            <span className="m-placeholder">记录局限性...</span>
                          )}
                        </td>

                        <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                          <div className="m-hover-actions always-subtle">
                            <button
                              className="icon-btn"
                              onClick={() => handleTurnPaperIntoIdea(p)}
                              title="以此论文立项并打开画布"
                            >
                              <ArrowRight size={13} />
                            </button>
                            {p.pdfPath && (
                              <button
                                className="icon-btn"
                                onClick={() => window.ideas.openPath(p.pdfPath!)}
                                title="打开 PDF"
                              >
                                <ExternalLink size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Editable Paper Detail & Shiori Guide Drawer */}
      {openPaper && (
        <PaperDetailDrawer
          paper={openPaper}
          onSavePaperIdea={onSavePaperIdea}
          onTurnIntoProject={handleTurnPaperIntoIdea}
          onClose={() => setOpenPaperId(null)}
          onToast={onToast}
        />
      )}
    </div>
  )
}
