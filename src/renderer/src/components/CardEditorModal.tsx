import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, ClipboardCopy, Copy, FolderOpen, GitFork, Link2, Snowflake, Trash2, X } from 'lucide-react'
import { NODE_STATUSES, nodeStatusOption, normalizeNodeStatus } from '../../../shared/status'
import { imagePaths, isDiscussion, isIdea, isWork, pendingFor, proposalActionLabel, sourceOf, worksForIdea } from '../../../shared/research'
import type { ProjectRecord, NodeType, ResearchNode, SaveNodeResult } from '../../../shared/types'
import { errMsg, fileBytes, hasFiles, imageExt, isImageFile } from '../lib/files'
import { renderMarkdown } from '../lib/markdown'
import { MetricChips } from './MetricChips'
import { NodeMetaPanel } from './NodeMetaPanel'
import { StatusMenu } from './StatusMenu'

interface CardEditorModalProps {
  /** Live node from the project state — updates when the file changes on disk */
  node: ResearchNode
  project: ProjectRecord
  projectDir: string
  onNavigate: (nodeId: string) => void
  onHandoff: () => Promise<void>
  onSave: (draft: ResearchNode, baseRev: string) => Promise<SaveNodeResult | null>
  onResolveProposal: (node: ResearchNode, decision: 'apply' | 'dismiss') => Promise<void>
  onDelete: (nodeId: string) => Promise<void>
  onFork: (node: ResearchNode) => Promise<void>
  onCopyBranchContext: (nodeId: string) => Promise<void>
  onClose: () => void
  onToast: (msg: string) => void
}

const RESEARCH_NODE_TYPES: [NodeType, string][] = [
  ['hypothesis', 'Idea'],
  ['experiment', 'Work'],
  ['discussion', '讨论']
]

const ALL_NODE_TYPES: [NodeType, string][] = [
  ...RESEARCH_NODE_TYPES,
  ['milestone', '里程碑']
]

const DEFAULT_READ_SIZE = 15

