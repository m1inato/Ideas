import React, { useEffect, useRef, useState } from 'react'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import {
  Check,
  Columns2,
  ExternalLink,
  FileCode2,
  GitBranch,
  Rows2,
  Save,
  X
} from 'lucide-react'
import type { GitCommitDetail, GitFileVersions } from '../../../shared/types'

// Configure Monaco workers for Vite + Electron once
const g = globalThis as unknown as {
  MonacoEnvironment?: { getWorker: (_moduleId: string, label: string) => Worker }
}
if (!g.MonacoEnvironment) {
  g.MonacoEnvironment = {
    getWorker(_moduleId: string, label: string) {
      if (label === 'json') return new JsonWorker()
      if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
      if (label === 'typescript' || label === 'javascript') return new TsWorker()
      return new EditorWorker()
    }
  }
}

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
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
    cc: 'cpp',
    cu: 'cpp',
    rs: 'rust',
    go: 'go',
    toml: 'ini',
    tex: 'plaintext',
    xml: 'xml'
  }
  return map[ext] || 'plaintext'
}

interface MonacoDiffModalProps {
  repoPath: string
  commitHash: string
  onClose: () => void
  onSavedWorkingFile: () => void
  onToast: (msg: string) => void
}

export const MonacoDiffModal: React.FC<MonacoDiffModalProps> = ({
  repoPath,
  commitHash,
  onClose,
  onSavedWorkingFile,
  onToast
}) => {
  const [detail, setDetail] = useState<GitCommitDetail | null>(null)
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [versions, setVersions] = useState<GitFileVersions | null>(null)
  const [compareMode, setCompareMode] = useState<'commit' | 'working'>('commit')
  const [sideBySide, setSideBySide] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const modelsRef = useRef<{
    orig?: monaco.editor.ITextModel
    mod?: monaco.editor.ITextModel
  }>({})

  // Load commit metadata & changed file list
  useEffect(() => {
    let cancelled = false
    window.ideas
      .getGitCommitDetail(repoPath, commitHash)
      .then((res) => {
        if (cancelled) return
        setDetail(res)
        if (res.files.length > 0) setSelectedFile(res.files[0].path)
      })
      .catch(() => {
        if (!cancelled) setDetail(null)
      })
    return () => {
      cancelled = true
    }
  }, [repoPath, commitHash])

  // Load file contents when file changes
  useEffect(() => {
    if (!selectedFile) {
      setVersions(null)
      return
    }
    let cancelled = false
    window.ideas
      .getGitCommitFileVersions(repoPath, commitHash, selectedFile)
      .then((v) => {
        if (!cancelled) {
          setVersions(v)
          setDirty(false)
        }
      })
      .catch(() => {
        if (!cancelled) setVersions(null)
      })
    return () => {
      cancelled = true
    }
  }, [repoPath, commitHash, selectedFile])

  // Create Monaco DiffEditor once
  useEffect(() => {
    if (!containerRef.current) return
    const isDark = document.documentElement.dataset.theme === 'dark'
    const editor = monaco.editor.createDiffEditor(containerRef.current, {
      theme: isDark ? 'vs-dark' : 'vs',
      automaticLayout: true,
      renderSideBySide: sideBySide,
      originalEditable: false,
      readOnly: compareMode === 'commit',
      minimap: { enabled: true },
      fontSize: 12.5,
      fontFamily: "'SF Mono', 'JetBrains Mono', Menlo, monospace",
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderIndicators: true
    })
    diffEditorRef.current = editor

    return () => {
      editor.setModel(null)
      modelsRef.current.orig?.dispose()
      modelsRef.current.mod?.dispose()
      modelsRef.current = {}
      editor.dispose()
      diffEditorRef.current = null
    }
  }, [])

  // Update options when toggles change
  useEffect(() => {
    const editor = diffEditorRef.current
    if (!editor) return
    const editable = compareMode === 'working' && Boolean(versions?.fileExists)
    editor.updateOptions({
      renderSideBySide: sideBySide,
      readOnly: !editable
    })
  }, [sideBySide, compareMode, versions?.fileExists])

  // Update Monaco models when file versions or mode change
  useEffect(() => {
    const editor = diffEditorRef.current
    if (!editor || !selectedFile || !versions) return

    const lang = detectLanguage(selectedFile)
    const leftText = compareMode === 'commit' ? versions.original : versions.modified
    const rightText =
      compareMode === 'commit'
        ? versions.modified
        : versions.workingTree !== null
          ? versions.workingTree
          : versions.modified

    const prevOrig = modelsRef.current.orig
    const prevMod = modelsRef.current.mod

    const origModel = monaco.editor.createModel(leftText, lang)
    const modModel = monaco.editor.createModel(rightText, lang)

    editor.setModel({ original: origModel, modified: modModel })
    prevOrig?.dispose()
    prevMod?.dispose()
    modelsRef.current = { orig: origModel, mod: modModel }
    setDirty(false)

    const disposable = modModel.onDidChangeContent(() => {
      if (compareMode === 'working') setDirty(true)
    })

    return () => {
      disposable.dispose()
    }
  }, [selectedFile, versions, compareMode])

  const handleSaveWorking = async () => {
    if (!selectedFile || compareMode !== 'working' || !modelsRef.current.mod) return
    setSaving(true)
    try {
      const content = modelsRef.current.mod.getValue()
      await window.ideas.writeRepoFile(repoPath, selectedFile, content)
      setDirty(false)
      onSavedWorkingFile()
      onToast(`已保存工作区文件：${selectedFile}`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存文件失败')
    } finally {
      setSaving(false)
    }
  }

  const latestRef = useRef({ onClose, handleSaveWorking, compareMode, dirty })
  latestRef.current = { onClose, handleSaveWorking, compareMode, dirty }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        latestRef.current.onClose()
      } else if (
        e.metaKey &&
        e.key.toLowerCase() === 's' &&
        latestRef.current.compareMode === 'working' &&
        latestRef.current.dirty
      ) {
        e.preventDefault()
        latestRef.current.handleSaveWorking()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="vscode-diff-modal" onClick={(e) => e.stopPropagation()}>
        {/* VS Code-style Top Bar */}
        <div className="vscode-diff-header">
          <div className="vscode-diff-title">
            <GitBranch size={14} className="muted-icon" />
            <span className="vscode-commit-subject truncate">
              {detail?.subject || '加载提交中...'}
            </span>
            <span className="mono-meta">{detail?.shortHash || commitHash.slice(0, 7)}</span>
            {detail && <span className="muted-text">· {detail.author}</span>}
          </div>

          <div className="vscode-diff-controls">
            <div className="segmented-control">
              <button
                className={`seg-btn ${compareMode === 'commit' ? 'active' : ''}`}
                onClick={() => setCompareMode('commit')}
                title="查看该次 Commit 相对于父提交的变更"
              >
                Commit 变更
              </button>
              <button
                className={`seg-btn ${compareMode === 'working' ? 'active' : ''}`}
                onClick={() => setCompareMode('working')}
                title="左侧为该提交，右侧直接编辑当前工作区文件"
              >
                编辑工作区 Diff
              </button>
            </div>

            <button
              className="btn btn-secondary btn-xs"
              onClick={() => setSideBySide((v) => !v)}
              title="切换并排 / 行内 Diff"
            >
              {sideBySide ? <Columns2 size={12} /> : <Rows2 size={12} />}
              {sideBySide ? '并排' : '行内'}
            </button>

            {compareMode === 'working' && (
              <button
                className="btn btn-primary btn-xs"
                onClick={handleSaveWorking}
                disabled={!dirty || saving || !versions?.fileExists}
              >
                {saving ? <Check size={12} /> : <Save size={12} />}
                {saving ? '保存中...' : '保存文件 (⌘S)'}
              </button>
            )}

            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                const target = selectedFile ? `${repoPath}/${selectedFile}` : repoPath
                const ok = await window.ideas.openInVSCode(target)
                if (!ok) onToast('未检测到 Visual Studio Code，已打开本地目录')
              }}
              title="在外部 VS Code 中打开此文件"
            >
              <ExternalLink size={12} />
              VS Code
            </button>

            <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body: Left File Explorer + Right Monaco DiffEditor */}
        <div className="vscode-diff-body">
          <div className="vscode-file-sidebar">
            <div className="vscode-file-sidebar-title">
              变更文件 ({detail?.files.length || 0})
            </div>
            <div className="vscode-file-list">
              {(detail?.files || []).map((f) => {
                const isSel = selectedFile === f.path
                const parts = f.path.split('/')
                const fileName = parts.pop() || f.path
                const dirPath = parts.join('/')
                return (
                  <button
                    key={f.path}
                    className={`vscode-file-item ${isSel ? 'selected' : ''}`}
                    onClick={() => setSelectedFile(f.path)}
                    title={f.path}
                  >
                    <span className={`file-status-tag st-${f.status[0] || 'M'}`}>
                      {f.status[0] || 'M'}
                    </span>
                    <FileCode2 size={12} className="muted-icon" />
                    <div className="vscode-file-name-wrap">
                      <div className="truncate">{fileName}</div>
                      {dirPath && <div className="vscode-file-dir truncate">{dirPath}</div>}
                    </div>
                    <div className="vscode-file-stats">
                      {f.additions !== undefined && <span className="diff-add">+{f.additions}</span>}
                      {f.deletions !== undefined && <span className="diff-del">-{f.deletions}</span>}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="vscode-editor-stage">
            <div className="vscode-editor-subbar">
              <span className="mono-meta truncate">
                {selectedFile || '未选择文件'}
              </span>
              <span className="muted-text">
                {compareMode === 'commit'
                  ? '左：父提交 (Parent)  |  右：本次提交 (只读)'
                  : versions?.fileExists
                    ? '左：该次提交  |  右：本地工作区文件（可直接编辑并 ⌘S 保存）'
                    : '该文件在当前工作区不存在'}
              </span>
            </div>
            <div className="monaco-mount" ref={containerRef} />
          </div>
        </div>
      </div>
    </div>
  )
}
