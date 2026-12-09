import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, Check, Copy, ExternalLink, FolderOpen, X } from 'lucide-react'
import type { PaperIdeaFields, PaperRecord, SavePaperIdeaInput, SavePaperResult } from '../../../shared/types'
import { errMsg } from '../lib/files'
import { renderMarkdown } from '../lib/markdown'

interface PaperDetailDrawerProps {
  paper: PaperRecord
  vaultPapersDir: string
  onSave: (input: SavePaperIdeaInput, baseRev: string, force: boolean) => Promise<SavePaperResult | null>
  onTurnIntoProject?: (paper: PaperRecord) => void
  onClose: () => void
  onToast: (msg: string) => void
}

const IDEA_FIELDS: { key: keyof PaperIdeaFields; label: string; placeholder: string }[] = [
  { key: 'coreProblem', label: 'Core Problem / 解决什么问题', placeholder: '论文针对的核心问题、场景或瓶颈...' },
  { key: 'keyMechanism', label: 'Core Idea / 核心思路', placeholder: '核心方法、架构或机制改动...' },
  { key: 'limitations', label: 'Limitations / Gap（局限与切入点）', placeholder: '方法假设、失效场景或未解决的问题...' },
  { key: 'reusableComponents', label: 'Reusable / 可复用模块', placeholder: '可以直接拿来用的模块、数据、训练技巧...' }
]

const tagsToText = (tags: string[]): string => tags.join(', ')
const textToTags = (s: string): string[] =>
  Array.from(new Set(s.split(/[,，\n]/).map((t) => t.trim()).filter(Boolean)))

