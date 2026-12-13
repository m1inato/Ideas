import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ClipboardCopy, FileCode2, FolderOpen, HelpCircle, Moon, PanelRight, Search, Settings, Sun, Terminal, X } from 'lucide-react'
import { MINDMAP_BRANCH_W, MINDMAP_NODE_H, nearby, nearbyMindmap } from '../../shared/layout'
import { isDiscussion, isWork, owners } from '../../shared/research'
import { formatTokens } from '../../shared/tokens'
import type {
  AppSettings,
  CanvasNodePosition,
  CanvasPatch,
  CanvasViewport,
  ChangeRecord,
  GitRepoSummary,
  MainViewMode,
  MediaAttachment,
  MutationResult,
  NodePatch,
  PaperPatch,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  PromptRecord,
  RepoRef,
  ResearchNode,
  SavePaperIdeaInput,
  SavePromptInput,
  ThemeMode
} from '../../shared/types'
import { AgentConfigModal } from './components/AgentConfigModal'
import { CanvasView } from './components/CanvasView'
import { CardEditorModal } from './components/CardEditorModal'
import { GitSidebar } from './components/GitSidebar'
import { GlobalSearch } from './components/GlobalSearch'
import { HelpGuideModal } from './components/HelpGuideModal'
import { IdeaTableView } from './components/IdeaTableView'
import { PaperDetailDrawer } from './components/PaperDetailDrawer'
import { errMsg, extOf, fileBytes, imageExt, isImageFile, isPdfFile, isVideoFile } from './lib/files'

const SIDEBAR_WIDTH_KEY = 'ideas.gitSidebarWidth'

function applyTheme(theme: ThemeMode): void {
  document.documentElement.dataset.theme = theme
}

function readStoredWidth(): number {
  try {
    const v = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
    return Number.isFinite(v) && v >= 270 && v <= 620 ? v : 310
  } catch {
    return 310
  }
}

