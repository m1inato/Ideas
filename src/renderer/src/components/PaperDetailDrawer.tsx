import React, { useEffect, useRef, useState } from 'react'
import { BookOpen, Check, Copy, ExternalLink, FolderOpen, X } from 'lucide-react'
import type { PaperIdeaFields, PaperRecord } from '../../../shared/types'
import { renderMarkdown } from '../lib/markdown'

interface PaperDetailDrawerProps {
  paper: PaperRecord
  onSavePaperIdea: (
    paper: PaperRecord,
    patch: { tags: string[]; idea: PaperIdeaFields; notesBody: string }
  ) => Promise<void>
  onTurnIntoProject?: (paper: PaperRecord) => void
  onClose: () => void
  onToast: (msg: string) => void
}

export const PaperDetailDrawer: React.FC<PaperDetailDrawerProps> = ({
  paper,
  onSavePaperIdea,
  onTurnIntoProject,
  onClose,
  onToast
}) => {
  const [tab, setTab] = useState<'notes' | 'guide'>(paper.shioriSummary ? 'notes' : 'notes')
  const [ideaDraft, setIdeaDraft] = useState<PaperIdeaFields>({ ...paper.idea })
  const [notesDraft, setNotesDraft] = useState(paper.notesBody || '')
  const [previewNotes, setPreviewNotes] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setIdeaDraft({ ...paper.idea })
    setNotesDraft(paper.notesBody || '')
    setDirty(false)
  }, [paper.id, paper.updatedAt])

  const commitSave = async () => {
    setSaving(true)
    try {
      await onSavePaperIdea(paper, {
        tags: paper.tags,
        idea: ideaDraft,
        notesBody: notesDraft
      })
      setDirty(false)
    } finally {
      setSaving(false)
    }
  }

  const handleClose = async () => {
    try {
      if (dirty) await commitSave()
    } catch (err) {
      onToast(err instanceof Error ? `保存失败：${err.message}` : '保存失败')
    } finally {
      onClose()
    }
  }

  const latestRef = useRef({ dirty, saving, commitSave, handleClose, onToast })
  latestRef.current = { dirty, saving, commitSave, handleClose, onToast }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        latestRef.current.handleClose()
      } else if (e.metaKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (latestRef.current.dirty && !latestRef.current.saving) {
          latestRef.current.commitSave().then(() => latestRef.current.onToast('论文笔记已保存'))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="sheet-backdrop" onClick={handleClose}>
      <div className="sheet-panel minimal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div className="min-w-0">
            <div className="m-row-sub">
              {[paper.venue, paper.year, paper.arxiv ? `arXiv:${paper.arxiv}` : '']
                .filter(Boolean)
                .join(' · ')}
            </div>
            <h2 style={{ margin: '6px 0 2px', fontSize: 16.5, lineHeight: 1.4 }}>
              {paper.titleZh || paper.title}
            </h2>
            {paper.titleZh && <div className="muted-text">{paper.title}</div>}
          </div>
          <button className="icon-btn" onClick={handleClose} title="保存并关闭 (Esc)">
            <X size={16} />
          </button>
        </div>

        <div className="sheet-action-bar">
          <div className="segmented-control" style={{ marginRight: 'auto' }}>
            <button
              className={`seg-btn ${tab === 'notes' ? 'active' : ''}`}
              onClick={() => setTab('notes')}
            >
              Idea 笔记
            </button>
            <button
              className={`seg-btn ${tab === 'guide' ? 'active' : ''}`}
              onClick={() => setTab('guide')}
            >
              {paper.shioriSummary ? 'Shiori 导读' : '摘要'}
            </button>
          </div>

          {onTurnIntoProject && (
            <button
              className="btn btn-primary btn-xs"
              onClick={async () => {
                if (dirty) await commitSave()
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
              onClick={() => window.ideas.openPath(paper.pdfPath!)}
              title="打开 PDF"
            >
              <ExternalLink size={12} />
            </button>
          )}
          {(paper.vaultFilePath || paper.shioriDir) && (
            <button
              className="btn btn-ghost btn-xs"
              onClick={() => window.ideas.showInFolder(paper.vaultFilePath || paper.shioriDir!)}
              title="在 Finder 中显示"
            >
              <FolderOpen size={12} />
            </button>
          )}
        </div>

        <div className="sheet-scroll">
          {tab === 'notes' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="field-group">
                <label>Core Idea / 核心思路</label>
                <textarea
                  rows={3}
                  placeholder="核心方法、架构或机制改动..."
                  value={ideaDraft.keyMechanism}
                  onChange={(e) => {
                    setIdeaDraft((prev) => ({ ...prev, keyMechanism: e.target.value }))
                    setDirty(true)
                  }}
                />
              </div>

              <div className="field-group">
                <label>Limitations / Gap（局限与切入点）</label>
                <textarea
                  rows={3}
                  placeholder="方法假设、失效场景或未解决的问题..."
                  value={ideaDraft.limitations}
                  onChange={(e) => {
                    setIdeaDraft((prev) => ({ ...prev, limitations: e.target.value }))
                    setDirty(true)
                  }}
                />
              </div>

              <div className="field-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label>完整 Markdown 笔记（支持 KaTeX 公式）</label>
                  <button
                    className="btn btn-ghost btn-xs"
                    onClick={() => setPreviewNotes((v) => !v)}
                  >
                    {previewNotes ? '编辑' : '预览'}
                  </button>
                </div>
                {previewNotes ? (
                  <div
                    className="markdown-preview"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid hsl(var(--border))',
                      background: 'hsl(var(--card))'
                    }}
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdown(notesDraft || '*暂无笔记*')
                    }}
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
          ) : paper.shioriSummary ? (
            <div
              className="markdown-preview"
              dangerouslySetInnerHTML={{
                __html: renderMarkdown(paper.shioriSummary, paper.shioriDir)
              }}
            />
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
              onClick={() => commitSave().then(() => onToast('论文笔记已保存'))}
            >
              <Check size={12} /> {saving ? '保存中...' : '保存'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
