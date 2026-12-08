import React, { useEffect, useRef, useState } from 'react'
import { Check, Copy, FolderOpen, GitFork, Trash2, X } from 'lucide-react'
import type { NodeStatus, ResearchNode } from '../../../shared/types'
import { renderMarkdown } from '../lib/markdown'

interface CardEditorModalProps {
  node: ResearchNode
  projectDir: string
  onSave: (node: ResearchNode) => Promise<void>
  onDelete: (nodeId: string) => Promise<void>
  onFork: (node: ResearchNode) => Promise<void>
  onCopyBranchContext: (nodeId: string) => Promise<void>
  onClose: () => void
  onToast: (msg: string) => void
}

type LightColor = 'green' | 'blue' | 'red'

function nodeStatusToLight(status: NodeStatus): LightColor {
  if (status === 'promising' || status === 'merged') return 'green'
  if (status === 'abandoned' || status === 'paused') return 'red'
  return 'blue'
}

const LIGHT_TO_NODE_STATUS: Record<LightColor, NodeStatus> = {
  green: 'promising',
  blue: 'active',
  red: 'abandoned'
}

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
  const [draft, setDraft] = useState<ResearchNode>({ ...node })
  const [dirty, setDirty] = useState(false)
  const [viewMode, setViewMode] = useState<'edit' | 'split' | 'preview'>('edit')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setDraft({ ...node })
    setDirty(false)
  }, [node.id, node.updatedAt])

  const commitSave = async (override?: ResearchNode) => {
    const target = override || draft
    await onSave(target)
    setDirty(false)
  }

  const handleClose = async () => {
    try {
      if (dirty) {
        await commitSave()
      }
    } catch (err) {
      onToast(err instanceof Error ? `保存失败：${err.message}` : '保存失败')
    } finally {
      onClose()
    }
  }

  const latestRef = useRef({ handleClose, commitSave, onToast })
  latestRef.current = { handleClose, commitSave, onToast }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        latestRef.current.handleClose()
      } else if (e.metaKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        latestRef.current
          .commitSave()
          .then(() => latestRef.current.onToast('已保存'))
          .catch((err) =>
            latestRef.current.onToast(err instanceof Error ? `保存失败：${err.message}` : '保存失败')
          )
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const patch = (p: Partial<ResearchNode>) => {
    setDraft((prev) => ({ ...prev, ...p }))
    setDirty(true)
  }

  // Support pasting screenshots directly (⌘V) into project/assets/
  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || [])
    const imgItem = items.find((it) => it.type.startsWith('image/'))
    if (!imgItem) return
    const file = imgItem.getAsFile()
    if (!file) return
    e.preventDefault()

    try {
      const buf = new Uint8Array(await file.arrayBuffer())
      const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
      const relAssetPath = await window.ideas.saveProjectImageAsset(draft.projectId, buf, ext)
      const mdImg = `![](${relAssetPath})`

      const el = textareaRef.current
      if (el) {
        const start = el.selectionStart ?? draft.body.length
        const end = el.selectionEnd ?? start
        const nextBody = draft.body.slice(0, start) + mdImg + draft.body.slice(end)
        patch({ body: nextBody })
        requestAnimationFrame(() => {
          el.focus()
          el.setSelectionRange(start + mdImg.length, start + mdImg.length)
        })
      } else {
        patch({ body: `${draft.body}\n${mdImg}` })
      }
      onToast(`已粘贴图片到 ${relAssetPath}`)
    } catch (err) {
      onToast(err instanceof Error ? `粘贴图片失败：${err.message}` : '粘贴图片失败')
    }
  }

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="zen-editor-sheet" onClick={(e) => e.stopPropagation()}>
        {/* Quiet Single-Line Top Bar */}
        <div className="zen-editor-header">
          <div className="zen-editor-left">
            <div className="signal-lights">
              {(['green', 'blue', 'red'] as LightColor[]).map((color) => (
                <button
                  key={color}
                  className={`signal-dot light-${color} ${nodeStatusToLight(draft.status) === color ? 'active' : ''}`}
                  onClick={() => patch({ status: LIGHT_TO_NODE_STATUS[color] })}
                  title={color === 'green' ? '绿灯' : color === 'blue' ? '蓝灯' : '红灯'}
                />
              ))}
            </div>
            <div className="segmented-control">
              {(
                [
                  ['edit', '编辑'],
                  ['split', '双栏'],
                  ['preview', '预览']
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  className={`seg-btn ${viewMode === m ? 'active' : ''}`}
                  onClick={() => setViewMode(m)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="zen-editor-actions">
            <button
              className="btn btn-primary btn-xs"
              onClick={() => onCopyBranchContext(draft.id)}
            >
              <Copy size={12} /> 复制分支给 AI
            </button>
            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                try {
                  if (dirty) await commitSave()
                } finally {
                  onClose()
                }
                await onFork(draft)
              }}
              title="从此节点分叉"
            >
              <GitFork size={12} /> 分叉
            </button>
            <button
              className="icon-btn"
              onClick={() => window.ideas.showInFolder(draft.filePath)}
              title="在 Finder 中显示 .md 文件"
            >
              <FolderOpen size={13} />
            </button>
            <button
              className="icon-btn danger-text"
              onClick={async () => {
                onClose()
                await onDelete(draft.id)
              }}
              title="删除节点（可 ⌘Z 撤销）"
            >
              <Trash2 size={13} />
            </button>
            <button className="icon-btn" onClick={handleClose} title="保存并关闭 (Esc)">
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Pure Single-Column Writing Surface */}
        <div className="zen-editor-body">
          <input
            className="zen-title-input"
            type="text"
            autoFocus
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="节点标题..."
          />

          <div className={`zen-md-panes mode-${viewMode}`}>
            {(viewMode === 'edit' || viewMode === 'split') && (
              <textarea
                ref={textareaRef}
                className="zen-md-textarea"
                value={draft.body}
                onChange={(e) => patch({ body: e.target.value })}
                onPaste={handlePaste}
                placeholder="写下假设、与 LLM Agent 的推演要点、实验结果或公式（支持 Markdown、$LaTeX$ 与直接 ⌘V 粘贴截图）..."
              />
            )}
            {(viewMode === 'preview' || viewMode === 'split') && (
              <div
                className="markdown-preview zen-md-preview"
                dangerouslySetInnerHTML={{
                  __html: renderMarkdown(draft.body || '*暂无内容*', projectDir)
                }}
              />
            )}
          </div>
        </div>

        {/* Subtle Footer */}
        <div className="zen-editor-footer">
          <span className="mono-meta">{draft.id}.md</span>
          <button
            className="btn btn-ghost btn-xs"
            onClick={() => commitSave().then(() => onToast('已保存'))}
            disabled={!dirty}
          >
            <Check size={12} /> {dirty ? '保存 (⌘S)' : '已同步'}
          </button>
        </div>
      </div>
    </div>
  )
}