const hasChanges = (r: ChangeRecord): boolean => r.nodes.length > 0 || Boolean(r.canvas)

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [view, setView] = useState<MainViewMode>('papers')
  const [papers, setPapers] = useState<PaperRecord[]>([])
  const paperEpoch = useRef(0)
  const [prompts, setPrompts] = useState<PromptRecord[]>([])
  const promptEpoch = useRef(0)
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [editingTarget, setEditingTarget] = useState<{ projectId: string; id: string } | null>(null)
  const [inlineEditNodeId, setInlineEditNodeId] = useState<string | null>(null)
  const [openPaperId, setOpenPaperId] = useState<string | null>(null)
  const [sidebarOverlayOpen, setSidebarOverlayOpen] = useState(false)
  const [codeGit, setCodeGit] = useState<GitRepoSummary | null>(null)
  const [vaultGit, setVaultGit] = useState<GitRepoSummary | null>(null)
  const [focusCommit, setFocusCommit] = useState<{ hash: string; nonce: number } | null>(null)
  const [focusNode, setFocusNode] = useState<{ nodeId: string; nonce: number } | null>(null)
  const [gitSidebarOpen, setGitSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem('ideas.gitOpen') === 'true'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('ideas.gitOpen', String(gitSidebarOpen))
    } catch {
      // storage unavailable
    }
  }, [gitSidebarOpen])
  const [gitSidebarWidth, setGitSidebarWidth] = useState(readStoredWidth)
  const [showSettings, setShowSettings] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [agentConfigTab, setAgentConfigTab] = useState<'skill' | 'research' | 'cli' | null>(null)
  const [showSearch, setShowSearch] = useState(false)
  const [renamingTitle, setRenamingTitle] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; id: number } | null>(null)

  // Undo / redo: exact change records per project (never whole-project snapshots)
  const historyRef = useRef<Record<string, { past: ChangeRecord[]; future: ChangeRecord[] }>>({})
  const historyBusyRef = useRef(false)
  const [, setHistoryVersion] = useState(0)

  const showToast = useCallback((msg: string) => setToast({ msg, id: Date.now() + Math.random() }), [])
  const fail = useCallback((err: unknown, fallback?: string) => showToast(errMsg(err, fallback)), [showToast])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), Math.min(6000, 2000 + toast.msg.length * 40))
    return () => clearTimeout(t)
  }, [toast])

  useEffect(() => {
    const onToast = (e: Event): void => showToast((e as CustomEvent<string>).detail)
    window.addEventListener('ideas:toast', onToast)
    return () => window.removeEventListener('ideas:toast', onToast)
  }, [showToast])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(gitSidebarWidth))
    } catch {
      // storage unavailable — width just won't be remembered
    }
  }, [gitSidebarWidth])

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || projects[0] || null,
    [projects, activeProjectId]
  )
  const selectedNode = useMemo(() => activeProject?.nodes.find((n) => n.id === selectedNodeId) || null, [activeProject, selectedNodeId])
  const editingNodeId = editingTarget?.projectId === activeProject?.id ? editingTarget?.id ?? null : null
  const editingNode = useMemo(() => activeProject?.nodes.find((n) => n.id === editingNodeId) || null, [activeProject, editingNodeId])
  const openPaper = useMemo(() => (openPaperId ? papers.find((p) => p.id === openPaperId) || null : null), [papers, openPaperId])

  const anyModalOpen = Boolean(editingNodeId || showSettings || showHelp || agentConfigTab || sidebarOverlayOpen || openPaperId || showSearch)

  const projectEpoch = useRef(0)
  const replaceProject = useCallback((p: ProjectRecord) => {
    projectEpoch.current++
    setProjects((prev) => {
      const idx = prev.findIndex((x) => x.id === p.id)
      if (idx === -1) return [...prev, p]
      const next = prev.slice()
      next[idx] = p
      return next
    })
  }, [])

  // ---------------------------------------------------------------- loading
  const refreshVaultGit = useCallback(async () => {
    try {
      setVaultGit(await window.ideas.gitSummary({ kind: 'vault' }, 80))
    } catch {
      setVaultGit(null)
    }
  }, [])

  const reloadGit = useCallback(async () => {
    await refreshVaultGit()
    if (activeProject?.gitRepoPath) {
      try {
        setCodeGit(await window.ideas.gitSummary({ kind: 'code', projectId: activeProject.id }, 120))
      } catch {
        setCodeGit(null)
      }
    } else {
      setCodeGit(null)
    }
  }, [refreshVaultGit, activeProject?.id, activeProject?.gitRepoPath, activeProject?.repoTrusted])

  const reloadAll = useCallback(async () => {
    try {
      const [s, paperList, promptList, projectList] = await Promise.all([
        window.ideas.getSettings(),
        window.ideas.listPapers(),
        window.ideas.listPrompts(),
        window.ideas.listProjects()
      ])
      setSettings(s)
      applyTheme(s.theme)
      setPapers(paperList)
      setPrompts(promptList)
      setProjects(projectList)
      setActiveProjectId((prev) => (prev && projectList.some((p) => p.id === prev) ? prev : projectList[0]?.id || null))
      void refreshVaultGit()
    } catch (err) {
      fail(err, '加载数据失败')
    }
  }, [fail, refreshVaultGit])

  useEffect(() => {
    void reloadAll()
  }, [reloadAll])

  useEffect(() => {
    void reloadGit()
  }, [reloadGit])

  const reloadGitRef = useRef(reloadGit)
  reloadGitRef.current = reloadGit

  // External edits (VS Code, Obsidian, agents, Shiori) — reload only what changed, also while editing:
  // open editors keep their draft and show a conflict banner instead of losing either side.
  useEffect(() => {
    let disposed = false
    let queued = Promise.resolve()
    const off = window.ideas.onExternalChange((change) => {
      // Preserve event order. A slow scan must not roll back a completed edit or drag.
      queued = queued.then(async () => {
        if (disposed) return

        const readLatest = async <T,>(read: () => Promise<T>, generation = projectEpoch) => {
          let epoch: number
          let value: T
          do {
            epoch = generation.current
            value = await read()
          } while (!disposed && epoch !== generation.current)
          return value
        }
        if (change.papers) {
          const papers = await readLatest(() => window.ideas.listPapers(), paperEpoch)
          if (disposed) return
          setPapers(papers)
        }
        if (change.prompts) {
          const promptList = await readLatest(() => window.ideas.listPrompts(), promptEpoch)
          if (disposed) return
          setPrompts(promptList)
        }
        if (change.projects === 'all') {
          const list = await readLatest(() => window.ideas.listProjects())
          if (disposed) return
          setProjects(list)
          setActiveProjectId((prev) => prev && list.some((p) => p.id === prev) ? prev : list[0]?.id || null)
        } else {
          for (const id of change.projects) {
            const p = await readLatest(() => window.ideas.getProject(id))
            if (disposed) return
            if (p) replaceProject(p)
            else setProjects((prev) => prev.filter((x) => x.id !== id))
          }
        }
        if (!disposed) void reloadGitRef.current()
      }).catch((err) => { if (!disposed) fail(err, '外部更新读取失败') })
    })
    return () => { disposed = true; off() }
  }, [replaceProject, fail, settings?.vaultPath, settings?.shioriPath])

  useEffect(() => {
    if (editingTarget && editingTarget.projectId !== activeProject?.id) setEditingTarget(null)
    if (!activeProject) {
      setSelectedNodeId(null)
      setEditingTarget(null)
      return
    }
    setSelectedNodeId((prev) => (prev && activeProject.nodes.some((n) => n.id === prev) ? prev : null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject?.id])

  // A node removed elsewhere must not stay selected / open
  useEffect(() => {
    if (!activeProject) return
    const ids = new Set(activeProject.nodes.map((n) => n.id))
    if (selectedNodeId && !ids.has(selectedNodeId)) setSelectedNodeId(null)
    if (editingNodeId && !ids.has(editingNodeId)) {
      setEditingTarget(null)
      showToast('正在编辑的节点已在外部被删除或改名')
    }
  }, [activeProject, selectedNodeId, editingNodeId, showToast])

  // ---------------------------------------------------------------- mutations & history
  const recordHistory = useCallback((record: ChangeRecord) => {
    if (!hasChanges(record)) return
    const bucket = historyRef.current[record.projectId] ?? { past: [], future: [] }
    bucket.past = [...bucket.past.slice(-79), record]
    bucket.future = []
    historyRef.current[record.projectId] = bucket
    setHistoryVersion((v) => v + 1)
  }, [])

  const applyMutation = useCallback(
    (res: MutationResult, undoable = true) => {
      replaceProject(res.project)
      if (undoable) recordHistory(res.record)
      void refreshVaultGit()
    },
    [replaceProject, recordHistory, refreshVaultGit]
  )

  const mutate = useCallback(
    async <T extends MutationResult>(fn: () => Promise<T>, undoable = true): Promise<T | null> => {
      try {
        const res = await fn()
        applyMutation(res, undoable)
        return res
      } catch (err) {
        fail(err)
        return null
      }
    },
    [applyMutation, fail]
  )

  const stepHistory = useCallback(
    async (direction: 'undo' | 'redo') => {
      if (!activeProject || historyBusyRef.current) return
      const bucket = historyRef.current[activeProject.id]
      const from = direction === 'undo' ? bucket?.past : bucket?.future
      const record = from?.pop()
      if (!bucket || !record) return
      historyBusyRef.current = true
      setHistoryVersion((v) => v + 1)
      try {
        const res = await window.ideas.revertChange(activeProject.id, record)
        replaceProject(res.project)
        if (hasChanges(res.record)) (direction === 'undo' ? bucket.future : bucket.past).push(res.record)
        const verb = direction === 'undo' ? '已撤销' : '已重做'
        showToast(
          res.conflicts.length > 0
            ? `${verb}「${record.label}」；${res.conflicts.length} 个节点之后在外部被修改过，保持不变：${res.conflicts.join('、')}`
            : `${verb}「${record.label}」`
        )
        void refreshVaultGit()
      } catch (err) {
        fail(err, direction === 'undo' ? '撤销失败' : '重做失败')
      } finally {
        historyBusyRef.current = false
        setHistoryVersion((v) => v + 1)
      }
    },
    [activeProject, replaceProject, showToast, refreshVaultGit, fail]
  )

  const canUndo = Boolean(activeProject && (historyRef.current[activeProject.id]?.past.length || 0) > 0)
  const canRedo = Boolean(activeProject && (historyRef.current[activeProject.id]?.future.length || 0) > 0)

  // ---------------------------------------------------------------- prompts
  const handleSavePrompt = useCallback(
    async (input: SavePromptInput): Promise<PromptRecord | null> => {
      try {
        promptEpoch.current++
        const saved = await window.ideas.savePrompt(input)
        setPrompts((prev) => {
          const next = [saved, ...prev.filter((p) => p.id !== saved.id)]
          next.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, 'zh'))
          return next
        })
        void refreshVaultGit()
        return saved
      } catch (err) {
        fail(err, '保存提示词失败')
        return null
      }
    },
    [fail, refreshVaultGit]
  )

  const handleDeletePrompt = useCallback(
    async (prompt: PromptRecord): Promise<void> => {
      const choice = await window.ideas.confirm({
        type: 'warning',
        message: `删除「${prompt.title}」？`,
        detail: '该提示词文件会移到系统废纸篓，可从废纸篓恢复。',
        buttons: ['移到废纸篓', '取消'],
        defaultId: 1,
        cancelId: 1
      })
      if (choice !== 0) return
      try {
        promptEpoch.current++
        await window.ideas.deletePrompt(prompt.id)
        setPrompts((prev) => prev.filter((p) => p.id !== prompt.id))
        showToast('已移到废纸篓')
        void refreshVaultGit()
      } catch (err) {
        fail(err, '删除失败')
      }
    },
    [fail, showToast, refreshVaultGit]
  )

  const handleCopyPromptById = useCallback(
    (promptId: string) => {
      const target = prompts.find((p) => p.id === promptId)
      if (!target) return
      const text = target.body.trim() || (target.sourcePath ?? '').trim()
      if (!text) {
        setView('papers')
        showToast(`「${target.title}」暂无正文`)
        return
      }
      void window.ideas
        .copyText(text)
        .then(() => showToast(`已复制「${target.title}」`))
        .catch((err) => fail(err, '复制失败'))
    },
    [prompts, showToast, fail]
  )

  // ---------------------------------------------------------------- projects
  const handleCreateProject = useCallback(
    async (input: { title: string; kind?: ProjectKind; coreIdea?: string; status?: ProjectStatus; papers?: string[] }) => {
      try {
        const created = await window.ideas.createProject(input)
        replaceProject(created)
        setActiveProjectId(created.id)
        setSelectedNodeId(created.nodes[0]?.id || null)
        void refreshVaultGit()
        showToast(`已创建「${created.title}」`)
        return created
      } catch (err) {
        fail(err, '创建失败')
        return null
      }
    },
    [replaceProject, refreshVaultGit, showToast, fail]
  )

  const handleUpdateProject = useCallback(
    async (projectId: string, patch: { title?: string; coreIdea?: string; status?: ProjectStatus }) => {
      try {
        replaceProject(await window.ideas.updateProject(projectId, patch))
        void refreshVaultGit()
      } catch (err) {
        fail(err, '保存失败')
      }
    },
    [replaceProject, refreshVaultGit, fail]
  )

  const handleDeleteProject = useCallback(
    async (proj: ProjectRecord) => {
      const choice = await window.ideas.confirm({
        type: 'warning',
        message: `删除「${proj.title}」？`,
        detail: `整个课题文件夹（${proj.nodes.length} 个节点及附件）会移到废纸篓，可从废纸篓恢复。`,
        buttons: ['移到废纸篓', '取消'],
        defaultId: 1,
        cancelId: 1
      })
      if (choice !== 0) return
      try {
        await window.ideas.deleteProject(proj.id)
        delete historyRef.current[proj.id]
        setProjects((prev) => prev.filter((p) => p.id !== proj.id))
        projectEpoch.current++
        if (activeProjectId === proj.id) setActiveProjectId(null)
        void refreshVaultGit()
        showToast(`已将「${proj.title}」移到废纸篓`)
      } catch (err) {
        fail(err, '删除失败')
      }
    },
    [activeProjectId, refreshVaultGit, showToast, fail]
  )

  const handleBindCodeRepo = useCallback(async () => {
    if (!activeProject) return
    try {
      const updated = await window.ideas.bindRepo(activeProject.id)
      if (!updated) return
      replaceProject(updated)
      showToast(`已绑定：${updated.gitRepoPath?.split('/').pop()}`)
    } catch (err) {
      fail(err, '绑定失败')
    }
  }, [activeProject, replaceProject, showToast, fail])

  const handleTrustRepo = useCallback(async () => {
    if (!activeProject) return
    try {
      const updated = await window.ideas.trustRepo(activeProject.id)
      if (updated) {
        replaceProject(updated)
        showToast('已授权访问该目录')
      }
    } catch (err) {
      fail(err)
    }
  }, [activeProject, replaceProject, showToast, fail])

  const handleUnbindRepo = useCallback(async () => {
    if (!activeProject) return
    const choice = await window.ideas.confirm({
      message: '解除绑定代码目录？',
      detail: '只是取消关联，不会删除目录里的任何文件。',
      buttons: ['解除绑定', '取消'],
      defaultId: 1,
      cancelId: 1
    })
    if (choice !== 0) return
    try {
      replaceProject(await window.ideas.unbindRepo(activeProject.id))
    } catch (err) {
      fail(err)
    }
  }, [activeProject, replaceProject, fail])

  // ---------------------------------------------------------------- nodes & canvas
  const codeAnchor = useCallback(
    (fallback?: ResearchNode | null): { gitBranch?: string; gitCommit?: string } =>
      codeGit?.isRepo && codeGit.headHash
        ? { gitBranch: codeGit.detached ? undefined : codeGit.branch, gitCommit: codeGit.headHash }
        : { gitBranch: fallback?.gitBranch, gitCommit: fallback?.gitCommit },
    [codeGit]
  )

  const childPosition = useCallback(
    (parent: ResearchNode): CanvasNodePosition => {
      if (!activeProject) return { x: 120, y: 160 }
      const parentPos = activeProject.canvas.positions[parent.id] || { x: 120, y: 160 }
      const siblings = activeProject.nodes.filter((n) => n.parents.includes(parent.id))
      if (activeProject.kind === 'mindmap') {
        const lastSib = siblings[siblings.length - 1]
        const lastPos = lastSib ? activeProject.canvas.positions[lastSib.id] : undefined
        const start = lastPos
          ? { x: lastPos.x, y: lastPos.y + MINDMAP_NODE_H + 20 }
          : { x: parentPos.x + MINDMAP_BRANCH_W + 72, y: parentPos.y }
        return nearbyMindmap(activeProject.canvas.positions, start)
      }
      const siblingCount = siblings.length
      return (activeProject.canvas.direction || 'LR') === 'LR'
        ? { x: parentPos.x + 420, y: parentPos.y + siblingCount * 250 - (siblingCount > 0 ? 40 : 0) }
        : { x: parentPos.x + siblingCount * 390, y: parentPos.y + 280 }
    },
    [activeProject]
  )

  const createNode = useCallback(
    async (input: Omit<Parameters<typeof window.ideas.createNode>[0], 'projectId'>, inlineEdit = true) => {
      if (!activeProject) return null
      const res = await mutate(() => window.ideas.createNode({ ...input, projectId: activeProject.id }))
      if (res) {
        setSelectedNodeId(res.nodeId)
        if (inlineEdit) setInlineEditNodeId(res.nodeId)
      }
      return res
    },
    [activeProject, mutate]
  )

  const handleCreateNodeAt = useCallback(
    async (pos?: CanvasNodePosition, parentId?: string, action?: 'idea' | 'work' | 'trigger') => {
      if (!activeProject) return
      const parent = parentId ? activeProject.nodes.find((n) => n.id === parentId) : undefined
      const research = activeProject.kind === 'research'
      if (research && parent && action === 'trigger' && isWork(parent)) {
        const ownerIdea = owners(activeProject, parent)[0]
        await createNode({
          title: '新方案',
          type: 'hypothesis',
          parents: ownerIdea ? [ownerIdea.id] : [],
          deriveFrom: ownerIdea?.id,
          triggeredBy: [parent.id],
          papers: ownerIdea ? [...ownerIdea.papers] : [],
          ...codeAnchor(),
          position: pos
        })
        return
      }
      const work = research && parent && (action === 'work' || isWork(parent))
      await createNode({
        title: !research ? '新节点' : work ? '新工作' : parent ? '新方案' : '新想法',
        type: work ? 'experiment' : 'hypothesis',
        parents: parentId ? [parentId] : [],
        deriveFrom: research && !work ? parentId : undefined,
        papers: research ? [] : parent?.papers,
        ...(research ? codeAnchor() : {}),
        position: pos ?? (!research && parent ? childPosition(parent) : undefined)
      })
    },
    [activeProject, createNode, codeAnchor, childPosition]
  )

  const handleForkNode = useCallback(
    (parent: ResearchNode, action?: 'idea' | 'work') => handleCreateNodeAt(undefined, parent.id, action),
    [handleCreateNodeAt]
  )

  const handleTriggerIdeaFromWork = useCallback(
    (workNode: ResearchNode) => handleCreateNodeAt(undefined, workNode.id, 'trigger'),
    [handleCreateNodeAt]
  )

  const handleCreateDiscussion = useCallback(
    async (anchor?: ResearchNode | null, pos?: CanvasNodePosition) => {
      if (!activeProject) return
      const targetId = anchor
        ? isDiscussion(anchor)
          ? anchor.parents[0]
          : anchor.id
        : undefined
      await createNode({
        title: '讨论记录',
        type: 'discussion',
        parents: targetId ? [targetId] : [],
        papers: [],
        body: '',
        position: targetId ? undefined : pos
      })
    },
    [activeProject, createNode]
  )

  const handleAddSiblingNode = useCallback(
    async (node: ResearchNode) => {
      if (!activeProject) return
      const nodePos = activeProject.canvas.positions[node.id] || { x: 120, y: 160 }
      const research = activeProject.kind === 'research'
      let position: CanvasNodePosition
      if (!research) {
        position = nearbyMindmap(activeProject.canvas.positions, { x: nodePos.x, y: nodePos.y + MINDMAP_NODE_H + 20 })
      } else {
        const verticalStack = !isWork(node)
        const start = verticalStack ? { x: nodePos.x, y: nodePos.y + 250 } : { x: nodePos.x + 416, y: nodePos.y }
        position = nearby(
          activeProject.canvas.positions,
          activeProject.nodes,
          start,
          verticalStack ? 'down' : 'right',
          190,
          undefined,
          verticalStack ? 'vertical' : 'horizontal'
        )
      }
      await createNode({
        title: !research ? '新主题' : isWork(node) ? '平行工作' : '新想法',
        type: node.type,
        parents: research && !isWork(node) ? [] : [...node.parents],
        papers: isWork(node) ? [] : [...node.papers],
        body: '',
        ...(research ? codeAnchor(node) : {}),
        position
      })
    },
    [activeProject, createNode, codeAnchor]
  )

  const handlePasteChildNode = useCallback(
    async (parent: ResearchNode) => {
      if (!activeProject) return
      const raw = (await window.ideas.readClipboard()).trim()
      if (!raw) {
        showToast('剪贴板为空')
        return
      }
      const firstLine = raw
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
        .find(Boolean)
      const title = (firstLine || 'AI 讨论记录').slice(0, 44)
      const res = await createNode(
        {
          title,
          type: 'discussion',
          parents: [parent.id],
          papers: [],
          body: raw,
          ...(activeProject.kind === 'research' ? codeAnchor(parent) : {}),
          position: activeProject.kind === 'research' ? undefined : childPosition(parent)
        },
        false
      )
      if (res) showToast(`已从剪贴板新建子节点「${title.slice(0, 18)}」`)
    },
    [activeProject, createNode, codeAnchor, childPosition, showToast]
  )

  const handlePatchNode = useCallback(
    async (nodeId: string, patch: NodePatch, label: string) => {
      if (!activeProject) return
      await mutate(() => window.ideas.patchNode(activeProject.id, nodeId, {
        ...patch, expect: patch.set ? patch.expect ?? activeProject.nodes.find((n) => n.id === nodeId)?.rev : undefined
      }, label))
    },
    [activeProject, mutate]
  )

  const handleSetNodesFrozen = useCallback(
    async (nodeIds: string[], frozen: boolean) => {
      if (!activeProject || nodeIds.length === 0) return
      const res = await mutate(() => window.ideas.setNodesFrozen(activeProject.id, nodeIds, frozen))
      if (res && res.record.nodes.length > 0) {
        showToast(frozen ? `已冻结 ${res.record.nodes.length} 个节点（⌘Z 可撤销）` : `已解冻 ${res.record.nodes.length} 个节点`)
      }
    },
    [activeProject, mutate, showToast]
  )

  const handleOpenNodeFromTable = useCallback((projectId: string, nodeId: string, openEditor = false) => {
    setActiveProjectId(projectId)
    setView('canvas')
    setSelectedNodeId(nodeId)
    setFocusNode({ nodeId, nonce: Date.now() })
    if (openEditor) setEditingTarget({ projectId, id: nodeId })
  }, [])

  const handleResolveProposal = useCallback(
    async (projectId: string, node: ResearchNode, decision: 'apply' | 'dismiss') => {
      const prop = node.proposal
      if (!prop) return
      if (decision === 'dismiss') {
        const res = await mutate(() =>
          window.ideas.patchNode(projectId, node.id, { expect: node.rev, set: { proposal: null } }, '保留原状（忽略建议）')
        )
        if (res) showToast('已保留原状并移出待复核')
        return
      }
      if (prop.action === 'freeze' || prop.action === 'unfreeze') {
        const freeze = prop.action === 'freeze'
        const res = await mutate(() =>
          window.ideas.patchNode(
            projectId,
            node.id,
            { expect: node.rev, set: { frozen: freeze, proposal: null } },
            freeze ? '确认冻结' : '确认解冻'
          )
        )
        if (res) showToast(freeze ? '已确认冻结（保留原状态，⌘Z 可撤销）' : '已确认解冻')
        return
      }
      if (prop.action === 'adopt') {
        const res = await mutate(() =>
          window.ideas.patchNode(projectId, node.id, { expect: node.rev, set: { status: 'merged', proposal: null } }, '确认采纳')
        )
        if (res) showToast('已确认采纳')
        return
      }
      if (prop.action === 'abandon') {
        const reason = prop.summary.trim() || node.failureReason || '经复核决定放弃'
        const res = await mutate(() =>
          window.ideas.patchNode(
            projectId,
            node.id,
            { expect: node.rev, set: { status: 'abandoned', failureReason: reason, proposal: null } },
            '确认放弃'
          )
        )
        if (res) showToast('已确认放弃并记录原因')
        return
      }
      // branch / revisit / review: clear proposal and jump to node on canvas
      const res = await mutate(() =>
        window.ideas.patchNode(projectId, node.id, { expect: node.rev, set: { proposal: null } }, '处理待复核建议')
      )
      if (res) {
        if (prop.action === 'branch' || prop.action === 'revisit') {
          handleOpenNodeFromTable(projectId, node.id, false)
          showToast(prop.action === 'branch' ? '已定位到节点，按 Tab 可另起新版本' : '已定位到节点')
        } else {
          showToast('已标记为已阅')
        }
      }
    },
    [mutate, showToast, handleOpenNodeFromTable]
  )

  const handleSaveNode = useCallback(
    async (draft: ResearchNode, baseRev: string) => {
      try {
        const res = await window.ideas.saveNode(draft.projectId, draft, baseRev)
        if (res.ok) applyMutation(res)
        return res
      } catch (err) {
        fail(err, '保存失败')
        return null
      }
    },
    [applyMutation, fail]
  )

  const handleUpdateCanvas = useCallback(
    async (patch: CanvasPatch, label: string, undoable = true) => {
      if (!activeProject) return
      await mutate(() => window.ideas.updateCanvas(activeProject.id, patch, label), undoable)
    },
    [activeProject, mutate]
  )

  const handleSetViewport = useCallback(
    (vp: CanvasViewport) => {
      if (activeProject) {
        const id = activeProject.id
        projectEpoch.current++
        setProjects((all) => all.map((p) => p.id === id ? { ...p, canvas: { ...p.canvas, viewport: vp } } : p))
        void window.ideas.setViewport(id, vp).catch((err) => fail(err, '保存视口失败'))
      }
    },
    [activeProject, fail]
  )

  const handleDeleteCanvasItems = useCallback(
    async (payload: { researchIds: string[]; paperIds: string[]; sectionIds: string[] }) => {
      if (!activeProject) return
      const res = await mutate(() =>
        window.ideas.deleteCanvasItems(activeProject.id, { nodeIds: payload.researchIds, paperIds: payload.paperIds, sectionIds: payload.sectionIds })
      )
      if (!res) return
      if (selectedNodeId && payload.researchIds.includes(selectedNodeId)) setSelectedNodeId(null)
      if (editingNodeId && payload.researchIds.includes(editingNodeId)) setEditingTarget(null)
      showToast(payload.researchIds.length > 0 ? '已删除（文件在废纸篓，⌘Z 可撤销）' : '已移除（⌘Z 可撤销）')
    },
    [activeProject, mutate, selectedNodeId, editingNodeId, showToast]
  )

  const handleDeleteNode = useCallback(
    (nodeId: string) => handleDeleteCanvasItems({ researchIds: [nodeId], paperIds: [], sectionIds: [] }),
    [handleDeleteCanvasItems]
  )

  const handleLinkNodes = useCallback(
    async (parentId: string, childId: string) => {
      if (!activeProject || parentId === childId) return
      const src = activeProject.nodes.find((n) => n.id === parentId)
      const dst = activeProject.nodes.find((n) => n.id === childId)
      if (!src || !dst) return
      if (activeProject.kind === 'research') {
        if (isDiscussion(src) && !isDiscussion(dst)) {
          if (src.parents.includes(dst.id)) return
          await handlePatchNode(src.id, { addParents: [dst.id] }, '关联讨论')
          return
        }
        if (!isDiscussion(src) && isDiscussion(dst)) {
          if (dst.parents.includes(src.id)) return
          await handlePatchNode(dst.id, { addParents: [src.id] }, '关联讨论')
          return
        }
        if (isWork(src) && !isWork(dst)) {
          if ((dst.triggeredBy ?? []).includes(src.id)) return
          await handlePatchNode(dst.id, { addTriggers: [src.id] }, '关联触发工作')
          return
        }
      }
      if (dst.parents.includes(parentId)) return
      await handlePatchNode(childId, { addParents: [parentId] }, '连线')
    },
    [activeProject, handlePatchNode]
  )

  const handleUnlinkNodes = useCallback(
    (parentId: string, childId: string) => handlePatchNode(childId, { removeParents: [parentId] }, '断开连线'),
    [handlePatchNode]
  )

  const handleUnlinkTrigger = useCallback(
    (workId: string, ideaId: string) => handlePatchNode(ideaId, { removeTriggers: [workId] }, '断开触发虚线'),
    [handlePatchNode]
  )

  const handleLinkPaperToNode = useCallback(
    (paperId: string, nodeId: string) => handlePatchNode(nodeId, { addPapers: [paperId] }, '关联论文'),
    [handlePatchNode]
  )

  const handleUnlinkPaperFromNode = useCallback(
    (paperId: string, nodeId: string) => handlePatchNode(nodeId, { removePapers: [paperId] }, '取消关联论文'),
    [handlePatchNode]
  )

  const handlePinPaperAt = useCallback(
    async (paperId: string, x: number, y: number) => {
      if (activeProject?.canvas.pinnedPapers.includes(paperId)) return
      await handleUpdateCanvas({ pinPapers: [paperId], positions: { [`paper:${paperId}`]: { x, y } } }, '添加论文卡片')
    },
    [activeProject, handleUpdateCanvas]
  )

  const handleUnpinPaper = useCallback((paperId: string) => handleUpdateCanvas({ unpinPapers: [paperId] }, '移出论文卡片'), [handleUpdateCanvas])

  const handleCopyBranchContext = useCallback(
    async (nodeId: string) => {
      if (!activeProject) return
      try {
        const { markdown, tokens } = await window.ideas.compileBranchContext(activeProject.id, nodeId)
        if (!markdown) return
        await window.ideas.copyText(markdown)
        showToast(`已复制分支上下文给 AI（约 ${formatTokens(tokens)} tokens）`)
      } catch (err) {
        fail(err, '复制失败')
      }
    },
    [activeProject, showToast, fail]
  )

  /**
   * Files dropped on the canvas. Onto a card: images go into its body, videos into its attachments,
   * PDFs are imported and linked to it. Onto empty space: images / videos become a new node and
   * PDFs become paper cards.
   */
  const handleDropFiles = useCallback(
    async (files: File[], pos: CanvasNodePosition, targetNodeId?: string) => {
      if (!activeProject) return
      const target = targetNodeId ? activeProject.nodes.find((n) => n.id === targetNodeId) : undefined
      const visuals = files.filter((f) => isImageFile(f) || isVideoFile(f))
      const pdfs = files.filter(isPdfFile)
      const docs = files.filter((file) => /\.(md|markdown)$/i.test(file.name))
      const skipped = files.length - visuals.length - pdfs.length - docs.length
      for (const file of docs) {
        const res = await mutate(() => window.ideas.importIdea(activeProject.id, file, pos))
        if (res) {
          setSelectedNodeId(res.nodeId)
          showToast(res.record.nodes.length ? '已导入 ' + file.name : '来源已导入，已选中原卡')
        }
      }
      if (visuals.length > 0) {
        try {
          const media: MediaAttachment[] = []
          const imageLines: string[] = []
          for (const f of visuals) {
            const image = isImageFile(f)
            const rel = await window.ideas.saveProjectAsset(activeProject.id, await fileBytes(f), image ? imageExt(f) : extOf(f.name), f.name)
            if (image) imageLines.push(`![${f.name}](${rel})`)
            else media.push({ label: f.name, path: rel, kind: 'video' })
          }
          if (target) {
            const body = imageLines.length > 0 ? `${target.body}\n\n${imageLines.join('\n\n')}\n` : undefined
            const res = await mutate(() =>
              window.ideas.patchNode(
                activeProject.id,
                target.id,
                { expect: target.rev, set: { ...(body !== undefined ? { body } : {}), ...(media.length > 0 ? { media: [...target.media, ...media] } : {}) } },
                '添加素材'
              )
            )
            if (res) showToast(`已附加到「${target.title.slice(0, 18)}」`)
          } else {
            await createNode(
              {
                title: visuals[0].name.replace(/\.[^.]+$/, '').slice(0, 40) || '新素材',
                type: 'experiment',
                parents: [],
                papers: [],
                body: imageLines.join('\n\n'),
                media,
                ...(activeProject.kind === 'research' ? codeAnchor(null) : {}),
                position: pos
              },
              false
            )
          }
        } catch (err) {
          fail(err, '导入图片失败')
        }
      }
      for (const [i, f] of pdfs.entries()) {
        try {
          const { paper, existed } = await window.ideas.importPdf(await fileBytes(f), f.name)
          setPapers(await window.ideas.listPapers())
          await handlePinPaperAt(paper.id, pos.x - (target ? 300 : 0) + i * 30, pos.y + (visuals.length > 0 && !target ? 200 : 0) + i * 130)
          if (target) await handlePatchNode(target.id, { addPapers: [paper.id] }, '关联论文')
          showToast(existed ? `论文已在库中：${paper.title.slice(0, 30)}` : `已导入论文：${paper.title.slice(0, 30)}`)
        } catch (err) {
          fail(err, `无法导入 ${f.name}`)
        }
      }
      if (skipped > 0) showToast(`${skipped} 个文件类型不支持（支持 Markdown、图片、视频、PDF）`)
    },
    [activeProject, mutate, createNode, codeAnchor, handlePinPaperAt, handlePatchNode, showToast, fail]
  )

  // ---------------------------------------------------------------- papers
  const handleSavePaper = useCallback(
    async (input: SavePaperIdeaInput, baseRev: string) => {
      try {
        const res = await window.ideas.savePaper(input, baseRev)
        paperEpoch.current++
        const latest = res.ok ? res.paper : res.current
        setPapers((prev) => prev.map((p) => p.id === latest.id ? latest : p))
        return res
      } catch (err) {
        fail(err, '保存失败')
        return null
      }
    },
    [fail]
  )

  const handlePatchPaper = useCallback(
    async (paperId: string, patch: PaperPatch) => {
      try {
        const latest = await window.ideas.patchPaper(paperId, patch)
        paperEpoch.current++
        setPapers((prev) => prev.map((p) => p.id === latest.id ? latest : p))
      } catch (err) {
        fail(err, '保存失败')
      }
    },
    [fail]
  )

  const handleImportArxiv = useCallback(
    async (raw: string) => {
      try {
        const { paper, existed } = await window.ideas.importArxiv(raw)
        setPapers(await window.ideas.listPapers())
        showToast(existed ? `已在库中（笔记保持不变）：${paper.title.slice(0, 28)}` : `已导入：${paper.title.slice(0, 28)}`)
        return true
      } catch (err) {
        fail(err, 'arXiv 导入失败')
        return false
      }
    },
    [showToast, fail]
  )

  const handleTurnPaperIntoProject = useCallback(
    async (paper: PaperRecord) => {
      const created = await handleCreateProject({
        title: paper.titleZh || paper.title.slice(0, 36),
        kind: 'research',
        coreIdea: paper.idea.limitations || paper.idea.keyMechanism || '',
        status: 'idea',
        papers: [paper.id]
      })
      if (created) {
        setActiveProjectId(created.id)
        setView('canvas')
      }
    },
    [handleCreateProject]
  )

  // ---------------------------------------------------------------- git
  const handleBindCommitToNode = useCallback(
    async (commitHash: string, branchName: string) => {
      if (!selectedNode) return
      await handlePatchNode(selectedNode.id, { set: { gitCommit: commitHash, gitBranch: branchName || null } }, '锚定 Commit')
      showToast(`已锚定 ${commitHash.slice(0, 7)}`)
    },
    [selectedNode, handlePatchNode, showToast]
  )

  const handleCheckout = useCallback(
    async (repo: RepoRef, branch: string) => {
      try {
        await window.ideas.gitCheckout(repo, branch)
        await reloadGit()
        showToast(`已切换到 ${branch}`)
      } catch (err) {
        fail(err, '切换分支失败')
        await reloadGit()
      }
    },
    [reloadGit, showToast, fail]
  )

  const handleCommit = useCallback(
    async (repo: RepoRef, message: string, files?: string[]) => {
      try {
        const res = await window.ideas.gitCommit(repo, message, files)
        await reloadGit()
        showToast(res.committed ? '已提交' : res.output)
        return res.committed
      } catch (err) {
        fail(err, '提交失败')
        return false
      }
    },
    [reloadGit, showToast, fail]
  )

  const handleCreateBranch = useCallback(
    async (repo: RepoRef, name: string, startPoint: string) => {
      try {
        await window.ideas.gitCreateBranch(repo, name, startPoint)
        await reloadGit()
        showToast(`已从 ${startPoint.slice(0, 7)} 创建并切换到分支 ${name}`)
        return true
      } catch (err) {
        fail(err, '创建分支失败')
        return false
      }
    },
    [reloadGit, showToast, fail]
  )

  const handleInitVaultGit = useCallback(async () => {
    try {
      setVaultGit(await window.ideas.gitInit({ kind: 'vault' }))
      showToast('已初始化笔记库 Git')
    } catch (err) {
      fail(err, '初始化失败')
    }
  }, [showToast, fail])

  // ---------------------------------------------------------------- settings
  const setTheme = async (theme: ThemeMode): Promise<void> => {
    const next = await window.ideas.setTheme(theme)
    setSettings(next)
    applyTheme(next.theme)
  }

  const toggleTheme = (): void => {
    if (!settings) return
    const next: ThemeMode = settings.theme === 'dark' ? 'sepia' : 'dark'
    void setTheme(next)
  }

  const changeVault = async (): Promise<void> => {
    const next = await window.ideas.pickVault()
    if (!next) return
    projectEpoch.current++
    historyRef.current = {}
    setHistoryVersion((v) => v + 1)
    setActiveProjectId(null)
    setSelectedNodeId(null)
    setSettings(next)
    await reloadAll()
  }

  const changeShiori = async (): Promise<void> => {
    const next = await window.ideas.pickShiori()
    if (!next) return
    setSettings(next)
    setPapers(await window.ideas.listPapers())
  }

  const commitTitleRename = async (): Promise<void> => {
    const value = renamingTitle?.trim()
    setRenamingTitle(null)
    if (!activeProject || !value || value === activeProject.title) return
    await handleUpdateProject(activeProject.id, { title: value })
  }

  // ---------------------------------------------------------------- keyboard
  useEffect(
    () =>
      window.ideas.onEditAction((action) => {
        const active = document.activeElement as HTMLElement | null
        if (active?.closest('.monaco-editor')) {
          window.dispatchEvent(new CustomEvent('ideas:monaco-edit', { detail: action }))
          return
        }
        const inInput = Boolean(
          active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)
        )
        if (inInput) {
          void window.ideas.nativeEdit(action)
          return
        }
        if (!anyModalOpen && view === 'canvas' && !inlineEditNodeId) {
          void stepHistory(action)
        }
      }),
    [anyModalOpen, view, inlineEditNodeId, stepHistory]
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && showSettings) {
        e.preventDefault()
        setShowSettings(false)
        return
      }
      if (!e.metaKey || e.altKey || e.ctrlKey) return
      const target = e.target as HTMLElement | null
      const inInput = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable))
      const code = e.code
      if (code === 'KeyP' && !e.shiftKey && !editingNodeId && !openPaperId && !sidebarOverlayOpen) {
        e.preventDefault()
        setShowSearch((v) => !v)
        return
      }
      if (anyModalOpen) return
      if (code === 'Digit1' && !e.shiftKey && !inInput) {
        e.preventDefault()
        setView('papers')
      } else if (code === 'Digit2' && !e.shiftKey && !inInput) {
        e.preventDefault()
        if (activeProject) setView('canvas')
      } else if (code === 'Backslash' && !e.shiftKey && !inInput) {
        e.preventDefault()
        setGitSidebarOpen((v) => !v)
      } else if (view !== 'canvas' || inInput || inlineEditNodeId) {
        return
      } else if (code === 'KeyB' && !e.shiftKey && selectedNode) {
        e.preventDefault()
        void handleForkNode(selectedNode)
      } else if (e.shiftKey && code === 'KeyV' && selectedNode) {
        e.preventDefault()
        void handlePasteChildNode(selectedNode)
      } else if (e.shiftKey && code === 'KeyC' && selectedNode) {
        e.preventDefault()
        void handleCopyBranchContext(selectedNode.id)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [view, activeProject, selectedNode, inlineEditNodeId, showSettings, anyModalOpen, editingNodeId, openPaperId, sidebarOverlayOpen, handleForkNode, handlePasteChildNode, handleCopyBranchContext])

  useEffect(() => {
    if (view === 'papers') {
      setFocusNode(null)
      setInlineEditNodeId(null)
    }
  }, [view])

  const buildHandoffText = async (target = view === 'canvas' ? selectedNode : null): Promise<string> => {
    const { cli, skill } = await window.ideas.agentPaths()
    const ref = target
      ? '当前节点 ' + target.projectId + '/' + target.id + '。'
      : view === 'canvas' && activeProject
        ? '当前课题 ' + activeProject.id + '。'
        : ''
    return '请读取本机共享 Skill「' + skill + '」，使用 CLI「' + cli + '」。' + ref + '先用 brief 读当前判断与进展，再按需深读相关节点，按我的指示维护，在本会话反馈。'
  }

  const handleHandoffNodeById = async (projectId: string, nodeId: string): Promise<void> => {
    const proj = projects.find((p) => p.id === projectId)
    const node = proj?.nodes.find((n) => n.id === nodeId) ?? null
    await copyHandoff(node)
  }

  const copyHandoff = async (target = view === 'canvas' ? selectedNode : null) => {
    try {
      const text = await buildHandoffText(target)
      await window.ideas.copyText(text)
      showToast('已复制接手说明' + (target ? ' · ' + target.title : '') + '，粘贴到原会话即可')
    } catch (err) {
      fail(err, '复制失败')
    }
  }

  const handleCopyGuideInstruction = async (instruction: string, withHandoff: boolean): Promise<void> => {
    try {
      const text = withHandoff ? `${await buildHandoffText()}\n\n${instruction}` : instruction
      await window.ideas.copyText(text)
      showToast(withHandoff ? '已复制接手说明与指令' : '已复制指令')
    } catch (err) {
      fail(err, '复制失败')
    }
  }

  const openProjectCanvas = useCallback((projectId: string) => {
    setFocusNode(null)
    if (projectId !== activeProjectId) setSelectedNodeId(null)
    setActiveProjectId(projectId)
    setView('canvas')
  }, [activeProjectId])

  const handleUndo = useCallback(() => void stepHistory('undo'), [stepHistory])
  const handleRedo = useCallback(() => void stepHistory('redo'), [stepHistory])
  const handleEditNode = useCallback((id: string) => {
    setInlineEditNodeId(null)
    setSelectedNodeId(id)
    if (activeProject) setEditingTarget({ projectId: activeProject.id, id })
  }, [activeProject?.id])
  const handleClearInlineEdit = useCallback(() => setInlineEditNodeId(null), [])
  const handleFocusGitCommit = useCallback((hash: string) => {
    setFocusCommit({ hash, nonce: Date.now() })
    setGitSidebarOpen(true)
  }, [])

  return (
    <div className="app-shell">
      <header className="titlebar minimal-titlebar">
        <div className="titlebar-left">
          {view === 'canvas' && (
            <>
              <button className="back-link-btn" onClick={() => setView('papers')} title="返回总表 (⌘1)">
                <ArrowLeft size={14} />
                <span>{activeProject?.kind === 'mindmap' ? '导图' : '课题'}</span>
              </button>
              {activeProject && (
                <>
                  <span className="crumb-sep">/</span>
                  {renamingTitle !== null ? (
                    <input
                      className="crumb-title-input"
                      autoFocus
                      value={renamingTitle}
                      onChange={(e) => setRenamingTitle(e.target.value)}
                      onBlur={() => void commitTitleRename()}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return
                        if (e.key === 'Enter') void commitTitleRename()
                        if (e.key === 'Escape') setRenamingTitle(null)
                      }}
                    />
                  ) : (
                    <button className="crumb-title truncate" onClick={() => setRenamingTitle(activeProject.title)} title="点击重命名课题">
                      {activeProject.title}
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>

        <div className="titlebar-center" />

        <div className="titlebar-right">
          {view === 'canvas' && (
            <button
              className="toolbar-icon-btn"
              onClick={(e) => {
                e.currentTarget.blur()
                void copyHandoff()
              }}
              title="交给 Agent（复制当前目标、CLI 与共享 Skill 路径）"
            >
              <ClipboardCopy size={14} />
            </button>
          )}
          <button
            className="toolbar-icon-btn"
            onClick={(e) => {
              e.currentTarget.blur()
              setShowSearch(true)
            }}
            title="全局搜索 (⌘P)"
          >
            <Search size={15} />
          </button>
          {view === 'canvas' && (
            <button
              className={`toolbar-icon-btn ${gitSidebarOpen ? 'active' : ''}`}
              onClick={(e) => {
                e.currentTarget.blur()
                setGitSidebarOpen((v) => !v)
              }}
              title="切换右侧边栏 (⌘\)"
            >
              <PanelRight size={15} />
            </button>
          )}
          <button
            className="toolbar-icon-btn"
            onClick={(e) => {
              e.currentTarget.blur()
              toggleTheme()
            }}
            title={settings?.theme === 'dark' ? '切换到护眼模式' : '切换到深色模式'}
          >
            {settings?.theme === 'dark' ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          <button
            className={`toolbar-icon-btn ${showHelp ? 'active' : ''}`}
            onClick={(e) => {
              e.currentTarget.blur()
              setShowHelp(true)
            }}
            title="使用指南与 AI 协作"
          >
            <HelpCircle size={15} />
          </button>
          <button
            className="toolbar-icon-btn"
            onClick={(e) => {
              e.currentTarget.blur()
              setShowSettings(true)
            }}
            title="设置"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <main className="main-stage">
        {view === 'papers' && (
          <IdeaTableView
            projects={projects}
            papers={papers}
            prompts={prompts}
            activeProjectId={activeProject?.id || null}
            onOpenProjectCanvas={openProjectCanvas}
            onOpenNode={handleOpenNodeFromTable}
            onResolveProposal={handleResolveProposal}
            onHandoffNode={handleHandoffNodeById}
            onCreateProject={handleCreateProject}
            onUpdateProject={handleUpdateProject}
            onDeleteProject={handleDeleteProject}
            onPatchPaper={handlePatchPaper}
            onOpenPaper={setOpenPaperId}
            onTurnPaperIntoProject={handleTurnPaperIntoProject}
            onImportArxiv={handleImportArxiv}
            onSavePrompt={handleSavePrompt}
            onDeletePrompt={handleDeletePrompt}
            onToast={showToast}
          />
        )}

        {view === 'canvas' && !activeProject && (
          <div className="minimal-empty-card" style={{ margin: '80px auto' }}>
            <div className="minimal-empty-title">还没有课题</div>
            <button className="btn btn-primary btn-xs" onClick={() => setView('papers')}>
              返回总表新建
            </button>
          </div>
        )}

        {view === 'canvas' && activeProject && settings && (
          <div className="canvas-and-git">
            <CanvasView
              key={activeProject.id}
              project={activeProject}
              papers={papers}
              selectedNodeId={selectedNodeId}
              inlineEditNodeId={inlineEditNodeId}
              disableShortcuts={anyModalOpen}
              canUndo={canUndo}
              canRedo={canRedo}
              focusRequest={focusNode}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onSelectNode={setSelectedNodeId}
              onEditNode={handleEditNode}
              onClearInlineEdit={handleClearInlineEdit}
              onPatchNode={handlePatchNode}
              onSetNodesFrozen={handleSetNodesFrozen}
              onUpdateCanvas={handleUpdateCanvas}
              onSetViewport={handleSetViewport}
              onCreateNodeAt={handleCreateNodeAt}
              onForkNode={handleForkNode}
              onTriggerIdea={handleTriggerIdeaFromWork}
              onCreateDiscussion={handleCreateDiscussion}
              onPasteChildNode={handlePasteChildNode}
              onAddSiblingNode={handleAddSiblingNode}
              onOpenPaper={setOpenPaperId}
              onDeleteCanvasItems={handleDeleteCanvasItems}
              onLinkNodes={handleLinkNodes}
              onUnlinkNodes={handleUnlinkNodes}
              onUnlinkTrigger={handleUnlinkTrigger}
              onLinkPaperToNode={handleLinkPaperToNode}
              onUnlinkPaperFromNode={handleUnlinkPaperFromNode}
              onUnpinPaper={handleUnpinPaper}
              onPinPaperAt={handlePinPaperAt}
              onCopyBranchContext={handleCopyBranchContext}
              onFocusGitCommit={handleFocusGitCommit}
              onDropFiles={handleDropFiles}
              showCardMedia={settings.showCardMedia}
            />

            {gitSidebarOpen && (
              <GitSidebar
                project={activeProject}
                vaultPath={settings.vaultPath}
                codeGit={codeGit}
                vaultGit={vaultGit}
                selectedNode={selectedNode}
                focusCommit={focusCommit}
                width={gitSidebarWidth}
                onResizeWidth={setGitSidebarWidth}
                onBindCodeRepo={handleBindCodeRepo}
                onTrustRepo={handleTrustRepo}
                onUnbindRepo={handleUnbindRepo}
                onRefreshGit={reloadGit}
                onBindCommitToNode={handleBindCommitToNode}
                onCheckout={handleCheckout}
                onCommit={handleCommit}
                onCreateBranch={handleCreateBranch}
                onInitVaultGit={handleInitVaultGit}
                onFocusCanvasNode={(nodeId) => {
                  setSelectedNodeId(nodeId)
                  setFocusNode({ nodeId, nonce: Date.now() })
                }}
                onOverlayChange={setSidebarOverlayOpen}
                onToast={showToast}
              />
            )}
          </div>
        )}
      </main>

      {editingNode && activeProject && (
        <CardEditorModal
          key={editingNode.projectId + '/' + editingNode.id}
          node={editingNode}
          project={activeProject}
          projectDir={activeProject.dirPath}
          onNavigate={(id) => {
            setEditingTarget({ projectId: activeProject.id, id })
            setSelectedNodeId(id)
          }}
          onHandoff={() => copyHandoff(editingNode)}
          onSave={handleSaveNode}
          onResolveProposal={(n, decision) => handleResolveProposal(activeProject.id, n, decision)}
          onDelete={handleDeleteNode}
          onFork={handleForkNode}
          onCopyBranchContext={handleCopyBranchContext}
          onClose={() => setEditingTarget(null)}
          onToast={showToast}
        />
      )}

      {openPaper && settings && (
        <PaperDetailDrawer
          paper={openPaper}
          vaultPapersDir={`${settings.vaultPath}/papers`}
          onSave={handleSavePaper}
          onTurnIntoProject={view === 'papers' ? (p) => void handleTurnPaperIntoProject(p) : undefined}
          onClose={() => setOpenPaperId(null)}
          onToast={showToast}
        />
      )}

      {showSearch && (
        <GlobalSearch
          projects={projects}
          papers={papers}
          prompts={prompts}
          onClose={() => setShowSearch(false)}
          onOpenProject={openProjectCanvas}
          onOpenNode={(projectId, nodeId) => {
            setActiveProjectId(projectId)
            setView('canvas')
            setSelectedNodeId(nodeId)
            setFocusNode({ nodeId, nonce: Date.now() })
          }}
          onOpenPaper={setOpenPaperId}
          onCopyPrompt={handleCopyPromptById}
        />
      )}

      {showSettings && settings && (
        <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>设置</h3>
              <button className="icon-btn" onClick={() => setShowSettings(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field-group">
                <label>Markdown Vault 目录</label>
                <div className="inline-form">
                  <input type="text" readOnly value={settings.vaultPath} />
                  <button className="btn btn-secondary btn-xs" onClick={() => void changeVault()}>
                    更改
                  </button>
                  <button className="btn btn-ghost btn-xs" onClick={() => window.ideas.openPath(settings.vaultPath).catch((err) => fail(err))}>
                    <FolderOpen size={13} />
                  </button>
                </div>
              </div>
              <div className="field-group">
                <label>Shiori 论文库目录</label>
                <div className="inline-form">
                  <input type="text" readOnly value={settings.shioriPath} />
                  <button className="btn btn-secondary btn-xs" onClick={() => void changeShiori()}>
                    更改
                  </button>
                </div>
              </div>
              <div className="field-group">
                <label>画布卡片上的图片 / 视频</label>
                <div className="segmented-control full">
                  {(
                    [
                      [true, '展开显示缩略图'],
                      [false, '收起（只显示数量）']
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={label}
                      className={`seg-btn ${settings.showCardMedia === value ? 'active' : ''}`}
                      onClick={async () => setSettings(await window.ideas.setShowCardMedia(value))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field-group">
                <label>AI 协作规则与 CLI（挂载于当前 Vault 的 .ideas/）</label>
                <div className="inline-form" style={{ flexWrap: 'wrap' }}>
                  <button className="btn btn-secondary btn-xs" onClick={() => void copyHandoff()}>
                    <ClipboardCopy size={12} /> 复制接手说明
                  </button>
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      setShowSettings(false)
                      setAgentConfigTab('skill')
                    }}
                  >
                    <FileCode2 size={12} /> 编辑 SKILL 规则
                  </button>
                  <button
                    className="btn btn-ghost btn-xs"
                    onClick={() => {
                      setShowSettings(false)
                      setAgentConfigTab('cli')
                    }}
                  >
                    <Terminal size={12} /> 查看 CLI 参考
                  </button>
                </div>
              </div>
              <div className="field-group">
                <label>外观模式</label>
                <div className="segmented-control full">
                  {(
                    [
                      ['sepia', '护眼'],
                      ['dark', '深色']
                    ] as const
                  ).map(([mode, label]) => (
                    <button key={mode} className={`seg-btn ${settings.theme === mode ? 'active' : ''}`} onClick={() => void setTheme(mode)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {showHelp && (
        <HelpGuideModal
          activeTargetLabel={
            view === 'canvas' && selectedNode
              ? `节点「${selectedNode.title}」`
              : view === 'canvas' && activeProject
                ? `${activeProject.kind === 'mindmap' ? '导图' : '课题'}「${activeProject.title}」`
                : undefined
          }
          onCopyInstruction={handleCopyGuideInstruction}
          onOpenAgentConfig={(t) => setAgentConfigTab(t)}
          onClose={() => setShowHelp(false)}
        />
      )}

      {agentConfigTab && (
        <AgentConfigModal
          initialTab={agentConfigTab}
          onClose={() => setAgentConfigTab(null)}
          onToast={showToast}
        />
      )}

      {toast && (
        <div key={toast.id} className="toast-pill">
          {toast.msg}
        </div>
      )}
    </div>
  )
}
