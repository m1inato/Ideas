import React, { useEffect, useState } from 'react'
import { ClipboardCopy, FolderOpen, RotateCcw, Save, Terminal, X } from 'lucide-react'
import type { AgentDocKey, AgentDocsState } from '../../../shared/types'
import { errMsg } from '../lib/files'
import { renderMarkdown } from '../lib/markdown'

interface AgentConfigModalProps {
  initialTab?: 'skill' | 'research' | 'cli'
  onClose: () => void
  onToast: (msg: string) => void
}

export const AgentConfigModal: React.FC<AgentConfigModalProps> = ({
  initialTab = 'skill',
  onClose,
  onToast
}) => {
  const [tab, setTab] = useState<'skill' | 'research' | 'cli'>(initialTab)
  const [docs, setDocs] = useState<AgentDocsState | null>(null)
  const [draftSkill, setDraftSkill] = useState('')
  const [draftResearch, setDraftResearch] = useState('')
  const [previewMode, setPreviewMode] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    window.ideas
      .getAgentDocs()
      .then((res) => {
        if (cancelled) return
        setDocs(res)
        setDraftSkill(res.skill)
        setDraftResearch(res.research)
      })
      .catch((err) => !cancelled && onToast(errMsg(err, '读取 SKILL 与 CLI 信息失败')))
    return () => {
      cancelled = true
    }
  }, [onToast])

  const isDirtySkill = Boolean(docs && draftSkill !== docs.skill)
  const isDirtyResearch = Boolean(docs && draftResearch !== docs.research)
  const currentDirty = tab === 'skill' ? isDirtySkill : tab === 'research' ? isDirtyResearch : false
  const currentCustomized =
    tab === 'skill' ? Boolean(docs?.skillCustomized) : tab === 'research' ? Boolean(docs?.researchCustomized) : false

  const handleSave = async (): Promise<void> => {
    if (!docs || saving || tab === 'cli') return
    const key: AgentDocKey = tab
    const content = key === 'skill' ? draftSkill : draftResearch
    setSaving(true)
    try {
      const updated = await window.ideas.saveAgentDoc(key, content)
      setDocs(updated)
      setDraftSkill(updated.skill)
      setDraftResearch(updated.research)
      onToast(`已保存到 Vault（${key === 'skill' ? 'SKILL.md' : 'research.md'}）`)
    } catch (err) {
      onToast(errMsg(err, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async (): Promise<void> => {
    if (!docs || saving || tab === 'cli') return
    const label = tab === 'skill' ? 'SKILL.md' : 'research.md'
    const choice = await window.ideas.confirm({
      type: 'warning',
      message: `将 ${label} 恢复为内置默认模板？`,
      detail: '你在 Vault 中的自定义修改会被替换为当前版本内置内容（Vault 已启用 Git 时仍可从历史找回）。',
      buttons: ['恢复默认', '取消'],
      defaultId: 1,
      cancelId: 1
    })
    if (choice !== 0) return
    setSaving(true)
    try {
      const updated = await window.ideas.resetAgentDoc(tab)
      setDocs(updated)
      setDraftSkill(updated.skill)
      setDraftResearch(updated.research)
      onToast(`已恢复内置默认 ${label}`)
    } catch (err) {
      onToast(errMsg(err, '恢复失败'))
    } finally {
      setSaving(false)
    }
  }

  const copyPath = async (path: string, label: string): Promise<void> => {
    try {
      await window.ideas.copyText(path)
      onToast(`已复制${label}`)
    } catch (err) {
      onToast(errMsg(err, '复制失败'))
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (tab !== 'cli') {
          e.preventDefault()
          void handleSave()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  const currentPath = docs
    ? tab === 'skill'
      ? docs.skillPath
      : tab === 'research'
        ? docs.researchPath
        : docs.cliPath
    : ''

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card agent-config-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="help-modal-head-left">
            <h3>AI 协作规则与 CLI</h3>
            <div className="segmented-control">
              <button type="button" className={`seg-btn ${tab === 'skill' ? 'active' : ''}`} onClick={() => setTab('skill')}>
                SKILL.md{docs?.skillCustomized ? ' · 已改' : ''}
              </button>
              <button type="button" className={`seg-btn ${tab === 'research' ? 'active' : ''}`} onClick={() => setTab('research')}>
                research.md{docs?.researchCustomized ? ' · 已改' : ''}
              </button>
              <button type="button" className={`seg-btn ${tab === 'cli' ? 'active' : ''}`} onClick={() => setTab('cli')}>
                <Terminal size={11} /> CLI 参考
              </button>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body agent-config-body">
          {docs ? (
            <>
              <div className="agent-path-bar">
                <span className="agent-path-label">{tab === 'cli' ? 'Vault CLI 入口' : 'Vault 文件位置'}</span>
                <code className="agent-path-code truncate" title={currentPath}>
                  {currentPath}
                </code>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => void copyPath(currentPath, tab === 'cli' ? ' CLI 路径' : '文件路径')}
                >
                  <ClipboardCopy size={11} /> 复制路径
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => window.ideas.showInFolder(currentPath).catch((err) => onToast(errMsg(err)))}
                >
                  <FolderOpen size={11} /> Finder
                </button>
              </div>

              {tab === 'cli' ? (
                <>
                  <p className="help-lead-note">
                    该入口脚本位于当前研究库 <code>.ideas/ideas</code>，转发到本机 <code>Ideas.app</code> 内置 CLI 并默认锁定当前 Vault；命令参考随应用版本自动同步，设为只读以避免参数失配。
                  </p>
                  <div
                    className="markdown-preview agent-readonly-doc"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(docs.cliDoc) }}
                  />
                </>
              ) : (
                <>
                  <div className="agent-editor-bar">
                    <span className="help-lead-note">
                      直接保存在当前 Vault 的 <code>.ideas/skills/ideas/</code> 下，可随 Vault Git 同步，更新 Ideas.app 不会覆盖你的修改。
                    </span>
                    <div className="segmented-control">
                      <button type="button" className={`seg-btn ${!previewMode ? 'active' : ''}`} onClick={() => setPreviewMode(false)}>
                        编辑
                      </button>
                      <button type="button" className={`seg-btn ${previewMode ? 'active' : ''}`} onClick={() => setPreviewMode(true)}>
                        预览
                      </button>
                    </div>
                  </div>
                  {previewMode ? (
                    <div
                      className="markdown-preview agent-readonly-doc"
                      dangerouslySetInnerHTML={{ __html: renderMarkdown(tab === 'skill' ? draftSkill : draftResearch) }}
                    />
                  ) : (
                    <textarea
                      className="prompt-editor-textarea agent-doc-textarea"
                      value={tab === 'skill' ? draftSkill : draftResearch}
                      onChange={(e) => (tab === 'skill' ? setDraftSkill(e.target.value) : setDraftResearch(e.target.value))}
                    />
                  )}
                </>
              )}
            </>
          ) : (
            <div className="help-lead-note">正在读取 Vault 中的协作文件...</div>
          )}
        </div>

        <div className="prompt-modal-footer">
          <div className="prompt-modal-foot-left">
            {tab !== 'cli' && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={saving || (!currentCustomized && !currentDirty)}
                onClick={() => void handleReset()}
              >
                <RotateCcw size={12} /> 恢复内置默认
              </button>
            )}
          </div>
          <div className="prompt-modal-foot-right">
            {tab !== 'cli' && (
              <button
                type="button"
                className="btn btn-primary btn-xs"
                disabled={saving || !currentDirty}
                onClick={() => void handleSave()}
              >
                <Save size={12} /> {saving ? '保存中...' : '保存 (⌘S)'}
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-xs" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
