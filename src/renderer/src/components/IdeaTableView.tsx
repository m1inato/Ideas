import React, { useMemo, useState } from 'react'
import { ArrowRight, BookOpen, CheckCircle2, Download, ExternalLink, FolderGit2, GitFork, Network, Pencil, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { proposalGroups } from '../../../shared/research'
import { PROJECT_STATUSES } from '../../../shared/status'
import type {
  MetricEntry,
  PaperPatch,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  PromptRecord,
  ResearchNode,
  SavePromptInput
} from '../../../shared/types'
import { errMsg } from '../lib/files'
import { MetricChips } from './MetricChips'
import { PromptBoard } from './PromptBoard'
import { ReviewQueueView } from './ReviewQueueView'
import { StatusMenu } from './StatusMenu'

interface IdeaTableViewProps {
  projects: ProjectRecord[]
  papers: PaperRecord[]
  prompts: PromptRecord[]
  activeProjectId: string | null
  onOpenProjectCanvas: (projectId: string) => void
  onOpenNode: (projectId: string, nodeId: string, openEditor?: boolean) => void
  onResolveProposal: (projectId: string, node: ResearchNode, decision: number | 'dismiss', topic?: string, note?: string) => Promise<void>
  onHandoffNode: (projectId: string, nodeId: string) => Promise<void>
  onCreateProject: (input: { title: string; kind?: ProjectKind; coreIdea?: string; status?: ProjectStatus; papers?: string[] }) => Promise<ProjectRecord | null>
  onUpdateProject: (projectId: string, patch: { title?: string; coreIdea?: string; status?: ProjectStatus }) => Promise<void>
  onDeleteProject: (project: ProjectRecord) => Promise<void>
  onPatchPaper: (paperId: string, patch: PaperPatch) => Promise<void>
  onOpenPaper: (paperId: string) => void
  onTurnPaperIntoProject: (paper: PaperRecord) => Promise<void>
  onImportArxiv: (raw: string) => Promise<boolean>
  onSavePrompt: (input: SavePromptInput) => Promise<PromptRecord | null>
  onDeletePrompt: (prompt: PromptRecord) => Promise<void>
  onToast: (msg: string) => void
}

/** Metrics of the most relevant node: adopted / promising first, then the most recently updated. */
function headlineMetrics(project: ProjectRecord): MetricEntry[] {
  const rank = (s: string): number => (s === 'merged' ? 0 : s === 'promising' ? 1 : s === 'active' ? 2 : 3)
  const best = project.nodes
    .filter((n) => n.metrics.length > 0)
    .sort((a, b) => rank(a.status) - rank(b.status) || b.updatedAt.localeCompare(a.updatedAt))[0]
  return best ? best.metrics : []
}

function nodeStats(project: ProjectRecord): string {
  const promising = project.nodes.filter((n) => n.status === 'promising' || n.status === 'merged').length
  const dropped = project.nodes.filter((n) => n.status === 'abandoned').length
  return [`${project.nodes.length} 节点`, promising ? `${promising} 有希望` : '', dropped ? `${dropped} 已放弃` : '']
    .filter(Boolean)
    .join(' · ')
}

function linkedPaperCount(project: ProjectRecord): number {
  const ids = new Set<string>([...project.papers, ...project.canvas.pinnedPapers])
  for (const n of project.nodes) for (const p of n.papers) ids.add(p)
  return ids.size
}

export const IdeaTableView: React.FC<IdeaTableViewProps> = ({
  projects,
  papers,
  prompts,
  activeProjectId,
  onOpenProjectCanvas,
  onOpenNode,
  onResolveProposal,
  onHandoffNode,
  onCreateProject,
  onUpdateProject,
  onDeleteProject,
  onPatchPaper,
  onOpenPaper,
  onTurnPaperIntoProject,
  onImportArxiv,
  onSavePrompt,
  onDeletePrompt,
  onToast
}) => {
  const [tab, setTab] = useState<'research' | 'mindmap' | 'papers' | 'prompts' | 'reviews'>('research')
  const [promptCreateSignal, setPromptCreateSignal] = useState(0)

  const reviewCount = useMemo(
    () => projects.reduce((sum, p) => sum + p.nodes.reduce((nSum, n) => nSum + proposalGroups(n).length, 0), 0),
    [projects]
  )
  const [paperSort, setPaperSort] = useState<'recent' | 'year' | 'title'>('recent')
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newIdea, setNewIdea] = useState('')
  const [editProj, setEditProj] = useState<{ id: string; field: 'title' | 'coreIdea'; value: string } | null>(null)
  const [editPaper, setEditPaper] = useState<{ id: string; field: 'keyMechanism' | 'limitations'; value: string; original: string } | null>(null)
  const [showArxiv, setShowArxiv] = useState(false)
  const [arxivInput, setArxivInput] = useState('')
  const [importing, setImporting] = useState(false)

  const researchProjects = useMemo(() => projects.filter((p) => p.kind !== 'mindmap'), [projects])
  const mindmapProjects = useMemo(() => projects.filter((p) => p.kind === 'mindmap'), [projects])

  const currentList = useMemo(() => {
    const base = tab === 'mindmap' ? mindmapProjects : researchProjects
    const q = query.trim().toLowerCase()
    if (!q) return base
    return base.filter((p) => `${p.title} ${p.coreIdea} ${p.description} ${p.tags.join(' ')}`.toLowerCase().includes(q))
  }, [tab, researchProjects, mindmapProjects, query])

  const filteredPapers = useMemo(() => {
    const q = query.trim().toLowerCase()
    const sorted =
      paperSort === 'recent'
        ? papers
        : [...papers].sort((a, b) =>
            paperSort === 'year'
              ? (b.year || '').localeCompare(a.year || '')
              : (a.titleZh || a.title).localeCompare(b.titleZh || b.title, 'zh')
          )
    if (!q) return sorted
    return sorted.filter((p) =>
      [p.title, p.titleZh, p.venue, p.year, p.arxiv, p.authors.join(' '), p.tags.join(' '), p.idea.keyMechanism, p.idea.limitations, p.idea.coreProblem]
        .join(' ')
        .toLowerCase()
        .includes(q)
    )
  }, [papers, query, paperSort])

  const commitProjEdit = async (): Promise<void> => {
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

  const commitPaperEdit = async (): Promise<void> => {
    if (!editPaper) return
    const target = editPaper
    setEditPaper(null)
    const paper = papers.find((p) => p.id === target.id)
    if (!paper) return
    const val = target.value.trim()
    if (target.original.trim() === val || paper.idea[target.field] === val) return
    await onPatchPaper(paper.id, { idea: { [target.field]: val }, expectedIdea: { [target.field]: target.original } })
  }

  const handleQuickAdd = async (e: React.FormEvent, openNow = false): Promise<void> => {
    e.preventDefault()
    if (!newTitle.trim()) return
    const kind: ProjectKind = tab === 'mindmap' ? 'mindmap' : 'research'
    const created = await onCreateProject({
      title: newTitle.trim(),
      kind,
      coreIdea: newIdea.trim(),
      status: kind === 'mindmap' ? 'exploring' : 'idea'
    })
    if (!created) return
    setNewTitle('')
    setNewIdea('')
    setAdding(false)
    if (openNow) onOpenProjectCanvas(created.id)
  }

  const handleImportArxiv = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!arxivInput.trim() || importing) return
    setImporting(true)
    try {
      if (await onImportArxiv(arxivInput.trim())) {
        setArxivInput('')
        setShowArxiv(false)
      }
    } catch (err) {
      onToast(errMsg(err, 'arXiv 导入失败'))
    } finally {
      setImporting(false)
    }
  }

  const switchTab = (t: typeof tab): void => {
    setQuery('')
    setTab(t)
    setAdding(false)
    setShowArxiv(false)
  }

  return (
    <div className="minimal-page">
      <div className="minimal-container">
        <div className="overview-masthead">
          <h1 className="editorial-masthead">Ideas</h1>
        </div>

        <div className="overview-nav-bar">
          <div className="overview-tabs" role="tablist">
            <button className={`overview-tab ${tab === 'research' ? 'active' : ''}`} onClick={() => switchTab('research')}>
              <GitFork size={14} />
              <span>研究课题</span>
            </button>
            <button className={`overview-tab ${tab === 'mindmap' ? 'active' : ''}`} onClick={() => switchTab('mindmap')}>
              <Network size={14} />
              <span>学习导图</span>
            </button>
            <button className={`overview-tab ${tab === 'papers' ? 'active' : ''}`} onClick={() => switchTab('papers')}>
              <BookOpen size={14} />
              <span>已读论文</span>
            </button>
            <button className={`overview-tab ${tab === 'prompts' ? 'active' : ''}`} onClick={() => switchTab('prompts')}>
              <Sparkles size={14} />
              <span>Prompt 看板</span>
            </button>
            <button className={`overview-tab ${tab === 'reviews' ? 'active' : ''}`} onClick={() => switchTab('reviews')}>
              <CheckCircle2 size={14} />
              <span>待我复核</span>
              {reviewCount > 0 && <span className="overview-tab-count">{reviewCount}</span>}
            </button>
          </div>

          <div className="minimal-actions">
            {tab === 'papers' && (
              <div className="paper-sort-group" role="group" aria-label="论文排序">
                {(
                  [
                    ['recent', '默认'],
                    ['year', '年份'],
                    ['title', '标题']
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`paper-sort-btn ${paperSort === key ? 'active' : ''}`}
                    onClick={() => setPaperSort(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <div className="minimal-search" title="全局搜索节点正文：⌘P">
              <Search size={14} />
              <input
                type="text"
                placeholder={
                  tab === 'papers'
                    ? '标题、作者、标签'
                    : tab === 'prompts'
                      ? '标题、标签、正文'
                      : tab === 'reviews'
                        ? '筛选待复核课题、建议'
                        : '课题'
                }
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
            ) : tab === 'prompts' ? (
              <button className="btn btn-primary btn-sm" onClick={() => setPromptCreateSignal((n) => n + 1)}>
                <Plus size={14} /> 新建提示词
              </button>
            ) : tab === 'reviews' ? null : (
              <button className="btn btn-primary btn-sm" onClick={() => setAdding((v) => !v)}>
                <Plus size={14} /> {tab === 'mindmap' ? '新建导图' : '新建课题'}
              </button>
            )}
          </div>
        </div>

        {(tab === 'research' || tab === 'mindmap') && adding && (
          <form className="minimal-add-row" onSubmit={(e) => void handleQuickAdd(e, false)}>
            <input
              type="text"
              autoFocus
              placeholder={tab === 'mindmap' ? '学习导图主题' : '课题名称'}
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
            <button type="button" className="btn btn-primary btn-xs" disabled={!newTitle.trim()} onClick={(e) => void handleQuickAdd(e, true)}>
              创建并打开
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAdding(false)}>
              取消
            </button>
          </form>
        )}

        {tab === 'papers' && showArxiv && (
          <form className="minimal-add-row" onSubmit={(e) => void handleImportArxiv(e)}>
            <Download size={13} className="muted-icon" />
            <input
              type="text"
              autoFocus
              placeholder="arXiv ID / URL"
              value={arxivInput}
              onChange={(e) => setArxivInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <button className="btn btn-primary btn-xs" type="submit" disabled={importing || !arxivInput.trim()}>
              {importing ? '拉取中...' : '导入'}
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowArxiv(false)}>
              取消
            </button>
          </form>
        )}

        <div key={tab} className="overview-tab-panel">
          {tab === 'reviews' ? (
            <ReviewQueueView
              projects={projects}
              query={query}
              onOpenNode={onOpenNode}
              onResolveProposal={onResolveProposal}
              onHandoffNode={onHandoffNode}
            />
          ) : tab === 'prompts' ? (
            <PromptBoard
              prompts={prompts}
              query={query}
              createSignal={promptCreateSignal}
              onSavePrompt={onSavePrompt}
              onDeletePrompt={onDeletePrompt}
              onToast={onToast}
            />
          ) : tab !== 'papers' ? (
            currentList.length === 0 ? (
              <div className="minimal-empty-card">
                {tab === 'mindmap' ? <Network size={22} /> : <GitFork size={22} />}
                <div className="minimal-empty-title">
                  {query ? '没有匹配的课题' : tab === 'mindmap' ? '还没有学习导图' : '还没有研究课题'}
                </div>
              </div>
            ) : (
              <div className="minimal-table-wrap">
                <table className="minimal-table">
                  <thead>
                    <tr>
                      <th style={{ width: '27%' }}>{tab === 'mindmap' ? '学习导图' : '课题'}</th>
                      <th style={{ width: '12%' }}>状态</th>
                      <th style={{ width: '37%' }}>{tab === 'mindmap' ? '知识范围 / 核心脉络' : '核心思路'}</th>
                      <th style={{ width: '24%', textAlign: 'right' }}>进展</th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentList.map((proj) => {
                      const isEditingTitle = editProj?.id === proj.id && editProj.field === 'title'
                      const isEditingIdea = editProj?.id === proj.id && editProj.field === 'coreIdea'
                      const metrics = headlineMetrics(proj)
                      const paperCount = linkedPaperCount(proj)
                      const pendingProposals = proj.nodes.reduce((sum, n) => sum + proposalGroups(n).length, 0)
                      return (
                        <tr
                          key={proj.id}
                          className={`m-row ${activeProjectId === proj.id ? 'is-current' : ''}`}
                          onClick={() => !isEditingTitle && onOpenProjectCanvas(proj.id)}
                        >
                          <td>
                            {isEditingTitle ? (
                              <input
                                className="inline-cell-editor"
                                autoFocus
                                value={editProj.value}
                                onChange={(e) => setEditProj((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
                                onBlur={() => void commitProjEdit()}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return
                                  if (e.key === 'Enter') void commitProjEdit()
                                  if (e.key === 'Escape') setEditProj(null)
                                }}
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : (
                              <div className="min-w-0">
                                <div className="m-row-title" title="单击进入画布">
                                  <span>{proj.title}</span>
                                  {pendingProposals > 0 && (
                                    <button
                                      type="button"
                                      className="m-review-pill"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        switchTab('reviews')
                                      }}
                                      title="有 Agent 提交的待复核建议，点击查看"
                                    >
                                      {pendingProposals} 待复核
                                    </button>
                                  )}
                                </div>
                                {(proj.gitRepoPath || paperCount > 0) && (
                                  <div className="m-row-sub">
                                    {proj.gitRepoPath && (
                                      <>
                                        <FolderGit2 size={11} />
                                        <span>{proj.gitRepoPath.split('/').pop()}</span>
                                      </>
                                    )}
                                    {paperCount > 0 && (
                                      <>
                                        <BookOpen size={11} />
                                        <span>{paperCount}</span>
                                      </>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          <td onClick={(e) => e.stopPropagation()}>
                            <StatusMenu
                              value={proj.status}
                              options={PROJECT_STATUSES}
                              onChange={(status) => void onUpdateProject(proj.id, { status })}
                            />
                          </td>

                          <td
                            className="m-editable"
                            onClick={(e) => {
                              e.stopPropagation()
                              if (!isEditingIdea) setEditProj({ id: proj.id, field: 'coreIdea', value: proj.coreIdea || '' })
                            }}
                          >
                            {isEditingIdea ? (
                              <textarea
                                className="inline-cell-editor"
                                autoFocus
                                rows={2}
                                value={editProj.value}
                                onChange={(e) => setEditProj((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
                                onBlur={() => void commitProjEdit()}
                                onKeyDown={(e) => {
                                  if (e.metaKey && e.key === 'Enter') void commitProjEdit()
                                  if (e.key === 'Escape') setEditProj(null)
                                }}
                              />
                            ) : proj.coreIdea ? (
                              <div className="m-idea-text">{proj.coreIdea}</div>
                            ) : null}
                          </td>

                          <td style={{ textAlign: 'right' }}>
                            <div className="m-right-cell">
                              <div className="m-progress">
                                {/* Hover actions replace only the stats line — never cover the metric chips */}
                                <div className="m-progress-head">
                                  <span className="m-meta-count">{nodeStats(proj)}</span>
                                  <div className="m-hover-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      className="icon-btn"
                                      onClick={() => setEditProj({ id: proj.id, field: 'title', value: proj.title })}
                                      title="重命名"
                                    >
                                      <Pencil size={12} />
                                    </button>
                                    <button className="icon-btn" onClick={() => onOpenProjectCanvas(proj.id)} title="打开画布">
                                      <ArrowRight size={13} />
                                    </button>
                                    <button className="icon-btn danger-text" onClick={() => void onDeleteProject(proj)} title="删除（移到废纸篓）">
                                      <Trash2 size={12} />
                                    </button>
                                  </div>
                                </div>
                                <MetricChips metrics={metrics} max={2} className="is-right" />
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
          ) : filteredPapers.length === 0 ? (
            <div className="minimal-empty-card">
              <BookOpen size={22} />
              <div className="minimal-empty-title">{query ? '没有匹配的论文' : '还没有论文'}</div>

            </div>
          ) : (
            <div className="minimal-table-wrap">
              <table className="minimal-table">
                <thead>
                  <tr>
                    <th style={{ width: '34%' }}>论文</th>
                    <th style={{ width: '32%' }}>方法</th>
                    <th style={{ width: '24%' }}>局限</th>
                    <th style={{ width: '10%', textAlign: 'right' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPapers.map((p) => {
                    const isEditIdea = editPaper?.id === p.id && editPaper.field === 'keyMechanism'
                    const isEditGap = editPaper?.id === p.id && editPaper.field === 'limitations'
                    return (
                      <tr key={p.id} className="m-row" onClick={() => onOpenPaper(p.id)}>
                        <td>
                          <div className="m-paper-cell">
                            {p.thumbPath ? (
                              <img className="paper-thumb" src={window.ideas.fileUrl(p.thumbPath)} alt="" loading="lazy" />
                            ) : (
                              <div className="paper-thumb is-empty">
                                <BookOpen size={12} />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="m-paper-title">{p.titleZh || p.title}</div>
                              <div className="m-row-sub">
                                {[p.venue, p.year, p.authors[0] ? `${p.authors[0]}${p.authors.length > 1 ? ' 等' : ''}` : '']
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td
                          className="m-editable"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (e.target instanceof HTMLTextAreaElement) return
                            setEditPaper({ id: p.id, field: 'keyMechanism', original: p.idea.keyMechanism || '', value: p.idea.keyMechanism || '' })
                          }}
                        >
                          {isEditIdea ? (
                            <textarea
                              className="inline-cell-editor"
                              autoFocus
                              rows={2}
                              value={editPaper.value}
                              onChange={(e) => setEditPaper((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
                              onBlur={() => void commitPaperEdit()}
                              onKeyDown={(e) => {
                                if (e.metaKey && e.key === 'Enter') void commitPaperEdit()
                                if (e.key === 'Escape') setEditPaper(null)
                              }}
                            />
                          ) : p.idea.keyMechanism ? (
                            <div className="m-idea-text">{p.idea.keyMechanism}</div>
                          ) : null}
                        </td>

                        <td
                          className="m-editable"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (e.target instanceof HTMLTextAreaElement) return
                            setEditPaper({ id: p.id, field: 'limitations', original: p.idea.limitations || '', value: p.idea.limitations || '' })
                          }}
                        >
                          {isEditGap ? (
                            <textarea
                              className="inline-cell-editor"
                              autoFocus
                              rows={2}
                              value={editPaper.value}
                              onChange={(e) => setEditPaper((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
                              onBlur={() => void commitPaperEdit()}
                              onKeyDown={(e) => {
                                if (e.metaKey && e.key === 'Enter') void commitPaperEdit()
                                if (e.key === 'Escape') setEditPaper(null)
                              }}
                            />
                          ) : p.idea.limitations ? (
                            <div className="m-idea-text muted">{p.idea.limitations}</div>
                          ) : null}
                        </td>

                        <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                          <div className="m-hover-actions always-subtle">
                            <button className="icon-btn" onClick={() => void onTurnPaperIntoProject(p)} title="以此论文立项并打开画布">
                              <ArrowRight size={13} />
                            </button>
                            {p.pdfPath && (
                              <button
                                className="icon-btn"
                                onClick={() => window.ideas.openPath(p.pdfPath!).catch((err) => onToast(errMsg(err)))}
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
    </div>
  )
}