export const PaperDetailDrawer: React.FC<PaperDetailDrawerProps> = ({
  paper,
  vaultPapersDir,
  onSave,
  onTurnIntoProject,
  onClose,
  onToast
}) => {
  const [tab, setTab] = useState<'notes' | 'guide'>('notes')
  const [ideaDraft, setIdeaDraft] = useState<PaperIdeaFields>({ ...paper.idea })
  const [notesDraft, setNotesDraft] = useState(paper.notesBody || '')
  const [tagsDraft, setTagsDraft] = useState(tagsToText(paper.tags))
  const [previewNotes, setPreviewNotes] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState<PaperRecord | null>(null)
  const [summary, setSummary] = useState<string | null | undefined>(undefined)

  const baseRevRef = useRef(paper.rev)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  const resetFrom = (p: PaperRecord): void => {
    setIdeaDraft({ ...p.idea })
    setNotesDraft(p.notesBody || '')
    setTagsDraft(tagsToText(p.tags))
    baseRevRef.current = p.rev
    setDirty(false)
    setConflict(null)
  }

  useEffect(() => {
    resetFrom(paper)
    setSummary(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper.id])

  useEffect(() => {
    if (paper.rev === baseRevRef.current) return
    if (!dirtyRef.current) resetFrom(paper)
    else setConflict(paper)
  }, [paper])

  // Shiori guides can be long — load them only when the tab is opened
  useEffect(() => {
    if (tab !== 'guide' || summary !== undefined || !paper.hasShioriSummary) return
    let cancelled = false
    window.ideas
      .getPaperSummary(paper.id)
      .then((s) => !cancelled && setSummary(s))
      .catch(() => !cancelled && setSummary(null))
    return () => {
      cancelled = true
    }
  }, [tab, summary, paper.id, paper.hasShioriSummary])

  const buildInput = (): SavePaperIdeaInput => ({
    id: paper.id,
    title: paper.title,
    titleZh: paper.titleZh,
    authors: paper.authors,
    venue: paper.venue,
    year: paper.year,
    arxiv: paper.arxiv,
    tags: textToTags(tagsDraft),
    idea: ideaDraft,
    notesBody: notesDraft
  })

  const commitSave = async (force = false): Promise<boolean> => {
    setSaving(true)
    try {
      const res = await onSave(buildInput(), baseRevRef.current, force)
      if (!res) return false
      if (!res.ok) {
        setConflict(res.current)
        onToast('这篇论文笔记已在外部被修改，未保存——请选择保留哪个版本')
        return false
      }
      baseRevRef.current = res.paper.rev
      setDirty(false)
      setConflict(null)
      return true
    } finally {
      setSaving(false)
    }
  }

  const requestClose = async (): Promise<void> => {
    if (conflict) {
      const choice = await window.ideas.confirm({
        type: 'warning',
        message: '论文笔记在外部被修改过，要保留哪个版本？',
        buttons: ['用我的版本覆盖', '放弃我的修改', '取消'],
        defaultId: 2,
        cancelId: 2
      })
      if (choice === 0 && (await commitSave(true))) onClose()
      else if (choice === 1) onClose()
      return
    }
    if (dirtyRef.current && !(await commitSave(false))) return
    onClose()
  }

  const latestRef = useRef({ requestClose, commitSave, onToast, saving })
  latestRef.current = { requestClose, commitSave, onToast, saving }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void latestRef.current.requestClose()
      } else if (e.metaKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (dirtyRef.current && !latestRef.current.saving) {
          void latestRef.current.commitSave(false).then((ok) => ok && latestRef.current.onToast('论文笔记已保存'))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const meta = [paper.venue, paper.year, paper.arxiv ? `arXiv:${paper.arxiv}` : ''].filter(Boolean).join(' · ')

  return (
    <div className="sheet-backdrop" onClick={() => void requestClose()}>
      <div className="sheet-panel minimal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          {paper.thumbPath && <img className="paper-thumb-lg" src={window.ideas.fileUrl(paper.thumbPath)} alt="" />}
          <div className="min-w-0" style={{ flex: 1 }}>
            <div className="m-row-sub">{meta}</div>
            <h2 style={{ margin: '6px 0 2px', fontSize: 16.5, lineHeight: 1.4 }}>{paper.titleZh || paper.title}</h2>
            {paper.titleZh && <div className="muted-text">{paper.title}</div>}
            {paper.authors.length > 0 && (
              <div className="muted-text paper-authors" title={paper.authors.join(', ')}>
                {paper.authors.slice(0, 6).join(', ')}
                {paper.authors.length > 6 ? ' 等' : ''}
              </div>
            )}
          </div>
          <button className="icon-btn" onClick={() => void requestClose()} title="保存并关闭 (Esc)">
            <X size={16} />
          </button>
        </div>

        <div className="sheet-action-bar">
          <div className="segmented-control" style={{ marginRight: 'auto' }}>
            <button className={`seg-btn ${tab === 'notes' ? 'active' : ''}`} onClick={() => setTab('notes')}>
              Idea 笔记
            </button>
            <button className={`seg-btn ${tab === 'guide' ? 'active' : ''}`} onClick={() => setTab('guide')}>
              {paper.hasShioriSummary ? 'Shiori 导读' : '摘要'}
            </button>
          </div>

          {onTurnIntoProject && (
            <button
              className="btn btn-primary btn-xs"
              onClick={async () => {
                if (dirtyRef.current && !(await commitSave(false))) return
                onClose()
                onTurnIntoProject(paper)
              }}
            >
              <BookOpen size={12} /> 立项进画布
            </button>
          )}
          <button
            className="btn btn-ghost btn-xs"
            onClick={async () => {
              const md = [
                `# ${paper.title}${paper.titleZh ? `（${paper.titleZh}）` : ''}`,
                meta ? `- 来源：${meta}` : '',
                ideaDraft.coreProblem ? `- Core Problem: ${ideaDraft.coreProblem}` : '',
                ideaDraft.keyMechanism ? `- Core Idea: ${ideaDraft.keyMechanism}` : '',
                ideaDraft.limitations ? `- Limitations / Gap: ${ideaDraft.limitations}` : '',
                ideaDraft.reusableComponents ? `- Reusable: ${ideaDraft.reusableComponents}` : '',
                notesDraft.trim() ? `\n${notesDraft.trim()}` : ''
              ]
                .filter(Boolean)
                .join('\n')
              await window.ideas.copyText(md)
              onToast('已复制论文笔记给 AI')
            }}
            title="复制给 AI"
          >
            <Copy size={12} />
          </button>
          {paper.pdfPath && (
            <button
              className="btn btn-ghost btn-xs"
              onClick={() => window.ideas.openPath(paper.pdfPath!).catch((err) => onToast(errMsg(err)))}
              title="打开 PDF"
            >
              <ExternalLink size={12} />
            </button>
          )}
          {(paper.vaultFilePath || paper.shioriDir) && (
            <button
              className="btn btn-ghost btn-xs"
              onClick={() => window.ideas.showInFolder(paper.vaultFilePath || paper.shioriDir!).catch(() => undefined)}
              title="在 Finder 中显示"
            >
              <FolderOpen size={12} />
            </button>
          )}
        </div>

        {conflict && (
          <div className="conflict-banner">
            <AlertTriangle size={13} />
            <span>这篇笔记刚在外部被修改，你的改动尚未保存。</span>
            <button className="btn btn-ghost btn-xs" onClick={() => conflict && resetFrom(conflict)}>
              载入外部版本
            </button>
            <button className="btn btn-secondary btn-xs" onClick={() => void commitSave(true)}>
              用我的版本覆盖
            </button>
          </div>
        )}

        <div className="sheet-scroll">
          {tab === 'notes' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {IDEA_FIELDS.map((f) => (
                <div key={f.key} className="field-group">
                  <label>{f.label}</label>
                  <textarea
                    rows={f.key === 'keyMechanism' || f.key === 'limitations' ? 3 : 2}
                    placeholder={f.placeholder}
                    value={ideaDraft[f.key]}
                    onChange={(e) => {
                      const v = e.target.value
                      setIdeaDraft((prev) => ({ ...prev, [f.key]: v }))
                      setDirty(true)
                    }}
                  />
                </div>
              ))}

              <div className="field-group">
                <label>标签（逗号分隔）</label>
                <input
                  type="text"
                  value={tagsDraft}
                  placeholder="VLA, Diffusion Policy, Tactile"
                  onChange={(e) => {
                    setTagsDraft(e.target.value)
                    setDirty(true)
                  }}
                />
              </div>

              <div className="field-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label>完整 Markdown 笔记（支持 KaTeX 公式）</label>
                  <button className="btn btn-ghost btn-xs" onClick={() => setPreviewNotes((v) => !v)}>
                    {previewNotes ? '编辑' : '预览'}
                  </button>
                </div>
                {previewNotes ? (
                  <div
                    className="markdown-preview paper-notes-preview"
                    data-base-dir={vaultPapersDir}
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(notesDraft || '*暂无笔记*', vaultPapersDir) }}
                  />
                ) : (
                  <textarea
                    rows={10}
                    placeholder="记录细节推导、可复用模块或和 Agent 的讨论..."
                    value={notesDraft}
                    onChange={(e) => {
                      setNotesDraft(e.target.value)
                      setDirty(true)
                    }}
                  />
                )}
              </div>
            </div>
          ) : paper.hasShioriSummary ? (
            summary === undefined ? (
              <div className="muted-text">加载导读...</div>
            ) : summary ? (
              <div
                className="markdown-preview"
                data-base-dir={paper.shioriDir}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(summary, paper.shioriDir) }}
              />
            ) : (
              <div className="muted-text">导读读取失败。</div>
            )
          ) : paper.abstract ? (
            <p className="muted-text" style={{ lineHeight: 1.75, fontSize: 13.5, userSelect: 'text' }}>
              {paper.abstract}
            </p>
          ) : (
            <div className="muted-text">暂无摘要。</div>
          )}
        </div>

        {tab === 'notes' && (
          <div className="zen-editor-footer">
            <span className="muted-text">{dirty ? '有未保存更改 (⌘S)' : '已同步到本地 Markdown'}</span>
            <button
              className="btn btn-primary btn-xs"
              disabled={!dirty || saving}
              onClick={() => void commitSave(false).then((ok) => ok && onToast('论文笔记已保存'))}
            >
              <Check size={12} /> {saving ? '保存中...' : '保存'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