export const CardEditorModal: React.FC<CardEditorModalProps> = ({
  node,
  project,
  projectDir,
  onNavigate,
  onHandoff,
  onSave,
  onResolveProposal,
  onDelete,
  onFork,
  onCopyBranchContext,
  onClose,
  onToast
}) => {
  const [draft, setDraft] = useState<ResearchNode>(() => structuredClone(node))
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<ResearchNode | null>(null)
  const [viewMode, setViewMode] = useState<'edit' | 'split' | 'preview'>(node.body.trim() ? 'preview' : 'edit')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Refs mirror state so async callbacks always see the latest values
  const draftRef = useRef(draft)
  draftRef.current = draft
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const baseRevRef = useRef(node.rev)
  const archived = useRef<{ draft: ResearchNode; path: string } | null>(null)
  const missing = Array.isArray(draft.extra?.unresolved) ? draft.extra.unresolved : []
  const pending = isWork(node) ? [] : pendingFor(project, node)
  const source = sourceOf(draft)
  const linked = project.nodes.filter(
    (n) =>
      n.id !== node.id &&
      (node.parents.includes(n.id) ||
        n.parents.includes(node.id) ||
        (node.triggeredBy ?? []).includes(n.id) ||
        (n.triggeredBy ?? []).includes(node.id) ||
        pending.some((r) => r.work === n.id))
  )
  const [readSize, setReadSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('ideas.readSize'))
      return Number.isFinite(saved) && saved >= 13 && saved <= 22 ? saved : DEFAULT_READ_SIZE
    } catch {
      return DEFAULT_READ_SIZE
    }
  })
  const [showLinked, setShowLinked] = useState(false)
  const [progressOpen, setProgressOpen] = useState(false)
  const linkedMenuRef = useRef<HTMLDivElement>(null)

  const updateReadSize = (next: number): void => {
    const clamped = Math.min(22, Math.max(13, next))
    setReadSize(clamped)
    try {
      localStorage.setItem('ideas.readSize', String(clamped))
    } catch {
      // storage unavailable
    }
  }

  useEffect(() => {
    if (!showLinked) return
    const onPointerDown = (e: MouseEvent): void => {
      if (linkedMenuRef.current && !linkedMenuRef.current.contains(e.target as Node)) setShowLinked(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [showLinked])

  useEffect(() => () => {
    if (dirtyRef.current && archived.current?.draft !== draftRef.current) {
      void window.ideas.preserveDraft(draftRef.current, baseRevRef.current)
        .then((path) => onToast('候选稿已保留在 ' + path))
        .catch((err) => onToast(errMsg(err)))
    }
  }, [])

  useEffect(() => {
    setDraft(structuredClone(node))
    setDirty(false)
    setConflict(null)
    baseRevRef.current = node.rev
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id])

  // The file changed on disk (VS Code, an agent…) while the editor is open
  useEffect(() => {
    if (node.rev === baseRevRef.current) return
    if (!dirtyRef.current) {
      setDraft(structuredClone(node))
      baseRevRef.current = node.rev
      setConflict(null)
    } else {
      setConflict(node)
    }
  }, [node])

  const patch = (p: Partial<ResearchNode>): void => {
    setDraft((prev) => ({ ...prev, ...p }))
    setDirty(true)
  }

  const commitSave = async (): Promise<boolean> => {
    if (saving) return false
    if (!dirtyRef.current) return true
    const submitted = draftRef.current
    setSaving(true)
    try {
      const res = await onSave(submitted, baseRevRef.current)
      if (!res) return false
      if (!res.ok) {
        setConflict(res.current)
        if (res.candidate) archived.current = { draft: submitted, path: res.candidate }
        onToast('磁盘已有新稿。候选稿保存在 ' + res.candidate)
        return false
      }
      const saved = res.project.nodes.find((n) => n.id === draftRef.current.id)
      if (saved) baseRevRef.current = saved.rev
      if (draftRef.current !== submitted) {
        setConflict((prev) => prev?.rev === saved?.rev ? null : prev)
        return false
      }
      if (saved) {
        draftRef.current = structuredClone(saved)
        setDraft(draftRef.current)
      }
      dirtyRef.current = false
      setDirty(false)
      setConflict(null)
      return true
    } finally {
      setSaving(false)
    }
  }

  const loadExternal = async (close = false): Promise<void> => {
    if (!conflict || saving) return
    const local = draftRef.current
    try {
      const path = archived.current?.draft === local ? archived.current.path : await window.ideas.preserveDraft(local, baseRevRef.current)
      if (draftRef.current !== local) return
      archived.current = { draft: local, path }
      dirtyRef.current = false
      setDraft(structuredClone(conflict))
      baseRevRef.current = conflict.rev
      setDirty(false)
      setConflict(null)
      onToast('候选稿保存在 ' + path)
      if (close) onClose()
      else await window.ideas.showInFolder(path)
    } catch (err) {
      onToast(errMsg(err, '保存候选稿失败'))
    }
  }

  const requestClose = async (): Promise<void> => {
    if (conflict) return loadExternal(true)
    if (await commitSave()) onClose()
  }

  const latestRef = useRef({ requestClose, commitSave, onToast, showLinked })
  latestRef.current = { requestClose, commitSave, onToast, showLinked }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (latestRef.current.showLinked) {
          setShowLinked(false)
          return
        }
        void latestRef.current.requestClose()
      } else if (e.metaKey && !e.altKey && !e.ctrlKey && e.code === 'KeyS') {
        e.preventDefault()
        void latestRef.current.commitSave().then((ok) => ok && latestRef.current.onToast('已保存'))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const insertImages = async (files: File[]): Promise<void> => {
    const parts: string[] = []
    for (const f of files) {
      try {
        const rel = await window.ideas.saveProjectAsset(draft.projectId, await fileBytes(f), imageExt(f), f.name)
        parts.push(`![](${rel})`)
      } catch (err) {
        onToast(errMsg(err, '保存图片失败'))
      }
    }
    if (parts.length === 0) return
    const md = parts.join('\n')
    const el = textareaRef.current
    const body = draftRef.current.body
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? start
    patch({ body: body.slice(0, start) + md + body.slice(end) })
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + md.length, start + md.length)
    })
    onToast(parts.length > 1 ? `已插入 ${parts.length} 张图片` : '已插入图片')
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = Array.from(e.clipboardData?.items || [])
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f))
    if (files.length === 0) return
    e.preventDefault()
    void insertImages(files)
  }

  const handleDrop = (e: React.DragEvent<HTMLTextAreaElement>): void => {
    if (!hasFiles(e)) return
    const images = Array.from(e.dataTransfer.files).filter(isImageFile)
    e.preventDefault()
    e.stopPropagation()
    if (images.length === 0) {
      onToast('正文只接受图片；视频和其他文件请拖到上方「实验记录 · 附件」')
      return
    }
    void insertImages(images)
  }

  const isMindmap = project.kind === 'mindmap'
  const isResearchIdea = !isMindmap && isIdea(draft)
  const ideaWorks = isResearchIdea ? worksForIdea(project, draft.id) : []
  const showProgressStrip = isResearchIdea && (Boolean(draft.judgment?.trim()) || ideaWorks.length > 0 || viewMode !== 'preview')
  const nodeTypeOptions =
    isMindmap || draft.type === 'milestone' ? ALL_NODE_TYPES : RESEARCH_NODE_TYPES
  const summary = typeof draft.extra?.summary === 'string' ? draft.extra.summary : ''
  const result = isWork(draft) && typeof draft.extra?.result === 'string' ? draft.extra.result : ''
  const editField = (key: 'summary' | 'result', value: string, label: string) => (
    <div className="zen-summary-row">
      <textarea className="zen-summary-input" aria-label={label} title={label}
        rows={2} value={value}
        onChange={(e) => patch({ extra: { ...draft.extra, [key]: e.target.value } })} />
    </div>
  )

  return (
    <div className="modal-backdrop" onClick={() => void requestClose()}>
      <div
        className="zen-editor-sheet"
        style={{ '--read-size': `${readSize}px` } as React.CSSProperties}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="zen-editor-header">
          <div className="zen-editor-left">
            {!isMindmap && (
              <>
                <StatusMenu value={normalizeNodeStatus(draft.status)} options={NODE_STATUSES} onChange={(status) => patch({ status })} />
                <select
                  className="node-type-select"
                  value={draft.type}
                  onChange={(e) => patch({ type: e.target.value as NodeType })}
                  title="节点类型"
                >
                  {nodeTypeOptions.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={`btn btn-ghost btn-xs editor-freeze-btn ${draft.frozen ? 'is-frozen-active' : ''}`}
                  onClick={() => patch({ frozen: !draft.frozen })}
                  title={draft.frozen ? '取消冻结（恢复主动推进）' : '冻结此节点（保留原状态，暂不推进）'}
                >
                  <Snowflake size={12} /> {draft.frozen ? '已冻结' : '冻结'}
                </button>
              </>
            )}
            <div className="segmented-control">
              {(
                [
                  ['edit', '编辑'],
                  ['split', '双栏'],
                  ['preview', '预览']
                ] as const
              ).map(([m, label]) => (
                <button key={m} className={`seg-btn ${viewMode === m ? 'active' : ''}`} onClick={() => setViewMode(m)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="zen-editor-actions">
            <button className="icon-btn" title="复制分支给 AI" aria-label="复制分支给 AI" onClick={async () => { if (await commitSave()) await onCopyBranchContext(draft.id) }}>
              <Copy size={12} />
            </button>
            {!isDiscussion(draft) && (
              <button
                className="btn btn-ghost btn-xs"
                onClick={async () => {
                  if (!(await commitSave())) return
                  onClose()
                  await onFork(draftRef.current)
                }}
                title={project.kind === 'mindmap' ? '分叉' : isWork(draft) ? '推进工作' : '留新版本'}
              >
                <GitFork size={12} />
              </button>
            )}
            <button className="icon-btn" onClick={() => window.ideas.showInFolder(draft.filePath).catch(() => undefined)} title={draft.filePath}>
              <FolderOpen size={13} />
            </button>
            <button
              className="icon-btn danger-text" disabled={Boolean(conflict) || saving}
              onClick={async () => {
                if (conflict || !(await commitSave())) return
                onClose()
                await onDelete(draft.id)
              }}
              title="删除节点（移到废纸篓，可 ⌘Z 撤销）"
            >
              <Trash2 size={13} />
            </button>
            <button className="icon-btn" onClick={() => void requestClose()} title="保存并关闭 (Esc)">
              <X size={15} />
            </button>
          </div>
        </div>

        {conflict && (
          <div className="conflict-banner">
            <AlertTriangle size={13} />
            <span>磁盘上有新稿。关闭时会另存你的候选稿，保留双方修改。</span>
            <button className="btn btn-secondary btn-xs" onClick={() => void loadExternal()}>
              另存并定位候选稿，载入新稿
            </button>
          </div>
        )}

        {!isMindmap && draft.proposal && (
          <div className={`editor-proposal-banner action-${draft.proposal.action}`}>
            <div className="editor-proposal-text">
              <span className={`review-action-badge action-${draft.proposal.action}`}>
                Agent · {proposalActionLabel(draft.proposal.action).badge}
              </span>
              <span>{draft.proposal.summary}</span>
              {(draft.proposal.basis ?? []).map((bid) => {
                const bn = project.nodes.find((x) => x.id === bid)
                return (
                  <button
                    key={bid}
                    type="button"
                    className="review-basis-chip"
                    onClick={async () => {
                      if (await commitSave()) onNavigate(bid)
                    }}
                  >
                    → {bn ? bn.title : bid}
                  </button>
                )
              })}
            </div>
            <div className="editor-proposal-actions">
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={async () => {
                  if (!(await commitSave())) return
                  await onResolveProposal(draftRef.current, 'apply')
                }}
              >
                <Check size={12} /> {proposalActionLabel(draft.proposal.action).applyLabel}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={async () => {
                  if (!(await commitSave())) return
                  await onResolveProposal(draftRef.current, 'dismiss')
                }}
              >
                <X size={12} /> 继续研究
              </button>
            </div>
          </div>
        )}

        <div className="zen-editor-body">
          <input
            className="zen-title-input"
            type="text"
            autoFocus={!draft.body}
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
          />

          {!isMindmap && isWork(draft) && typeof draft.extra?.result === 'string' && editField('result', result, '工作结果')}
          {!isMindmap &&
            (viewMode !== 'preview' || (dirty && summary !== node.extra?.summary && typeof draft.extra?.summary === 'string') || (summary.trim() && ![result, draft.title, draft.body].some((s) => s.trim() === summary.trim()))) &&
            editField('summary', summary, '卡片摘要')}

          {showProgressStrip && (
            <div className={`idea-progress-strip ${progressOpen ? 'is-open' : ''}`}>
              <button
                type="button"
                className="idea-progress-toggle"
                onClick={() => setProgressOpen((v) => !v)}
              >
                {progressOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span className="idea-progress-label">研究进展</span>
                <span className="idea-progress-preview truncate">
                  {draft.judgment?.trim()
                    ? draft.judgment.trim()
                    : ideaWorks.length > 0
                      ? `关联 ${ideaWorks.length} 项工作（点击展开进展与当前判断）`
                      : '暂无当前判断（可由 Agent 维护或点击补充）'}
                </span>
                <span className="idea-progress-meta">
                  {draft.judgmentAt ? `${draft.judgmentAt.slice(5, 10).replace('-', '/')} · ` : ''}
                  {ideaWorks.length} 项工作
                </span>
              </button>

              {progressOpen && (
                <div className="idea-progress-body">
                  <div className="idea-judgment-box">
                    <div className="idea-judgment-head">
                      <span>当前判断（由 Agent 维护，也可直接微调）</span>
                      {draft.judgmentAt && <span>更新于 {draft.judgmentAt.slice(0, 10)}</span>}
                    </div>
                    <textarea
                      className="zen-summary-input idea-judgment-input"
                      rows={2}
                      value={draft.judgment ?? ''}
                      onChange={(e) => patch({ judgment: e.target.value, judgmentAt: new Date().toISOString() })}
                    />
                  </div>

                  {ideaWorks.length > 0 && (
                    <div className="idea-work-timeline">
                      {ideaWorks.map((w) => {
                        const wStatus = nodeStatusOption(w.status)
                        const wRes = typeof w.extra?.result === 'string' && w.extra.result.trim() ? w.extra.result.trim() : ''
                        const wSum = typeof w.extra?.summary === 'string' && w.extra.summary.trim() ? w.extra.summary.trim() : ''
                        const wDate = w.updatedAt ? w.updatedAt.slice(5, 10).replace('-', '/') : ''
                        return (
                          <button
                            key={w.id}
                            type="button"
                            className={`idea-timeline-row ${w.frozen ? 'is-frozen' : ''}`}
                            onClick={async () => {
                              if (await commitSave()) onNavigate(w.id)
                            }}
                            title={`跳转到工作：${w.title}`}
                          >
                            <span className="idea-timeline-date">{wDate}</span>
                            <span className={`signal-dot light-${wStatus.light} active`} />
                            <span className="idea-timeline-title">
                              {w.frozen && <Snowflake size={11} className="frozen-icon" />}
                              {w.title}
                            </span>
                            {(wRes || wSum) && (
                              <span className="idea-timeline-note truncate">{wRes || wSum}</span>
                            )}
                            {w.metrics.length > 0 && <MetricChips metrics={w.metrics} max={2} className="idea-timeline-metrics" />}
                            <span className="idea-timeline-jump">→</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {!isMindmap && Boolean(source || draft.extra?.derivedFrom || draft.triggeredBy?.length || pending.length) && (
            <div className="node-provenance">
              {Boolean(draft.extra?.derivedFrom) && <div>派生自 {String((draft.extra?.derivedFrom as { id: string }).id)}，原有观测归原方案。</div>}
              {Boolean(draft.triggeredBy?.length) && <div>由工作 {draft.triggeredBy!.join('、')} 催生修订。</div>}
              {pending.length > 0 && <div>待复核工作　{[...new Set(pending.map((r) => r.work))].join('、')}</div>}
              {source && <details>
                <summary>原稿　{source}{missing.length ? ' · ' + missing.length + ' 处引用待定位' : ''}</summary>
                {missing.map((path) => <div key={String(path)}>待定位　{String(path)}</div>)}
              </details>}
            </div>
          )}
          {!isMindmap && <NodeMetaPanel draft={draft} projectDir={projectDir} onChange={patch} onToast={onToast} />}

          <div className={`zen-md-panes mode-${viewMode}`}>
            {(viewMode === 'edit' || viewMode === 'split') && (
              <textarea
                ref={textareaRef}
                className="zen-md-textarea"
                value={draft.body}
                onChange={(e) => patch({ body: draft.body.includes('\r\n') ? e.target.value.replace(/\n/g, '\r\n') : e.target.value })}
                onPaste={handlePaste}
                onDragOver={(e) => {
                  if (!hasFiles(e)) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'copy'
                }}
                onDrop={handleDrop}
              />
            )}
            {(viewMode === 'preview' || viewMode === 'split') && (
              <div
                className="markdown-preview zen-md-preview"
                data-base-dir={projectDir}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(draft.body, projectDir, imagePaths(draft), source) }}
              />
            )}
          </div>
        </div>

        <div className="zen-editor-footer">
          <div className="reader-footer-left">
            <div className="reader-size-group" title="调整阅读与编辑字号">
              <button type="button" className="reader-tool-btn" onClick={() => updateReadSize(readSize - 1)} disabled={readSize <= 13} title="减小字号">
                A−
              </button>
              <button type="button" className="reader-size-val" onClick={() => updateReadSize(DEFAULT_READ_SIZE)} title="重置字号为 15px">
                {readSize}
              </button>
              <button type="button" className="reader-tool-btn" onClick={() => updateReadSize(readSize + 1)} disabled={readSize >= 22} title="增大字号">
                A+
              </button>
            </div>

            {linked.length > 0 && (
              <div className="reader-linked-wrap" ref={linkedMenuRef}>
                <button
                  type="button"
                  className={`reader-tool-btn ${showLinked ? 'is-active' : ''}`}
                  onClick={() => setShowLinked((v) => !v)}
                  title="跳转到上游、下游或待复核工作"
                >
                  <Link2 size={12} />
                </button>
                {showLinked && (
                  <div className="reader-linked-popover">
                    {linked.map((n) => {
                      const rel = isDiscussion(n)
                        ? '关联讨论'
                        : isDiscussion(node) && node.parents.includes(n.id)
                          ? '挂载目标'
                          : node.parents.includes(n.id)
                            ? '上游'
                            : (node.triggeredBy ?? []).includes(n.id)
                              ? '触发来源'
                              : (n.triggeredBy ?? []).includes(node.id)
                                ? '催生方案'
                                : pending.some((r) => r.work === n.id)
                                  ? '待复核'
                                  : '下游'
                      const st = nodeStatusOption(n.status)
                      return (
                        <button
                          key={n.id}
                          type="button"
                          className="reader-linked-item"
                          onClick={async () => {
                            setShowLinked(false)
                            if (await commitSave()) onNavigate(n.id)
                          }}
                        >
                          <span className={`signal-dot light-${st.light} active`} />
                          <span className={`reader-rel-tag ${rel === '待复核' ? 'is-pending' : ''}`}>{rel}</span>
                          <span className="truncate">{n.title}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              className="reader-tool-btn"
              onClick={async () => {
                if (await commitSave()) await onHandoff()
              }}
              title="复制此节点的 Agent 接手说明（含 Skill 与 CLI 路径）"
            >
              <ClipboardCopy size={12} />
            </button>
          </div>

          <div className="reader-footer-right">
            {dirty && <button className="icon-btn" title="保存 (⌘S)" aria-label="保存" onClick={() => void commitSave()} disabled={saving}>
              <Check size={12} />
            </button>}
          </div>
        </div>
      </div>
    </div>
  )
}
