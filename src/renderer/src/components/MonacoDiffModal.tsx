import React, { useEffect, useRef, useState } from 'react'
import { Check, Columns2, ExternalLink, FileCode2, GitBranch, Rows2, Save, X } from 'lucide-react'
import type { GitCommitDetail, GitCommitFile, GitFileVersions, RepoRef } from '../../../shared/types'
import { errMsg } from '../lib/files'
import { languageFor, monaco, monacoTheme } from '../lib/monaco'

interface MonacoDiffModalProps {
  repo: RepoRef
  /** Absolute path of the repository (for "open in VS Code") */
  repoRoot: string
  commitHash: string
  onClose: () => void
  onSavedWorkingFile: () => void
  onToast: (msg: string) => void
}

export default function MonacoDiffModal({
  repo,
  repoRoot,
  commitHash,
  onClose,
  onSavedWorkingFile,
  onToast
}: MonacoDiffModalProps): React.ReactElement {
  const [detail, setDetail] = useState<GitCommitDetail | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<GitCommitFile | null>(null)
  const [versions, setVersions] = useState<GitFileVersions | null>(null)
  const [compareMode, setCompareMode] = useState<'commit' | 'working'>('commit')
  const [sideBySide, setSideBySide] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const modelsRef = useRef<{ orig?: monaco.editor.ITextModel; mod?: monaco.editor.ITextModel }>({})
  const baseline = useRef<string | null>(null)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const closingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    window.ideas
      .gitCommitDetail(repo, commitHash)
      .then((res) => {
        if (cancelled) return
        setDetail(res)
        setSelected(res.files[0] ?? null)
      })
      .catch((err) => !cancelled && setLoadError(errMsg(err, '读取提交失败')))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitHash, JSON.stringify(repo)])

  useEffect(() => {
    if (!selected) {
      setVersions(null)
      return
    }
    baseline.current = null
    setVersions(null)
    let cancelled = false
    window.ideas
      .gitFileVersions(repo, commitHash, selected.path, selected.origPath)
      .then((v) => {
        if (!cancelled) {
          baseline.current = v.workingTree
          setVersions(v)
          setDirty(false)
        }
      })
      .catch(() => !cancelled && setVersions(null))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitHash, selected, JSON.stringify(repo)])

  useEffect(() => {
    if (!containerRef.current) return
    const editor = monaco.editor.createDiffEditor(containerRef.current, {
      theme: monacoTheme(),
      automaticLayout: true,
      renderSideBySide: true,
      originalEditable: false,
      readOnly: true,
      minimap: { enabled: true },
      fontSize: 12.5,
      fontFamily: "'SF Mono', 'JetBrains Mono', Menlo, monospace",
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderIndicators: true
    })
    diffEditorRef.current = editor
    const onMonacoEdit = (ev: Event): void => {
      const action = (ev as CustomEvent<'undo' | 'redo'>).detail
      editor.getModifiedEditor().trigger('keyboard', action, null)
    }
    window.addEventListener('ideas:monaco-edit', onMonacoEdit)
    return () => {
      window.removeEventListener('ideas:monaco-edit', onMonacoEdit)
      editor.setModel(null)
      modelsRef.current.orig?.dispose()
      modelsRef.current.mod?.dispose()
      modelsRef.current = {}
      editor.dispose()
      diffEditorRef.current = null
    }
  }, [])

  useEffect(() => {
    const editor = diffEditorRef.current
    if (!editor) return
    editor.updateOptions({
      renderSideBySide: sideBySide,
      readOnly: !(compareMode === 'working' && versions?.workingTree != null && !versions.isBinary)
    })
  }, [sideBySide, compareMode, versions])

  useEffect(() => {
    const editor = diffEditorRef.current
    if (!editor || !selected || !versions || versions.isBinary) return
    const lang = languageFor(selected.path)
    const leftText = compareMode === 'commit' ? versions.original : versions.modified
    const rightText = compareMode === 'commit' ? versions.modified : (baseline.current ?? versions.workingTree ?? versions.modified)
    const prev = modelsRef.current
    const orig = monaco.editor.createModel(leftText, lang)
    const mod = monaco.editor.createModel(rightText, lang)
    editor.setModel({ original: orig, modified: mod })
    prev.orig?.dispose()
    prev.mod?.dispose()
    modelsRef.current = { orig, mod }
    setDirty(false)
    const sub = mod.onDidChangeContent(() => {
      if (compareMode === 'working') setDirty(true)
    })
    return () => sub.dispose()
  }, [selected, versions, compareMode])

  const handleSaveWorking = async (): Promise<boolean> => {
    if (!selected || compareMode !== 'working' || !modelsRef.current.mod) return false
    setSaving(true)
    try {
      if (baseline.current === null) throw new Error('请重新读取工作区原稿')
      const submitted = modelsRef.current.mod.getValue()
      await window.ideas.gitWriteFile(repo, selected.path, submitted, baseline.current)
      baseline.current = submitted
      if (modelsRef.current.mod?.getValue() !== submitted) return false
      setDirty(false)
      onSavedWorkingFile()
      onToast(`已保存工作区文件：${selected.path}`)
      return true
    } catch (err) {
      onToast(errMsg(err, '保存文件失败'))
      return false
    } finally {
      setSaving(false)
    }
  }

  /** Ask before discarding edits made in "编辑工作区 Diff" mode. */
  const confirmDiscard = async (): Promise<boolean> => {
    if (!dirtyRef.current) return true
    const choice = await window.ideas.confirm({
      type: 'warning',
      message: `「${selected?.path ?? ''}」有未保存的修改`,
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2
    })
    if (choice === 0) return handleSaveWorking()
    return choice === 1
  }

  const requestClose = async (): Promise<void> => {
    if (closingRef.current) return
    closingRef.current = true
    try {
      if (await confirmDiscard()) onClose()
    } finally {
      closingRef.current = false
    }
  }

  const latestRef = useRef({ requestClose, handleSaveWorking, compareMode })
  latestRef.current = { requestClose, handleSaveWorking, compareMode }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void latestRef.current.requestClose()
      } else if (e.metaKey && !e.altKey && !e.ctrlKey && e.code === 'KeyS' && latestRef.current.compareMode === 'working' && dirtyRef.current) {
        e.preventDefault()
        void latestRef.current.handleSaveWorking()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="modal-backdrop" onClick={() => void requestClose()}>
      <div className="vscode-diff-modal" onClick={(e) => e.stopPropagation()}>
        <div className="vscode-diff-header">
          <div className="vscode-diff-title">
            <GitBranch size={14} className="muted-icon" />
            <span className="vscode-commit-subject truncate">{detail?.subject || loadError || '加载提交中...'}</span>
            <span className="mono-meta">{detail?.shortHash || commitHash.slice(0, 7)}</span>
            {detail && <span className="muted-text">· {detail.author}</span>}
          </div>
          <div className="vscode-diff-controls">
            <div className="segmented-control">
              <button
                className={`seg-btn ${compareMode === 'commit' ? 'active' : ''}`}
                onClick={async () => (await confirmDiscard()) && setCompareMode('commit')}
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
            <button className="btn btn-secondary btn-xs" onClick={() => setSideBySide((v) => !v)} title="切换并排 / 行内 Diff">
              {sideBySide ? <Columns2 size={12} /> : <Rows2 size={12} />}
              {sideBySide ? '并排' : '行内'}
            </button>
            {compareMode === 'working' && (
              <button className="btn btn-primary btn-xs" onClick={() => void handleSaveWorking()} disabled={!dirty || saving || !versions?.fileExists}>
                {saving ? <Check size={12} /> : <Save size={12} />}
                {saving ? '保存中...' : '保存文件 (⌘S)'}
              </button>
            )}
            <button
              className="btn btn-ghost btn-xs"
              onClick={async () => {
                const target = selected ? `${repoRoot.replace(/\/+$/, '')}/${selected.path}` : repoRoot
                const ok = await window.ideas.openInVSCode(target).catch(() => false)
                if (!ok) onToast('未检测到 Visual Studio Code')
              }}
              title="在外部 VS Code 中打开此文件"
            >
              <ExternalLink size={12} />
              VS Code
            </button>
            <button className="icon-btn" onClick={() => void requestClose()} title="关闭 (Esc)">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="vscode-diff-body">
          <div className="vscode-file-sidebar">
            <div className="vscode-file-sidebar-title">变更文件 ({detail?.files.length || 0})</div>
            <div className="vscode-file-list">
              {(detail?.files || []).map((f) => {
                const isSel = selected?.path === f.path
                const parts = f.path.split('/')
                const fileName = parts.pop() || f.path
                return (
                  <button
                    key={`${f.origPath ?? ''}>${f.path}`}
                    className={`vscode-file-item ${isSel ? 'selected' : ''}`}
                    onClick={async () => {
                      if (isSel || !(await confirmDiscard())) return
                      setSelected(f)
                    }}
                    title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                  >
                    <span className={`file-status-tag st-${f.status[0] || 'M'}`}>{f.status[0] || 'M'}</span>
                    <FileCode2 size={12} className="muted-icon" />
                    <div className="vscode-file-name-wrap">
                      <div className="truncate">{fileName}</div>
                      {parts.length > 0 && <div className="vscode-file-dir truncate">{parts.join('/')}</div>}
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
              <span className="mono-meta truncate">{selected?.path || '未选择文件'}</span>
              <span className="muted-text">
                {versions?.isBinary
                  ? '二进制文件，无法显示文本 Diff'
                  : compareMode === 'commit'
                    ? '左：父提交 (Parent)  |  右：本次提交 (只读)'
                    : versions?.fileExists
                      ? '左：该次提交  |  右：本地工作区文件（可直接编辑并 ⌘S 保存）'
                      : '该文件在当前工作区不存在'}
              </span>
            </div>
            <div className="monaco-mount" ref={containerRef} style={versions?.isBinary ? { visibility: 'hidden' } : undefined} />
          </div>
        </div>
      </div>
    </div>
  )
}
