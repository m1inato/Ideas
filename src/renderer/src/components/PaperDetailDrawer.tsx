import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, Check, Copy, ExternalLink, FolderOpen, X } from 'lucide-react'
import type { PaperIdeaFields, PaperRecord, SavePaperIdeaInput, SavePaperResult } from '../../../shared/types'
import { errMsg } from '../lib/files'
import { renderMarkdown } from '../lib/markdown'

interface PaperDetailDrawerProps {
  paper: PaperRecord
  vaultPapersDir: string
  onSave: (input: SavePaperIdeaInput, baseRev: string) => Promise<SavePaperResult | null>
  onTurnIntoProject?: (paper: PaperRecord) => void
  onClose: () => void
  onToast: (msg: string) => void
}

const IDEA_FIELDS: { key: keyof PaperIdeaFields; label: string; placeholder: string }[] = [
  { key: 'coreProblem', label: '研究问题', placeholder: '论文针对的核心问题、场景或瓶颈...' },
  { key: 'keyMechanism', label: '方法', placeholder: '核心方法、架构或机制改动...' },
  { key: 'limitations', label: '局限', placeholder: '方法假设、失效场景或未解决的问题...' },
  { key: 'reusableComponents', label: '可复用模块', placeholder: '可以直接拿来用的模块、数据、训练技巧...' }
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
  const editVersion = useRef(0)
  const savedPaper = useRef(paper)
  const markDirty = () => {
    editVersion.current++
    setDirty(true)
  }
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  const resetFrom = (p: PaperRecord): void => {
    savedPaper.current = p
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
    if (paper.rev === baseRevRef.current) { savedPaper.current = paper; return }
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

  const commitSave = async (closeOnConflict = false): Promise<boolean> => {
    if (saving) return false
    const submitted = editVersion.current
    setSaving(true)
    try {
      const res = await onSave(buildInput(), baseRevRef.current)
      if (!res) return false
      if (!res.ok) {
        onToast('论文笔记已变化。候选稿保存在 ' + res.candidate)
        if (submitted !== editVersion.current) {
          setConflict(res.current)
          return false
        }
        resetFrom(res.current)
        if (closeOnConflict) onClose()
        else await window.ideas.showInFolder(res.candidate).catch(() => undefined)
        return false
      }
      savedPaper.current = res.paper
      baseRevRef.current = res.paper.rev
      setConflict((prev) => prev?.rev === res.paper.rev ? null : prev)
      if (submitted !== editVersion.current) return false
      dirtyRef.current = false
      setDirty(false)
      return true
    } finally {
      setSaving(false)
    }
  }

  const requestClose = async (): Promise<void> => {
    if (saving || (dirtyRef.current && !(await commitSave(true)))) return
    onClose()
  }

  const latestRef = useRef({ requestClose, commitSave, onToast, saving })
  latestRef.current = { requestClose, commitSave, onToast, saving }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        void latestRef.current.requestClose()
      } else if (e.metaKey && !e.altKey && !e.ctrlKey && e.code === 'KeyS') {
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
            {paper.titleZh && paper.titleZh !== paper.title && <div className="muted-text">{paper.title}</div>}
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
                if (saving || (dirtyRef.current && !(await commitSave(false)))) return
                onClose()
                onTurnIntoProject(savedPaper.current)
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
            <span>论文笔记有新稿，关闭时另存你的候选稿。</span>
            <button className="btn btn-secondary btn-xs" onClick={() => void commitSave()}>
              定位候选稿，载入新稿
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
                    title={f.placeholder}
                    value={ideaDraft[f.key]}
                    onChange={(e) => {
                      const v = e.target.value
                      setIdeaDraft((prev) => ({ ...prev, [f.key]: v }))
                      markDirty()
                    }}
                  />
                </div>
              ))}

              <div className="field-group">
                <label>标签</label>
                <input
                  type="text"
                  value={tagsDraft}
                  title="逗号分隔"
                  onChange={(e) => {
                    setTagsDraft(e.target.value)
                    markDirty()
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
                    aria-label="论文笔记"
                    value={notesDraft}
                    onChange={(e) => {
                      setNotesDraft(e.target.value)
                      markDirty()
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

        {tab === 'notes' && dirty && (
          <div className="zen-editor-footer">

            <button
              className="btn btn-primary btn-xs"
              title="保存 (⌘S)" disabled={saving}
              onClick={() => void commitSave(false).then((ok) => ok && onToast('论文笔记已保存'))}
            >
              <Check size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
