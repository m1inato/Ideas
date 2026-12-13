import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ClipboardCopy, FolderOpen, Pencil, Pin, Plus, Sparkles, Trash2, X } from 'lucide-react'
import type { PromptKind, PromptRecord, SavePromptInput } from '../../../shared/types'
import { errMsg } from '../lib/files'

interface PromptBoardProps {
  prompts: PromptRecord[]
  query: string
  createSignal: number
  onSavePrompt: (input: SavePromptInput) => Promise<PromptRecord | null>
  onDeletePrompt: (prompt: PromptRecord) => Promise<void>
  onToast: (msg: string) => void
}

interface DraftState {
  id?: string
  filePath?: string
  title: string
  kind: PromptKind
  tagsText: string
  pinned: boolean
  sourcePath: string
  body: string
}

const EMPTY_DRAFT: DraftState = {
  title: '',
  kind: 'prompt',
  tagsText: '',
  pinned: false,
  sourcePath: '',
  body: ''
}

function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  )
}

export const PromptBoard: React.FC<PromptBoardProps> = ({
  prompts,
  query,
  createSignal,
  onSavePrompt,
  onDeletePrompt,
  onToast
}) => {
  const [kindFilter, setKindFilter] = useState<'all' | PromptKind>('all')
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [saving, setSaving] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSignalRef = useRef(createSignal)

  useEffect(() => {
    if (createSignal > lastSignalRef.current) {
      lastSignalRef.current = createSignal
      setDraft({ ...EMPTY_DRAFT, kind: kindFilter === 'skill' ? 'skill' : 'prompt' })
    }
  }, [createSignal, kindFilter])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of prompts) {
      if (kindFilter !== 'all' && p.kind !== kindFilter) continue
      for (const t of p.tags) counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
      .map(([tag]) => tag)
  }, [prompts, kindFilter])

  useEffect(() => {
    if (activeTag && !allTags.includes(activeTag)) setActiveTag(null)
  }, [activeTag, allTags])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return prompts.filter((p) => {
      if (kindFilter !== 'all' && p.kind !== kindFilter) return false
      if (activeTag && !p.tags.includes(activeTag)) return false
      if (!q) return true
      return [p.title, p.kind, p.tags.join(' '), p.sourcePath ?? '', p.body].join('\n').toLowerCase().includes(q)
    })
  }, [prompts, kindFilter, activeTag, query])

  const copyPromptText = async (p: PromptRecord, mode: 'body' | 'path' = 'body'): Promise<void> => {
    const text = mode === 'path' ? (p.sourcePath ?? '').trim() : (p.body.trim() || (p.sourcePath ?? '').trim())
    if (!text) {
      onToast('内容为空，可点编辑补充正文')
      return
    }
    try {
      await window.ideas.copyText(text)
      setCopiedId(p.id)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedId((cur) => (cur === p.id ? null : cur)), 1500)
      onToast(mode === 'path' ? `已复制路径「${p.title}」` : `已复制「${p.title}」`)
    } catch (err) {
      onToast(errMsg(err, '复制失败'))
    }
  }

  const togglePin = async (p: PromptRecord): Promise<void> => {
    await onSavePrompt({
      id: p.id,
      title: p.title,
      kind: p.kind,
      tags: p.tags,
      pinned: !p.pinned,
      sourcePath: p.sourcePath,
      body: p.body
    })
  }

  const openEditor = (p: PromptRecord): void => {
    setDraft({
      id: p.id,
      filePath: p.filePath,
      title: p.title,
      kind: p.kind,
      tagsText: p.tags.join(', '),
      pinned: p.pinned,
      sourcePath: p.sourcePath ?? '',
      body: p.body
    })
  }

  const handleSave = async (copyAfter = false): Promise<void> => {
    if (!draft || saving) return
    if (!draft.title.trim()) {
      onToast('请填写标题')
      return
    }
    setSaving(true)
    try {
      const saved = await onSavePrompt({
        id: draft.id,
        title: draft.title.trim(),
        kind: draft.kind,
        tags: parseTags(draft.tagsText),
        pinned: draft.pinned,
        sourcePath: draft.sourcePath.trim() || undefined,
        body: draft.body
      })
      if (!saved) return
      setDraft(null)
      if (copyAfter) await copyPromptText(saved)
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (!draft) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setDraft(null)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleSave(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  return (
    <div className="prompt-board">
      <div className="prompt-board-toolbar">
        <div className="paper-sort-group" role="group" aria-label="类型筛选">
          {(
            [
              ['all', `全部 (${prompts.length})`],
              ['prompt', `Prompt (${prompts.filter((p) => p.kind === 'prompt').length})`],
              ['skill', `Skill (${prompts.filter((p) => p.kind === 'skill').length})`]
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`paper-sort-btn ${kindFilter === k ? 'active' : ''}`}
              onClick={() => setKindFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>

        {allTags.length > 0 && (
          <div className="prompt-tag-bar">
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`prompt-tag-chip ${activeTag === tag ? 'active' : ''}`}
                onClick={() => setActiveTag((cur) => (cur === tag ? null : tag))}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="minimal-empty-card">
          <Sparkles size={22} />
          <div className="minimal-empty-title">
            {query || activeTag || kindFilter !== 'all' ? '没有匹配的 Prompt 或 Skill' : '还没有收藏的 Prompt 或 Skill'}
          </div>
          {!query && !activeTag && kindFilter === 'all' && (
            <button
              className="btn btn-primary btn-xs"
              onClick={() => setDraft({ ...EMPTY_DRAFT })}
              style={{ marginTop: 4 }}
            >
              <Plus size={13} /> 新建第一张卡片
            </button>
          )}
        </div>
      ) : (
        <div className="prompt-board-grid">
          {filtered.map((p) => {
            const isCopied = copiedId === p.id
            return (
              <article
                key={p.id}
                className={`prompt-card ${p.pinned ? 'is-pinned' : ''} ${isCopied ? 'is-copied' : ''}`}
                onClick={() => void copyPromptText(p)}
                title="单击复制正文到剪贴板"
              >
                <div className="prompt-card-head">
                  <div className="prompt-card-title-wrap">
                    <span className={`prompt-kind-badge kind-${p.kind}`}>{p.kind === 'skill' ? 'Skill' : 'Prompt'}</span>
                    <h3 className="prompt-card-title" title={p.title}>
                      {p.title}
                    </h3>
                  </div>

                  <div className="prompt-card-actions" onClick={(e) => e.stopPropagation()}>
                    {isCopied ? (
                      <span className="prompt-copied-pill">
                        <Check size={11} /> 已复制
                      </span>
                    ) : (
                      <>
                        <button
                          className={`icon-btn tiny ${p.pinned ? 'is-active-pin' : ''}`}
                          onClick={() => void togglePin(p)}
                          title={p.pinned ? '取消置顶' : '置顶'}
                        >
                          <Pin size={12} />
                        </button>
                        <button
                          className="icon-btn tiny"
                          onClick={() => void copyPromptText(p)}
                          title="复制正文"
                        >
                          <ClipboardCopy size={12} />
                        </button>
                        <button
                          className="icon-btn tiny"
                          onClick={() => openEditor(p)}
                          title="编辑"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          className="icon-btn tiny danger-text"
                          onClick={() => void onDeletePrompt(p)}
                          title="删除（移到废纸篓）"
                        >
                          <Trash2 size={12} />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {p.body.trim() ? (
                  <pre className="prompt-card-preview">{p.body}</pre>
                ) : (
                  <div className="prompt-card-empty-body">暂无正文</div>
                )}

                {p.sourcePath && (
                  <div className="prompt-card-source" onClick={(e) => e.stopPropagation()}>
                    <span className="truncate" title={p.sourcePath}>
                      {p.sourcePath}
                    </span>
                    <button
                      className="icon-btn tiny"
                      onClick={() => void copyPromptText(p, 'path')}
                      title="复制 Skill 路径"
                    >
                      <ClipboardCopy size={11} />
                    </button>
                    <button
                      className="icon-btn tiny"
                      onClick={() => window.ideas.showInFolder(p.sourcePath!).catch((err) => onToast(errMsg(err)))}
                      title="在 Finder 中显示"
                    >
                      <FolderOpen size={11} />
                    </button>
                  </div>
                )}

                <div className="prompt-card-foot">
                  <div className="prompt-card-tags" onClick={(e) => e.stopPropagation()}>
                    {p.tags.map((t) => (
                      <button
                        key={t}
                        type="button"
                        className="prompt-mini-tag"
                        onClick={() => setActiveTag((cur) => (cur === t ? null : t))}
                      >
                        #{t}
                      </button>
                    ))}
                  </div>
                  <span className="prompt-card-meta">
                    {p.body.trim().length > 0 ? `${p.body.trim().length} 字` : ''}
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {draft && (
        <div className="modal-backdrop" onClick={() => setDraft(null)}>
          <div className="modal-card prompt-editor-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="prompt-modal-head-left">
                <h3>{draft.id ? '编辑提示词' : '新建提示词'}</h3>
                <div className="segmented-control">
                  {(
                    [
                      ['prompt', 'Prompt'],
                      ['skill', 'Skill']
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={`seg-btn ${draft.kind === k ? 'active' : ''}`}
                      onClick={() => setDraft((prev) => (prev ? { ...prev, kind: k } : prev))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className={`btn btn-ghost btn-xs ${draft.pinned ? 'is-active-pin' : ''}`}
                  onClick={() => setDraft((prev) => (prev ? { ...prev, pinned: !prev.pinned } : prev))}
                  title="置顶到看板前排"
                >
                  <Pin size={12} /> {draft.pinned ? '已置顶' : '置顶'}
                </button>
              </div>
              <button className="icon-btn" onClick={() => setDraft(null)} title="关闭 (Esc)">
                <X size={15} />
              </button>
            </div>

            <div className="modal-body prompt-editor-body">
              <div className="prompt-field-row">
                <div className="field-group" style={{ flex: 1.3 }}>
                  <label>标题</label>
                  <input
                    type="text"
                    autoFocus
                    value={draft.title}
                    onChange={(e) => setDraft((prev) => (prev ? { ...prev, title: e.target.value } : prev))}
                  />
                </div>
                <div className="field-group" style={{ flex: 1 }}>
                  <label>标签（空格或逗号分隔）</label>
                  <input
                    type="text"
                    value={draft.tagsText}
                    onChange={(e) => setDraft((prev) => (prev ? { ...prev, tagsText: e.target.value } : prev))}
                  />
                </div>
              </div>

              {draft.kind === 'skill' && (
                <div className="field-group">
                  <label>Skill 文件路径（可选，如本机 SKILL.md 路径）</label>
                  <input
                    type="text"
                    value={draft.sourcePath}
                    onChange={(e) => setDraft((prev) => (prev ? { ...prev, sourcePath: e.target.value } : prev))}
                  />
                </div>
              )}

              <div className="field-group prompt-body-field">
                <label>提示词正文（单击卡片即复制此处内容）</label>
                <textarea
                  className="prompt-editor-textarea"
                  value={draft.body}
                  onChange={(e) => setDraft((prev) => (prev ? { ...prev, body: e.target.value } : prev))}
                />
              </div>
            </div>

            <div className="prompt-modal-footer">
              <div className="prompt-modal-foot-left">
                {draft.id && draft.filePath && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => window.ideas.showInFolder(draft.filePath!).catch(() => undefined)}
                      title={draft.filePath}
                    >
                      <FolderOpen size={12} /> 显示文件
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs danger-text"
                      onClick={async () => {
                        const target = prompts.find((x) => x.id === draft.id)
                        setDraft(null)
                        if (target) await onDeletePrompt(target)
                      }}
                    >
                      <Trash2 size={12} /> 删除
                    </button>
                  </>
                )}
              </div>
              <div className="prompt-modal-foot-right">
                <button type="button" className="btn btn-secondary btn-xs" disabled={saving} onClick={() => void handleSave(true)}>
                  <ClipboardCopy size={12} /> 保存并复制
                </button>
                <button type="button" className="btn btn-primary btn-xs" disabled={saving} onClick={() => void handleSave(false)}>
                  保存 (⌘S)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
