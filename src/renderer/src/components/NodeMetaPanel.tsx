import React, { useState } from 'react'
import { ChevronDown, ChevronRight, ExternalLink, FileText, GitBranch, Paperclip, Plus, Trash2, Video, X } from 'lucide-react'
import type { MediaAttachment, MetricEntry, ResearchNode } from '../../../shared/types'
import { errMsg, fileBytes, hasFiles, imageExt, isImageFile, isVideoFile, extOf } from '../lib/files'

interface NodeMetaPanelProps {
  draft: ResearchNode
  projectDir: string
  onChange: (patch: Partial<ResearchNode>) => void
  onToast: (msg: string) => void
}

export function mediaUrl(projectDir: string, path: string): string {
  if (/^https?:/i.test(path)) return path
  const abs = path.startsWith('/') ? path : `${projectDir.replace(/\/+$/, '')}/${path}`
  return window.ideas.fileUrl(abs)
}

function mediaAbsPath(projectDir: string, path: string): string {
  return path.startsWith('/') ? path : `${projectDir.replace(/\/+$/, '')}/${path}`
}

/** Metrics, "why we dropped it", run link and attachments — the experiment record of a node. */
export const NodeMetaPanel: React.FC<NodeMetaPanelProps> = ({ draft, projectDir, onChange, onToast }) => {
  const hasMeta = draft.metrics.length > 0 || draft.media.length > 0 || Boolean(draft.failureReason || draft.wandbUrl)
  const [open, setOpen] = useState(hasMeta || draft.status === 'abandoned' || draft.status === 'paused')
  const [dragOver, setDragOver] = useState(false)
  const deadEnd = draft.status === 'abandoned' || draft.status === 'paused'

  const setMetric = (i: number, patch: Partial<MetricEntry>): void => {
    onChange({ metrics: draft.metrics.map((m, idx) => (idx === i ? { ...m, ...patch } : m)) })
  }

  const addMedia = (items: MediaAttachment[]): void => {
    if (items.length > 0) onChange({ media: [...draft.media, ...items] })
  }

  const pickMedia = async (): Promise<void> => {
    try {
      const m = await window.ideas.pickMediaAsset(draft.projectId)
      if (m) {
        addMedia([m])
        onToast(`已复制到 ${m.path}`)
      }
    } catch (err) {
      onToast(errMsg(err, '添加附件失败'))
    }
  }

  const onDrop = async (e: React.DragEvent): Promise<void> => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    const added: MediaAttachment[] = []
    for (const f of Array.from(e.dataTransfer.files)) {
      try {
        const kind: MediaAttachment['kind'] = isImageFile(f) ? 'image' : isVideoFile(f) ? 'video' : 'link'
        const rel = await window.ideas.saveProjectAsset(draft.projectId, await fileBytes(f), kind === 'image' ? imageExt(f) : extOf(f.name) || 'bin', f.name)
        added.push({ label: f.name, path: rel, kind })
      } catch (err) {
        onToast(errMsg(err, `无法添加 ${f.name}`))
      }
    }
    addMedia(added)
  }

  const summary = [
    draft.metrics.length ? `${draft.metrics.length} 个指标` : '',
    draft.media.length ? `${draft.media.length} 个附件` : '',
    draft.failureReason ? '有放弃原因' : '',
    draft.wandbUrl ? 'Run 链接' : ''
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      className={`node-meta ${dragOver ? 'is-drop' : ''}`}
      onDragOver={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <button type="button" className="node-meta-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span>实验记录</span>
        <span className="node-meta-summary">{summary || '指标 · 放弃原因 · Run 链接 · 附件'}</span>
      </button>

      {open && (
        <div className="node-meta-body">
          <div className="node-meta-row">
            <label>核心指标</label>
            <div className="metric-editor">
              {draft.metrics.map((m, i) => (
                <div key={i} className="metric-editor-row">
                  <input placeholder="指标名 (Success Rate)" value={m.key} onChange={(e) => setMetric(i, { key: e.target.value })} />
                  <input placeholder="数值 (76.5%)" value={m.value} onChange={(e) => setMetric(i, { value: e.target.value })} />
                  <input
                    className="metric-delta-input"
                    placeholder="变化 (+8.5%)"
                    value={m.delta ?? ''}
                    onChange={(e) => setMetric(i, { delta: e.target.value || undefined })}
                  />
                  <button
                    type="button"
                    className="icon-btn tiny"
                    title="删除指标"
                    onClick={() => onChange({ metrics: draft.metrics.filter((_, idx) => idx !== i) })}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => onChange({ metrics: [...draft.metrics, { key: '', value: '' }] })}>
                <Plus size={12} /> 添加指标
              </button>
            </div>
          </div>

          <div className={`node-meta-row ${deadEnd ? 'is-emphasis' : ''}`}>
            <label>放弃 / 暂停原因</label>
            <textarea
              rows={2}
              value={draft.failureReason ?? ''}
              placeholder="为什么这条路走不通？「复制给 AI」时会附上，避免模型再次建议同样的方案"
              onChange={(e) => onChange({ failureReason: e.target.value || undefined })}
            />
          </div>

          <div className="node-meta-row">
            <label>Run 链接</label>
            <div className="inline-form">
              <input
                type="url"
                value={draft.wandbUrl ?? ''}
                placeholder="https://wandb.ai/…  或 TensorBoard / MLflow 链接"
                onChange={(e) => onChange({ wandbUrl: e.target.value || undefined })}
              />
              {draft.wandbUrl && /^https?:\/\//i.test(draft.wandbUrl) && (
                <button type="button" className="icon-btn" title="在浏览器打开" onClick={() => window.ideas.openExternal(draft.wandbUrl!)}>
                  <ExternalLink size={13} />
                </button>
              )}
            </div>
          </div>

          <div className="node-meta-row">
            <label>附件</label>
            <div className="media-grid">
              {draft.media.map((m, i) => (
                <div key={`${m.path}-${i}`} className={`media-item kind-${m.kind}`} title={m.path}>
                  {m.kind === 'image' ? (
                    <img src={mediaUrl(projectDir, m.path)} alt={m.label} loading="lazy" />
                  ) : m.kind === 'video' ? (
                    <video src={mediaUrl(projectDir, m.path)} controls preload="metadata" />
                  ) : (
                    <button
                      type="button"
                      className="media-link"
                      onClick={() =>
                        /^https?:/i.test(m.path)
                          ? window.ideas.openExternal(m.path)
                          : window.ideas.openPath(mediaAbsPath(projectDir, m.path)).catch((err) => onToast(errMsg(err)))
                      }
                    >
                      <FileText size={16} />
                    </button>
                  )}
                  <div className="media-caption">
                    {m.kind === 'video' ? <Video size={10} /> : <Paperclip size={10} />}
                    <span className="truncate">{m.label || m.path.split('/').pop()}</span>
                    <button
                      type="button"
                      className="icon-btn tiny"
                      title="移除附件（文件保留在 assets/）"
                      onClick={() => onChange({ media: draft.media.filter((_, idx) => idx !== i) })}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
              <button type="button" className="media-add" onClick={pickMedia} title="选择文件，或直接把图片 / 视频拖到这里">
                <Plus size={16} />
                <span>添加或拖入</span>
              </button>
            </div>
          </div>

          {(draft.gitCommit || draft.gitBranch) && (
            <div className="node-meta-row">
              <label>代码锚点</label>
              <div className="inline-form">
                <span className="git-anchor-pill">
                  <GitBranch size={11} />
                  {draft.gitBranch || '—'}
                  {draft.gitCommit && <span className="mono-meta">@{draft.gitCommit.slice(0, 10)}</span>}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => onChange({ gitCommit: undefined, gitBranch: undefined })}
                >
                  解绑
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
