import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  FolderOpen,
  Moon,
  PanelRight,
  Settings,
  Sun,
  X
} from 'lucide-react'
import type {
  AppSettings,
  CanvasNodePosition,
  CanvasState,
  GitRepoSummary,
  MainViewMode,
  PaperIdeaFields,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  ResearchNode,
  ThemeMode
} from '../../shared/types'
import { CanvasView } from './components/CanvasView'
import { CardEditorModal } from './components/CardEditorModal'
import { GitSidebar } from './components/GitSidebar'
import { IdeaTableView } from './components/IdeaTableView'
import { PaperDetailDrawer } from './components/PaperDetailDrawer'

interface CanvasSnapshot {
  nodes: ResearchNode[]
  canvas: CanvasState
}

function cloneSnapshot(project: ProjectRecord): CanvasSnapshot {
  return {
    nodes: structuredClone(project.nodes),
    canvas: structuredClone(project.canvas)
  }
}

function applyTheme(theme: ThemeMode): void {
  if (theme === 'system') {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  } else {
    document.documentElement.dataset.theme = theme
  }
}

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [view, setView] = useState<MainViewMode>('papers')
  const [papers, setPapers] = useState<PaperRecord[]>([])
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null)
  const [inlineEditNodeId, setInlineEditNodeId] = useState<string | null>(null)
  const [canvasPaperId, setCanvasPaperId] = useState<string | null>(null)
  const [sidebarOverlayOpen, setSidebarOverlayOpen] = useState(false)

  const [codeGit, setCodeGit] = useState<GitRepoSummary | null>(null)
  const [vaultGit, setVaultGit] = useState<GitRepoSummary | null>(null)
  const [focusCommitHash, setFocusCommitHash] = useState<string | null>(null)

  const [gitSidebarOpen, setGitSidebarOpen] = useState(true)
  const [gitSidebarWidth, setGitSidebarWidth] = useState(310)
  const [showSettings, setShowSettings] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  // Per-project Undo / Redo stacks for Canvas operations (⌘Z / ⇧⌘Z)
  const historyRef = useRef<
    Record<string, { past: CanvasSnapshot[]; future: CanvasSnapshot[] }>
  >({})
  const [, setHistoryVersion] = useState(0)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 2000)
    return () => clearTimeout(t)
  }, [toast])

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || projects[0] || null,
    [projects, activeProjectId]
  )

  const selectedNode = useMemo(
    () => activeProject?.nodes.find((n) => n.id === selectedNodeId) || null,
    [activeProject, selectedNodeId]
  )

  const editingNode = useMemo(
    () => activeProject?.nodes.find((n) => n.id === editingNodeId) || null,
    [activeProject, editingNodeId]
  )

  const canvasOpenPaper = useMemo(
    () => (canvasPaperId ? papers.find((p) => p.id === canvasPaperId) || null : null),
    [papers, canvasPaperId]
  )

  const anyModalOpen = Boolean(
    editingNodeId || showSettings || sidebarOverlayOpen || canvasPaperId
  )

  const pushUndoSnapshot = useCallback((project: ProjectRecord | null) => {
    if (!project) return
    const bucket = historyRef.current[project.id] || { past: [], future: [] }
    bucket.past = [...bucket.past.slice(-39), cloneSnapshot(project)]
    bucket.future = []
    historyRef.current[project.id] = bucket
    setHistoryVersion((v) => v + 1)
  }, [])

  const handleUndo = useCallback(async () => {
    if (!activeProject) return
    const bucket = historyRef.current[activeProject.id]
    if (!bucket || bucket.past.length === 0) return
    const prevSnap = bucket.past.pop()!
    bucket.future.push(cloneSnapshot(activeProject))
    setHistoryVersion((v) => v + 1)

    const restored = await window.ideas.restoreProjectSnapshot(
      activeProject.id,
      prevSnap.nodes,
      prevSnap.canvas
    )
    setProjects((prev) => prev.map((p) => (p.id === restored.id ? restored : p)))
    setSelectedNodeId((prev) => (prev && restored.nodes.some((n) => n.id === prev) ? prev : null))
    if (settings?.vaultPath) {
      window.ideas.getGitSummary(settings.vaultPath, 80).then(setVaultGit)
    }
    showToast('已撤销')
  }, [activeProject, settings?.vaultPath, showToast])

  const handleRedo = useCallback(async () => {
    if (!activeProject) return
    const bucket = historyRef.current[activeProject.id]
    if (!bucket || bucket.future.length === 0) return
    const nextSnap = bucket.future.pop()!
    bucket.past.push(cloneSnapshot(activeProject))
    setHistoryVersion((v) => v + 1)

    const restored = await window.ideas.restoreProjectSnapshot(
      activeProject.id,
      nextSnap.nodes,
      nextSnap.canvas
    )
    setProjects((prev) => prev.map((p) => (p.id === restored.id ? restored : p)))
    setSelectedNodeId((prev) => (prev && restored.nodes.some((n) => n.id === prev) ? prev : null))
    if (settings?.vaultPath) {
      window.ideas.getGitSummary(settings.vaultPath, 80).then(setVaultGit)
    }
    showToast('已重做')
  }, [activeProject, settings?.vaultPath, showToast])

  const canUndo = Boolean(
    activeProject && (historyRef.current[activeProject.id]?.past.length || 0) > 0
  )
  const canRedo = Boolean(
    activeProject && (historyRef.current[activeProject.id]?.future.length || 0) > 0
  )

  const reloadAll = useCallback(async () => {
    const [s, paperList, projectList] = await Promise.all([
      window.ideas.getSettings(),
      window.ideas.listPapers(),
      window.ideas.listProjects()
    ])
    setSettings(s)
    applyTheme(s.theme)
    setPapers(paperList)
    setProjects(projectList)
    setActiveProjectId((prev) =>
      prev && projectList.some((p) => p.id === prev) ? prev : projectList[0]?.id || null
    )
    const vg = await window.ideas.getGitSummary(s.vaultPath, 80)
    setVaultGit(vg)
  }, [])

  const reloadGit = useCallback(async () => {
    if (settings?.vaultPath) {
      const vg = await window.ideas.getGitSummary(settings.vaultPath, 80)
      setVaultGit(vg)
    }
    if (activeProject?.gitRepoPath) {
      const cg = await window.ideas.getGitSummary(activeProject.gitRepoPath, 120)
      setCodeGit(cg)
    } else {
      setCodeGit(null)
    }
  }, [settings?.vaultPath, activeProject?.gitRepoPath])

  useEffect(() => {
    reloadAll()
  }, [reloadAll])

  useEffect(() => {
    reloadGit()
  }, [reloadGit])

  // Auto-sync when Vault or Shiori files change externally (VS Code, Shiori, Agent, etc.)
  useEffect(() => {
    const unsubscribe = window.ideas.onExternalChange(async () => {
      if (editingNodeId) return
      const [paperList, projectList] = await Promise.all([
        window.ideas.listPapers(),
        window.ideas.listProjects()
      ])
      setPapers(paperList)
      setProjects(projectList)
      reloadGit()
    })
    return unsubscribe
  }, [editingNodeId, reloadGit])

  useEffect(() => {
    if (!activeProject) {
      setSelectedNodeId(null)
      setEditingNodeId(null)
      return
    }
    setSelectedNodeId((prev) =>
      prev && activeProject.nodes.some((n) => n.id === prev)
        ? prev
        : activeProject.nodes[0]?.id || null
    )
  }, [activeProject?.id])

  const refreshProjectsOnly = useCallback(async () => {
    const projectList = await window.ideas.listProjects()
    setProjects(projectList)
    if (settings?.vaultPath) {
      window.ideas.getGitSummary(settings.vaultPath, 80).then(setVaultGit)
    }
  }, [settings?.vaultPath])

  const handleCreateProject = useCallback(
    async (input: {
      title: string
      kind?: ProjectKind
      coreIdea?: string
      status?: ProjectStatus
      papers?: string[]
      gitRepoPath?: string
    }): Promise<ProjectRecord> => {
      const created = await window.ideas.createProject(input)
      await refreshProjectsOnly()
      setActiveProjectId(created.id)
      setSelectedNodeId(created.nodes[0]?.id || null)
      showToast(`已创建「${created.title}」`)
      return created
    },
    [refreshProjectsOnly, showToast]
  )

  const handleUpdateProject = useCallback(
    async (
      projectId: string,
      patch: {
        title?: string
        coreIdea?: string
        status?: ProjectStatus
        papers?: string[]
        gitRepoPath?: string
      }
    ) => {
      await window.ideas.updateProject(projectId, patch)
      await refreshProjectsOnly()
      if (patch.gitRepoPath !== undefined && projectId === activeProjectId) {
        const cg = patch.gitRepoPath
          ? await window.ideas.getGitSummary(patch.gitRepoPath, 120)
          : null
        setCodeGit(cg)
      }
    },
    [refreshProjectsOnly, activeProjectId]
  )

  const handleDeleteProject = useCallback(
    async (proj: ProjectRecord) => {
      if (!window.confirm(`确定删除「${proj.title}」及其全部节点文件吗？`)) return
      await window.ideas.deleteProject(proj.id)
      const nextList = await window.ideas.listProjects()
      setProjects(nextList)
      if (activeProjectId === proj.id) {
        setActiveProjectId(nextList[0]?.id || null)
      }
      showToast(`已删除「${proj.title}」`)
    },
    [activeProjectId, showToast]
  )

  const handleSaveCanvas = useCallback(
    async (canvas: CanvasState, recordUndo = false) => {
      if (!activeProject) return
      if (recordUndo) pushUndoSnapshot(activeProject)
      setProjects((prev) =>
        prev.map((p) => (p.id === activeProject.id ? { ...p, canvas } : p))
      )
      await window.ideas.saveCanvas(activeProject.id, canvas)
    },
    [activeProject, pushUndoSnapshot]
  )

  const handleCreateNodeAt = useCallback(
    async (pos: CanvasNodePosition, parentId?: string) => {
      if (!activeProject) return
      pushUndoSnapshot(activeProject)
      const parentNode = parentId ? activeProject.nodes.find((n) => n.id === parentId) : null
      const created = await window.ideas.createNode({
        projectId: activeProject.id,
        title: parentId ? '新分支' : '新节点',
        type: activeProject.kind === 'mindmap' ? 'hypothesis' : parentId ? 'experiment' : 'hypothesis',
        status: 'active',
        parents: parentId ? [parentId] : [],
        papers: parentNode ? [...parentNode.papers] : [],
        body: '',
        gitBranch: codeGit?.isRepo ? codeGit.branch : parentNode?.gitBranch,
        gitCommit: codeGit?.isRepo ? codeGit.headHash : parentNode?.gitCommit,
        position: pos
      })
      await refreshProjectsOnly()
      setSelectedNodeId(created.id)
      setInlineEditNodeId(created.id)
    },
    [activeProject, codeGit, pushUndoSnapshot, refreshProjectsOnly]
  )

  const handleForkNode = useCallback(
    async (parentNode: ResearchNode) => {
      if (!activeProject) return
      pushUndoSnapshot(activeProject)
      const parentPos = activeProject.canvas.positions[parentNode.id] || { x: 100, y: 160 }
      const siblingCount = activeProject.nodes.filter((n) => n.parents.includes(parentNode.id)).length
      const dir = activeProject.canvas.direction || 'LR'
      const pos =
        dir === 'LR'
          ? {
              x: parentPos.x + 330,
              y: parentPos.y + siblingCount * 144 - (siblingCount > 0 ? 30 : 0)
            }
          : { x: parentPos.x + siblingCount * 290, y: parentPos.y + 185 }

      const created = await window.ideas.createNode({
        projectId: activeProject.id,
        title: activeProject.kind === 'mindmap' ? '新分支' : '新思路',
        type: activeProject.kind === 'mindmap' ? 'hypothesis' : 'experiment',
        status: 'active',
        parents: [parentNode.id],
        papers: [...parentNode.papers],
        body: '',
        gitBranch: codeGit?.isRepo ? codeGit.branch : parentNode.gitBranch,
        gitCommit: codeGit?.isRepo ? codeGit.headHash : parentNode.gitCommit,
        position: pos
      })
      await refreshProjectsOnly()
      setSelectedNodeId(created.id)
      setInlineEditNodeId(created.id)
    },
    [activeProject, codeGit, pushUndoSnapshot, refreshProjectsOnly]
  )

  const handleAddSiblingNode = useCallback(
    async (node: ResearchNode) => {
      if (!activeProject) return
      pushUndoSnapshot(activeProject)
      const nodePos = activeProject.canvas.positions[node.id] || { x: 120, y: 160 }
      const dir = activeProject.canvas.direction || 'LR'
      const pos =
        dir === 'LR'
          ? { x: nodePos.x, y: nodePos.y + 140 }
          : { x: nodePos.x + 300, y: nodePos.y }

      const created = await window.ideas.createNode({
        projectId: activeProject.id,
        title: '同级节点',
        type: node.type,
        status: 'active',
        parents: [...node.parents],
        papers: [...node.papers],
        body: '',
        gitBranch: codeGit?.isRepo ? codeGit.branch : node.gitBranch,
        gitCommit: codeGit?.isRepo ? codeGit.headHash : node.gitCommit,
        position: pos
      })
      await refreshProjectsOnly()
      setSelectedNodeId(created.id)
      setInlineEditNodeId(created.id)
    },
    [activeProject, codeGit, pushUndoSnapshot, refreshProjectsOnly]
  )

  const handlePasteChildNode = useCallback(
    async (parentNode: ResearchNode) => {
      if (!activeProject) return
      const raw = (await window.ideas.readClipboard()).trim()
      if (!raw) {
        showToast('剪贴板为空')
        return
      }
      pushUndoSnapshot(activeProject)

      // Extract clean title from first non-empty line
      const firstLine = raw
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
        .find(Boolean)
      const title = (firstLine || 'AI 讨论记录').slice(0, 44)

      const parentPos = activeProject.canvas.positions[parentNode.id] || { x: 100, y: 160 }
      const siblingCount = activeProject.nodes.filter((n) => n.parents.includes(parentNode.id)).length
      const dir = activeProject.canvas.direction || 'LR'
      const pos =
        dir === 'LR'
          ? {
              x: parentPos.x + 330,
              y: parentPos.y + siblingCount * 144 - (siblingCount > 0 ? 30 : 0)
            }
          : { x: parentPos.x + siblingCount * 290, y: parentPos.y + 185 }

      const created = await window.ideas.createNode({
        projectId: activeProject.id,
        title,
        type: 'discussion',
        status: 'active',
        parents: [parentNode.id],
        papers: [...parentNode.papers],
        body: raw,
        gitBranch: codeGit?.isRepo ? codeGit.branch : parentNode.gitBranch,
        gitCommit: codeGit?.isRepo ? codeGit.headHash : parentNode.gitCommit,
        position: pos
      })
      await refreshProjectsOnly()
      setSelectedNodeId(created.id)
      showToast(`已从剪贴板新建子节点「${title.slice(0, 18)}」`)
    },
    [activeProject, codeGit, pushUndoSnapshot, refreshProjectsOnly, showToast]
  )

  const handleUpdateNode = useCallback(
    async (node: ResearchNode, recordUndo = false) => {
      if (recordUndo && activeProject) pushUndoSnapshot(activeProject)
      const updated = await window.ideas.updateNode(node)
      setProjects((prev) =>
        prev.map((p) =>
          p.id === updated.projectId
            ? { ...p, nodes: p.nodes.map((n) => (n.id === updated.id ? updated : n)) }
            : p
        )
      )
      if (settings?.vaultPath) {
        window.ideas.getGitSummary(settings.vaultPath, 80).then(setVaultGit)
      }
    },
    [activeProject, pushUndoSnapshot, settings?.vaultPath]
  )

  const handleDeleteNode = useCallback(
    async (nodeId: string) => {
      if (!activeProject) return
      pushUndoSnapshot(activeProject)
      await window.ideas.deleteNode(activeProject.id, nodeId)
      await refreshProjectsOnly()
      if (selectedNodeId === nodeId) setSelectedNodeId(null)
      if (editingNodeId === nodeId) setEditingNodeId(null)
      showToast('已删除节点（⌘Z 可撤销）')
    },
    [activeProject, selectedNodeId, editingNodeId, pushUndoSnapshot, refreshProjectsOnly, showToast]
  )

  const handleDeleteCanvasItems = useCallback(
    async (payload: { researchIds: string[]; paperIds: string[]; sectionIds: string[] }) => {
      if (!activeProject) return
      pushUndoSnapshot(activeProject)

      // 1. Delete research nodes from disk
      for (const nid of payload.researchIds) {
        await window.ideas.deleteNode(activeProject.id, nid)
      }

      // 2. Remove deleted papers & sections from canvas.json
      if (payload.paperIds.length > 0 || payload.sectionIds.length > 0) {
        const paperSet = new Set(payload.paperIds)
        const secSet = new Set(payload.sectionIds)
        const latestList = await window.ideas.listProjects()
        const currProj = latestList.find((p) => p.id === activeProject.id)
        if (currProj) {
          await window.ideas.saveCanvas(activeProject.id, {
            ...currProj.canvas,
            pinnedPapers: currProj.canvas.pinnedPapers.filter((id) => !paperSet.has(id)),
            sections: (currProj.canvas.sections || []).filter((s) => !secSet.has(s.id))
          })
        }
      }

      await refreshProjectsOnly()
      if (selectedNodeId && payload.researchIds.includes(selectedNodeId)) {
        setSelectedNodeId(null)
      }
      if (editingNodeId && payload.researchIds.includes(editingNodeId)) {
        setEditingNodeId(null)
      }
      showToast('已删除（⌘Z 可撤销）')
    },
    [activeProject, selectedNodeId, editingNodeId, pushUndoSnapshot, refreshProjectsOnly, showToast]
  )

  const handleLinkNodes = useCallback(
    async (parentId: string, childId: string) => {
      if (!activeProject || parentId === childId) return
      const child = activeProject.nodes.find((n) => n.id === childId)
      if (!child || child.parents.includes(parentId)) return

      // Cycle detection: disallow if childId is already an ancestor of parentId
      const nodeMap = new Map(activeProject.nodes.map((n) => [n.id, n]))
      const stack = [parentId]
      const seen = new Set<string>()
      while (stack.length > 0) {
        const cur = stack.pop()!
        if (cur === childId) {
          showToast('不能形成循环连线')
          return
        }
        if (seen.has(cur)) continue
        seen.add(cur)
        const n = nodeMap.get(cur)
        if (n) {
          for (const p of n.parents) stack.push(p)
        }
      }

      await handleUpdateNode({ ...child, parents: [...child.parents, parentId] }, true)
    },
    [activeProject, handleUpdateNode, showToast]
  )

  const handleUnlinkNodes = useCallback(
    async (parentId: string, childId: string) => {
      if (!activeProject) return
      const child = activeProject.nodes.find((n) => n.id === childId)
      if (!child || !child.parents.includes(parentId)) return
      await handleUpdateNode({ ...child, parents: child.parents.filter((p) => p !== parentId) }, true)
    },
    [activeProject, handleUpdateNode]
  )

  const handleLinkPaperToNode = useCallback(
    async (paperId: string, nodeId: string) => {
      if (!activeProject) return
      const target = activeProject.nodes.find((n) => n.id === nodeId)
      if (!target || target.papers.includes(paperId)) return
      await handleUpdateNode({ ...target, papers: [...target.papers, paperId] }, true)
    },
    [activeProject, handleUpdateNode]
  )

  const handleUnlinkPaperFromNode = useCallback(
    async (paperId: string, nodeId: string) => {
      if (!activeProject) return
      const target = activeProject.nodes.find((n) => n.id === nodeId)
      if (!target || !target.papers.includes(paperId)) return
      await handleUpdateNode(
        { ...target, papers: target.papers.filter((id) => id !== paperId) },
        true
      )
    },
    [activeProject, handleUpdateNode]
  )

  const handlePinPaperToCanvas = useCallback(
    async (paperId: string, pos?: { x: number; y: number }) => {
      if (!activeProject) return
      const pinned = activeProject.canvas.pinnedPapers.includes(paperId)
        ? activeProject.canvas.pinnedPapers
        : [...activeProject.canvas.pinnedPapers, paperId]
      const rfId = `paper:${paperId}`
      const positions = {
        ...activeProject.canvas.positions,
        [rfId]: pos || activeProject.canvas.positions[rfId] || { x: 60, y: 40 + pinned.length * 110 }
      }
      await handleSaveCanvas({ ...activeProject.canvas, pinnedPapers: pinned, positions }, true)
    },
    [activeProject, handleSaveCanvas]
  )

  const handleUnpinPaper = useCallback(
    async (paperId: string) => {
      if (!activeProject) return
      const pinned = activeProject.canvas.pinnedPapers.filter((id) => id !== paperId)
      await handleSaveCanvas({ ...activeProject.canvas, pinnedPapers: pinned }, true)
    },
    [activeProject, handleSaveCanvas]
  )

  const handleCopyBranchContext = useCallback(
    async (nodeId: string) => {
      if (!activeProject) return
      const md = await window.ideas.compileBranchContext(activeProject.id, nodeId)
      if (!md) return
      await window.ideas.copyText(md)
      showToast('已复制分支上下文给 AI')
    },
    [activeProject, showToast]
  )

  const handleSavePaperIdea = useCallback(
    async (paper: PaperRecord, patch: { tags: string[]; idea: PaperIdeaFields; notesBody: string }) => {
      await window.ideas.savePaperIdea({
        id: paper.id,
        title: paper.title,
        titleZh: paper.titleZh,
        authors: paper.authors,
        venue: paper.venue,
        year: paper.year,
        arxiv: paper.arxiv,
        tags: patch.tags,
        idea: patch.idea,
        notesBody: patch.notesBody
      })
      setPapers(await window.ideas.listPapers())
    },
    []
  )

  const handleAddArxivPaper = useCallback(async (arxivInput: string): Promise<PaperRecord | null> => {
    const meta = await window.ideas.fetchArxiv(arxivInput)
    const saved = await window.ideas.savePaperIdea({
      id: meta.id,
      title: meta.title,
      authors: meta.authors,
      year: meta.year,
      arxiv: meta.arxiv,
      tags: [],
      idea: { coreProblem: '', keyMechanism: '', limitations: '', reusableComponents: '' },
      notesBody: meta.abstract ? `## Abstract\n${meta.abstract}` : ''
    })
    setPapers(await window.ideas.listPapers())
    return saved
  }, [])

  const handleBindCodeRepo = useCallback(async () => {
    if (!activeProject) return
    const folder = await window.ideas.pickFolder('选择实验代码 Git 仓库目录')
    if (!folder) return
    await window.ideas.updateProject(activeProject.id, { gitRepoPath: folder })
    await refreshProjectsOnly()
    setCodeGit(await window.ideas.getGitSummary(folder, 120))
    showToast(`已绑定：${folder.split('/').pop()}`)
  }, [activeProject, refreshProjectsOnly, showToast])

  const handleBindCommitToNode = useCallback(
    async (commitHash: string, branchName: string) => {
      if (!selectedNode) return
      await handleUpdateNode({ ...selectedNode, gitCommit: commitHash, gitBranch: branchName }, true)
      showToast(`已锚定 ${commitHash.slice(0, 7)}`)
    },
    [selectedNode, handleUpdateNode, showToast]
  )

  const handleCheckoutRef = useCallback(
    async (repoPath: string, ref: string) => {
      try {
        await window.ideas.checkoutGitRef(repoPath, ref)
        await reloadGit()
        showToast(`已切换到 ${ref}`)
      } catch (err) {
        showToast(err instanceof Error ? err.message : '切换分支失败')
      }
    },
    [reloadGit, showToast]
  )

  const handleCommitSnapshot = useCallback(
    async (repoPath: string, message: string) => {
      try {
        const res = await window.ideas.commitAll(repoPath, message)
        await reloadGit()
        showToast(res.committed ? '已提交快照' : res.output)
      } catch (err) {
        showToast(err instanceof Error ? err.message : '提交失败')
      }
    },
    [reloadGit, showToast]
  )

  const handleInitGitRepo = useCallback(
    async (repoPath: string) => {
      await window.ideas.initGitRepo(repoPath)
      await window.ideas.commitAll(repoPath, 'Initial snapshot')
      await reloadGit()
      showToast('已初始化 Git')
    },
    [reloadGit, showToast]
  )

  const cycleTheme = async () => {
    if (!settings) return
    const order: ThemeMode[] = ['dark', 'light', 'sepia']
    const idx = order.indexOf(settings.theme === 'system' ? 'dark' : settings.theme)
    const next = await window.ideas.saveSettings({ theme: order[(idx + 1) % order.length] })
    setSettings(next)
    applyTheme(next.theme)
  }

  // Global macOS keyboard shortcuts including ⌘Z / ⇧⌘Z / ⇧⌘V
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey) return
      const target = e.target as HTMLElement | null
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

      if (e.key === '1' && !anyModalOpen) {
        e.preventDefault()
        setView('papers')
      } else if (e.key === '2' && !anyModalOpen) {
        e.preventDefault()
        setView('canvas')
      } else if (e.key === '\\' && !anyModalOpen) {
        e.preventDefault()
        setGitSidebarOpen((v) => !v)
      } else if (e.key.toLowerCase() === 'z' && !inInput && view === 'canvas' && !anyModalOpen) {
        e.preventDefault()
        if (e.shiftKey) handleRedo()
        else handleUndo()
      } else if (e.key.toLowerCase() === 'b' && !inInput && view === 'canvas' && selectedNode && !anyModalOpen) {
        e.preventDefault()
        handleForkNode(selectedNode)
      } else if (e.shiftKey && e.key.toLowerCase() === 'v' && !inInput && view === 'canvas' && selectedNode && !anyModalOpen) {
        e.preventDefault()
        handlePasteChildNode(selectedNode)
      } else if (e.shiftKey && e.key.toLowerCase() === 'c' && selectedNode && view === 'canvas' && !anyModalOpen) {
        e.preventDefault()
        handleCopyBranchContext(selectedNode.id)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    view,
    selectedNode,
    anyModalOpen,
    handleUndo,
    handleRedo,
    handleForkNode,
    handlePasteChildNode,
    handleCopyBranchContext
  ])

  return (
    <div className="app-shell">
      {/* Quiet macOS Window Titlebar — zero double-navigation clash */}
      <header className="titlebar minimal-titlebar">
        <div className="titlebar-left">
          {view === 'canvas' && (
            <>
              <button
                className="back-link-btn"
                onClick={() => setView('papers')}
                title="返回总表 (⌘1)"
              >
                <ArrowLeft size={14} />
                <span>{activeProject?.kind === 'mindmap' ? '导图' : '课题'}</span>
              </button>
              {activeProject && (
                <>
                  <span className="crumb-sep">/</span>
                  <span className="crumb-title truncate">{activeProject.title}</span>
                </>
              )}
            </>
          )}
        </div>

        <div className="titlebar-center" />

        <div className="titlebar-right">
          {view === 'canvas' && (
            <button
              className={`toolbar-icon-btn ${gitSidebarOpen ? 'active' : ''}`}
              onClick={() => setGitSidebarOpen((v) => !v)}
              title="切换右侧边栏 (⌘\)"
            >
              <PanelRight size={15} />
            </button>
          )}
          <button className="toolbar-icon-btn" onClick={cycleTheme} title="切换主题">
            {settings?.theme === 'light' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button
            className="toolbar-icon-btn"
            onClick={() => setShowSettings(true)}
            title="设置"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="main-stage">
        {view === 'papers' && (
          <IdeaTableView
            projects={projects}
            papers={papers}
            activeProjectId={activeProject?.id || null}
            onOpenProjectCanvas={(projectId) => {
              setActiveProjectId(projectId)
              setView('canvas')
            }}
            onCreateProject={handleCreateProject}
            onUpdateProject={handleUpdateProject}
            onDeleteProject={handleDeleteProject}
            onSavePaperIdea={handleSavePaperIdea}
            onAddArxivPaper={handleAddArxivPaper}
            onToast={showToast}
          />
        )}

        {view === 'canvas' && activeProject && settings && (
          <div className="canvas-and-git">
            <CanvasView
              key={activeProject.id}
              project={activeProject}
              papers={papers}
              selectedNodeId={selectedNodeId}
              inlineEditNodeId={inlineEditNodeId}
              disableDeleteKey={anyModalOpen}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onSelectNode={(id) => setSelectedNodeId(id)}
              onEditNode={(id) => {
                setInlineEditNodeId(null)
                setEditingNodeId(id)
              }}
              onClearInlineEdit={() => setInlineEditNodeId(null)}
              onUpdateNodeQuick={(n) => handleUpdateNode(n, true)}
              onCreateNodeAt={handleCreateNodeAt}
              onForkNode={handleForkNode}
              onPasteChildNode={handlePasteChildNode}
              onAddSiblingNode={handleAddSiblingNode}
              onOpenPaper={(paperId) => setCanvasPaperId(paperId)}
              onDeleteCanvasItems={handleDeleteCanvasItems}
              onLinkNodes={handleLinkNodes}
              onUnlinkNodes={handleUnlinkNodes}
              onLinkPaperToNode={handleLinkPaperToNode}
              onUnlinkPaperFromNode={handleUnlinkPaperFromNode}
              onUnpinPaper={handleUnpinPaper}
              onPinPaperAt={(paperId, x, y) => handlePinPaperToCanvas(paperId, { x, y })}
              onSaveCanvas={handleSaveCanvas}
              onCopyBranchContext={handleCopyBranchContext}
              onFocusGitCommit={(hash) => {
                setFocusCommitHash(hash)
                setGitSidebarOpen(true)
              }}
            />

            {gitSidebarOpen && (
              <GitSidebar
                project={activeProject}
                vaultPath={settings.vaultPath}
                codeGit={codeGit}
                vaultGit={vaultGit}
                selectedNode={selectedNode}
                focusCommitHash={focusCommitHash}
                width={gitSidebarWidth}
                onResizeWidth={setGitSidebarWidth}
                onBindCodeRepo={handleBindCodeRepo}
                onRefreshGit={reloadGit}
                onBindCommitToNode={handleBindCommitToNode}
                onCheckoutRef={handleCheckoutRef}
                onCommitSnapshot={handleCommitSnapshot}
                onInitGitRepo={handleInitGitRepo}
                onFocusCanvasNode={(nodeId) => setSelectedNodeId(nodeId)}
                onOverlayChange={setSidebarOverlayOpen}
                onToast={showToast}
              />
            )}
          </div>
        )}
      </main>

      {/* Pure Single-Column Zen Card Editor */}
      {editingNode && activeProject && (
        <CardEditorModal
          node={editingNode}
          projectDir={activeProject.dirPath}
          onSave={(n) => handleUpdateNode(n, true)}
          onDelete={handleDeleteNode}
          onFork={handleForkNode}
          onCopyBranchContext={handleCopyBranchContext}
          onClose={() => setEditingNodeId(null)}
          onToast={showToast}
        />
      )}

      {/* Paper Detail Drawer when double-clicking a Paper card on Canvas */}
      {canvasOpenPaper && (
        <PaperDetailDrawer
          paper={canvasOpenPaper}
          onSavePaperIdea={handleSavePaperIdea}
          onClose={() => setCanvasPaperId(null)}
          onToast={showToast}
        />
      )}

      {/* Minimal Settings Modal */}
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
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={async () => {
                      const folder = await window.ideas.pickFolder('选择 Vault 目录')
                      if (!folder) return
                      const next = await window.ideas.saveSettings({ vaultPath: folder })
                      setSettings(next)
                      await reloadAll()
                    }}
                  >
                    更改
                  </button>
                  <button
                    className="btn btn-ghost btn-xs"
                    onClick={() => window.ideas.openPath(settings.vaultPath)}
                  >
                    <FolderOpen size={13} />
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label>Shiori 论文库目录</label>
                <div className="inline-form">
                  <input type="text" readOnly value={settings.shioriPath} />
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={async () => {
                      const folder = await window.ideas.pickFolder('选择 Shiori 目录')
                      if (!folder) return
                      const next = await window.ideas.saveSettings({ shioriPath: folder })
                      setSettings(next)
                      await reloadAll()
                    }}
                  >
                    更改
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label>主题</label>
                <div className="segmented-control full">
                  {(
                    [
                      ['dark', '深色'],
                      ['light', '浅色'],
                      ['sepia', '护眼'],
                      ['system', '系统']
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      className={`seg-btn ${settings.theme === mode ? 'active' : ''}`}
                      onClick={async () => {
                        const next = await window.ideas.saveSettings({ theme: mode })
                        setSettings(next)
                        applyTheme(next.theme)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast-pill">{toast}</div>}
    </div>
  )
}
