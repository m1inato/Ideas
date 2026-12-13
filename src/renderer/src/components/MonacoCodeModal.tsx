import React, { useEffect, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, FileCode2, Save, X } from 'lucide-react'
import { errMsg } from '../lib/files'
import { renderMarkdown } from '../lib/markdown'
import { languageFor, monaco, monacoTheme } from '../lib/monaco'

interface MonacoCodeModalProps {
  projectId: string
  /** Absolute path of the bound folder (for "open in VS Code" and relative Markdown links) */
  rootPath: string
  relPath: string
  initialPreview?: boolean
  onClose: () => void
  onSaved?: () => void
  onToast: (msg: string) => void
}

export default function MonacoCodeModal({
  projectId,
  rootPath,
  relPath,
  initialPreview = false,
  onClose,
  onSaved,
  onToast
}: MonacoCodeModalProps): React.ReactElement {
  const isMarkdown = /\.(md|mdx|markdown)$/i.test(relPath)
  const fileName = relPath.split('/').pop() || relPath
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [mdMode, setMdMode] = useState<'code' | 'split' | 'preview'>(isMarkdown && initialPreview ? 'preview' : 'code')

  const mountRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<monaco.editor.ITextModel | null>(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const closingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErrorMsg(null)
    window.ideas
      .readRepoFile(projectId, relPath)
      .then((res) => {
        if (cancelled) return
        if (res.isBinary) setErrorMsg('该文件为二进制文件，请使用外部应用打开。')
        else if (res.tooLarge) setErrorMsg('文件超过 2MB，建议使用外部 VS Code 打开。')
        else setContent(res.content)
      })
      .catch((err) => !cancelled && setErrorMsg(errMsg(err, '读取文件失败')))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [projectId, relPath])

  useEffect(() => {
    if (loading || errorMsg || mdMode === 'preview' || !mountRef.current) return
    const model = monaco.editor.createModel(contentRef.current, languageFor(relPath))
    const editor = monaco.editor.create(mountRef.current, {
      model,
      theme: monacoTheme(),
      automaticLayout: true,
      minimap: { enabled: !isMarkdown },
      fontSize: 13,
      fontFamily: "'SF Mono', 'JetBrains Mono', Menlo, monospace",
      scrollBeyondLastLine: false,
      wordWrap: isMarkdown ? 'on' : 'off',
      smoothScrolling: true
    })
    modelRef.current = model
    const sub = model.onDidChangeContent(() => {
      setContent(model.getValue())
      setDirty(true)
    })
    editor.focus()
    const onMonacoEdit = (ev: Event): void => {
      const action = (ev as CustomEvent<'undo' | 'redo'>).detail
      editor.trigger('keyboard', action, null)
    }
    window.addEventListener('ideas:monaco-edit', onMonacoEdit)
    return () => {
      window.removeEventListener('ideas:monaco-edit', onMonacoEdit)
      sub.dispose()
      editor.dispose()
      model.dispose()
      modelRef.current = null
    }
  }, [loading, errorMsg, mdMode, relPath, isMarkdown])

  const handleSave = async (): Promise<boolean> => {
    setSaving(true)
    try {
      const value = modelRef.current ? modelRef.current.getValue() : contentRef.current
      await window.ideas.writeRepoFile(projectId, relPath, value)
      setDirty(false)
      onSaved?.()
      onToast(`已保存 ${fileName}`)
      return true
    } catch (err) {
      onToast(errMsg(err, '保存失败'))
      return false
    } finally {
      setSaving(false)
    }
  }

  /** Never drop unsaved edits silently (Esc, backdrop click and the close button all come here). */
  const requestClose = async (): Promise<void> => {
    if (closingRef.current) return
    if (!dirtyRef.current) {
      onClose()
      return
    }
    closingRef.current = true
    try {
      const choice = await window.ideas.confirm({
        type: 'warning',
        message: `「${fileName}」有未保存的修改`,
        detail: '关闭前要保存吗？',
        buttons: ['保存', '不保存', '取消'],
        defaultId: 0,
        cancelId: 2
      })
      if (choice === 0 && (await handleSave())) onClose()
      else if (choice === 1) onClose()
    } finally {
      closingRef.current = false
    }
  }

  const latestRef = useRef({ requestClose, handleSave, saving })
  latestRef.current = { requestClose, handleSave, saving }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      // Escape keys Monaco handles itself (find widget, suggestions…) never reach the window
      if (e.key === 'Escape') {
        e.preventDefault()
        void latestRef.current.requestClose()
      } else if (e.metaKey && !e.altKey && !e.ctrlKey && e.code === 'KeyS') {
        e.preventDefault()
        if (dirtyRef.current && !latestRef.current.saving) void latestRef.current.handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const absPath = `${rootPath.replace(/\/+$/, '')}/${relPath}`
  const docDir = absPath.slice(0, absPath.lastIndexOf('/'))

  return (
    <div className="modal-backdrop" onClick={() => void requestClose()}>
      <div className="vscode-diff-modal" onClick={(e) => e.stopPropagation()}>
        <div className="vscode-diff-header">
          <div className="vscode-diff-title">
            <FileCode2 size={14} className="muted-icon" />
            <span className="vscode-commit-subject truncate">
              {relPath}
              {dirty ? ' •' : ''}
            </span>
          </div>
          <div className="vscode-diff-controls">
            {isMarkdown && (
              <div className="segmented-control">
                {(
                  [
                    ['preview', '阅读'],
                    ['split', '双栏'],
                    ['code', '源码']
                  ] as const
                ).map(([m, label]) => (
                  <button key={m} className={`seg-btn ${mdMode === m ? 'active' : ''}`} onClick={() => setMdMode(m)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                await window.ideas.copyText(`# ${relPath}\n\n${content}`)
                onToast('已复制文件内容给 AI')
              }}
            >
              <Copy size={12} /> 复制
            </button>
            <button className="btn btn-primary btn-xs" onClick={() => void handleSave()} disabled={!dirty || saving || Boolean(errorMsg)}>
              {saving ? <Check size={12} /> : <Save size={12} />}
              {saving ? '保存中...' : '保存 (⌘S)'}
            </button>
            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                const ok = await window.ideas.openInVSCode(absPath).catch(() => false)
                if (!ok) onToast('未检测到 Visual Studio Code')
              }}
            >
              <ExternalLink size={12} /> VS Code
            </button>
            <button className="icon-btn" onClick={() => void requestClose()} title="关闭 (Esc)">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="vscode-code-body">
          {loading ? (
            <div className="empty-state">加载中...</div>
          ) : errorMsg ? (
            <div className="empty-state">{errorMsg}</div>
          ) : mdMode === 'preview' ? (
            <div className="code-md-preview-scroll">
              <div
                className="markdown-preview code-md-article"
                data-base-dir={docDir}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(content, docDir) }}
              />
            </div>
          ) : mdMode === 'split' ? (
            <div className="code-md-split">
              <div className="monaco-mount" ref={mountRef} />
              <div className="code-md-preview-scroll border-l">
                <div className="markdown-preview" data-base-dir={docDir} dangerouslySetInnerHTML={{ __html: renderMarkdown(content, docDir) }} />
              </div>
            </div>
          ) : (
            <div className="monaco-mount" ref={mountRef} />
          )}
        </div>
      </div>
    </div>
  )
}
