import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, FolderOpen, GitFork, Trash2, X } from 'lucide-react'
import { NODE_STATUSES } from '../../../shared/status'
import type { NodeType, ResearchNode, SaveNodeResult } from '../../../shared/types'
import { errMsg, fileBytes, hasFiles, imageExt, isImageFile } from '../lib/files'
import { renderMarkdown } from '../lib/markdown'
import { NodeMetaPanel } from './NodeMetaPanel'
import { StatusMenu } from './StatusMenu'

interface CardEditorModalProps {
  /** Live node from the project state — updates when the file changes on disk */
  node: ResearchNode
  projectDir: string
  onSave: (draft: ResearchNode, baseRev: string, force: boolean) => Promise<SaveNodeResult | null>
  onDelete: (nodeId: string) => Promise<void>
  onFork: (node: ResearchNode) => Promise<void>
  onCopyBranchContext: (nodeId: string) => Promise<void>
  onClose: () => void
  onToast: (msg: string) => void
}

const NODE_TYPES: [NodeType, string][] = [
  ['hypothesis', '假设'],
  ['experiment', '实验'],
  ['discussion', '讨论'],
  ['milestone', '里程碑']
]

export const CardEditorModal: React.FC<CardEditorModalProps> = ({
  node,
  projectDir,
  onSave,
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
  const [viewMode, setViewMode] = useState<'edit' | 'split' | 'preview'>('edit')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Refs mirror state so async callbacks always see the latest values
  const draftRef = useRef(draft)
  draftRef.current = draft
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const baseRevRef = useRef(node.rev)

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

  const commitSave = async (force = false): Promise<boolean> => {
    setSaving(true)
    try {
      const res = await onSave(draftRef.current, baseRevRef.current, force)
      if (!res) return false
      if (!res.ok) {
        setConflict(res.current)
        onToast('此节点已在外部被修改，未保存——请选择保留哪个版本')
        return false
      }
      const saved = res.project.nodes.find((n) => n.id === draftRef.current.id)
      if (saved) baseRevRef.current = saved.rev
      setDirty(false)
      setConflict(null)
      return true
    } finally {
      setSaving(false)
    }
  }

  const loadExternal = (): void => {
    if (!conflict) return
    setDraft(structuredClone(conflict))
    baseRevRef.current = conflict.rev
    setDirty(false)
    setConflict(null)
  }

  const requestClose = async (): Promise<void> => {
    if (conflict) {
      const choice = await window.ideas.confirm({
        type: 'warning',
        message: '这个节点在外部被修改过，要保留哪个版本？',
        detail: '「用我的版本覆盖」会替换外部改动；「放弃我的修改」保留磁盘上的版本。',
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

  const latestRef = useRef({ requestClose, commitSave, onToast })
  latestRef.current = { requestClose, commitSave, onToast }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void latestRef.current.requestClose()
      } else if (e.metaKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void latestRef.current.commitSave(false).then((ok) => ok && latestRef.current.onToast('已保存'))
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

  return (
    <div className="modal-backdrop" onClick={() => void requestClose()}>
      <div className="zen-editor-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="zen-editor-header">
          <div className="zen-editor-left">
            <StatusMenu value={draft.status} options={NODE_STATUSES} onChange={(status) => patch({ status })} />
            <select
              className="node-type-select"
              value={draft.type}
              onChange={(e) => patch({ type: e.target.value as NodeType })}
              title="节点类型"
            >
              {NODE_TYPES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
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
            <button className="btn btn-primary btn-xs" onClick={() => onCopyBranchContext(draft.id)}>
              <Copy size={12} /> 复制分支给 AI
            </button>
            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                if (dirtyRef.current && !(await commitSave(false))) return
                onClose()
                await onFork(draftRef.current)
              }}
              title="从此节点分叉"
            >
              <GitFork size={12} /> 分叉
            </button>
            <button className="icon-btn" onClick={() => window.ideas.showInFolder(draft.filePath).catch(() => undefined)} title="在 Finder 中显示 .md 文件">
              <FolderOpen size={13} />
            </button>
            <button
              className="icon-btn danger-text"
              onClick={async () => {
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
            <span>这个节点刚在外部（VS Code / Agent）被修改，你的改动尚未保存。</span>
            <button className="btn btn-ghost btn-xs" onClick={loadExternal}>
              载入外部版本
            </button>
            <button className="btn btn-secondary btn-xs" onClick={() => void commitSave(true)}>
              用我的版本覆盖
            </button>
          </div>
        )}

        <div className="zen-editor-body">
          <input
            className="zen-title-input"
            type="text"
            autoFocus
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="节点标题..."
          />

          <NodeMetaPanel draft={draft} projectDir={projectDir} onChange={patch} onToast={onToast} />

          <div className={`zen-md-panes mode-${viewMode}`}>
            {(viewMode === 'edit' || viewMode === 'split') && (
              <textarea
                ref={textareaRef}
                className="zen-md-textarea"
                value={draft.body}
                onChange={(e) => patch({ body: e.target.value })}
                onPaste={handlePaste}
                onDragOver={(e) => {
                  if (!hasFiles(e)) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'copy'
                }}
                onDrop={handleDrop}
                placeholder="写下假设、与 LLM Agent 的推演要点、实验结果或公式（支持 Markdown、$LaTeX$，可直接 ⌘V 粘贴或拖入截图）..."
              />
            )}
            {(viewMode === 'preview' || viewMode === 'split') && (
              <div
                className="markdown-preview zen-md-preview"
                data-base-dir={projectDir}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(draft.body || '*暂无内容*', projectDir) }}
              />
            )}
          </div>
        </div>

        <div className="zen-editor-footer">
          <span className="mono-meta">{draft.id}.md</span>
          <button className="btn btn-ghost btn-xs" onClick={() => void commitSave(false).then((ok) => ok && onToast('已保存'))} disabled={!dirty || saving}>
            <Check size={12} /> {saving ? '保存中...' : dirty ? '保存 (⌘S)' : '已同步'}
          </button>
        </div>
      </div>
    </div>
  )
}
