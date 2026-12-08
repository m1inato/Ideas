import React, { useEffect, useRef, useState } from 'react'
import * as monaco from 'monaco-editor'
import { Check, Copy, ExternalLink, FileCode2, Save, X } from 'lucide-react'
import { renderMarkdown } from '../lib/markdown'

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    py: 'python',
    json: 'json',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    css: 'css',
    html: 'html',
    sh: 'shell',
    zsh: 'shell',
    bash: 'shell',
    c: 'c',
    h: 'cpp',
    cpp: 'cpp',
    cu: 'cpp',
    rs: 'rust',
    go: 'go',
    toml: 'ini',
    xml: 'xml'
  }
  return map[ext] || 'plaintext'
}

interface MonacoCodeModalProps {
  rootPath: string
  relPath: string
  initialPreview?: boolean
  onClose: () => void
  onSaved?: () => void
  onToast: (msg: string) => void
}

export const MonacoCodeModal: React.FC<MonacoCodeModalProps> = ({
  rootPath,
  relPath,
  initialPreview = false,
  onClose,
  onSaved,
  onToast
}) => {
  const isMarkdown = relPath.toLowerCase().endsWith('.md')
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [mdMode, setMdMode] = useState<'code' | 'split' | 'preview'>(
    isMarkdown && initialPreview ? 'preview' : 'code'
  )

  const mountRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const modelRef = useRef<monaco.editor.ITextModel | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErrorMsg(null)
    window.ideas
      .readLocalFile(rootPath, relPath)
      .then((res) => {
        if (cancelled) return
        if (res.isBinary) {
          setErrorMsg('该文件为二进制文件，请使用外部应用打开。')
        } else if (res.tooLarge) {
          setErrorMsg('文件超过 1.5MB，建议使用外部 VS Code 打开。')
        } else {
          setContent(res.content)
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : '读取文件失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [rootPath, relPath])

  useEffect(() => {
    if (loading || errorMsg || mdMode === 'preview') return
    if (!mountRef.current) return

    const isDark = document.documentElement.dataset.theme === 'dark'
    const model = monaco.editor.createModel(content, detectLanguage(relPath))
    const editor = monaco.editor.create(mountRef.current, {
      model,
      theme: isDark ? 'vs-dark' : 'vs',
      automaticLayout: true,
      minimap: { enabled: true },
      fontSize: 13,
      fontFamily: "'SF Mono', 'JetBrains Mono', Menlo, monospace",
      scrollBeyondLastLine: false,
      wordWrap: isMarkdown ? 'on' : 'off',
      smoothScrolling: true
    })

    modelRef.current = model
    editorRef.current = editor

    const sub = model.onDidChangeContent(() => {
      setContent(model.getValue())
      setDirty(true)
    })

    return () => {
      sub.dispose()
      editor.dispose()
      model.dispose()
      editorRef.current = null
      modelRef.current = null
    }
  }, [loading, errorMsg, mdMode, relPath])

  const handleSave = async () => {
    setSaving(true)
    try {
      const value = modelRef.current ? modelRef.current.getValue() : content
      await window.ideas.writeLocalFile(rootPath, relPath, value)
      setDirty(false)
      onSaved?.()
      onToast(`已保存 ${relPath.split('/').pop()}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const latestRef = useRef({ onClose, handleSave, dirty, saving })
  latestRef.current = { onClose, handleSave, dirty, saving }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        latestRef.current.onClose()
      } else if (
        e.metaKey &&
        e.key.toLowerCase() === 's' &&
        latestRef.current.dirty &&
        !latestRef.current.saving
      ) {
        e.preventDefault()
        latestRef.current.handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const docDir = (() => {
    const clean = relPath.replace(/\/+$/, '')
    const idx = clean.lastIndexOf('/')
    return idx === -1 ? rootPath : `${rootPath}/${clean.slice(0, idx)}`
  })()

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="vscode-diff-modal" onClick={(e) => e.stopPropagation()}>
        <div className="vscode-diff-header">
          <div className="vscode-diff-title">
            <FileCode2 size={14} className="muted-icon" />
            <span className="vscode-commit-subject truncate">{relPath}</span>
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
                  <button
                    key={m}
                    className={`seg-btn ${mdMode === m ? 'active' : ''}`}
                    onClick={() => setMdMode(m)}
                  >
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

            <button
              className="btn btn-primary btn-xs"
              onClick={handleSave}
              disabled={!dirty || saving || Boolean(errorMsg)}
            >
              {saving ? <Check size={12} /> : <Save size={12} />}
              {saving ? '保存中...' : '保存 (⌘S)'}
            </button>

            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                const ok = await window.ideas.openInVSCode(`${rootPath}/${relPath}`)
                if (!ok) onToast('未检测到 Visual Studio Code')
              }}
            >
              <ExternalLink size={12} /> VS Code
            </button>

            <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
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
                dangerouslySetInnerHTML={{ __html: renderMarkdown(content, docDir) }}
              />
            </div>
          ) : mdMode === 'split' ? (
            <div className="code-md-split">
              <div className="monaco-mount" ref={mountRef} />
              <div className="code-md-preview-scroll border-l">
                <div
                  className="markdown-preview"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(content, docDir) }}
                />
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
