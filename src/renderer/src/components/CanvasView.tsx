import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  BookOpen,
  ChevronRight,
  ClipboardPaste,
  Copy,
  GitBranch,
  GitFork,
  Group,
  LayoutGrid,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  Redo2,
  Search,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import type {
  CanvasNodePosition,
  CanvasSection,
  CanvasState,
  NodeStatus,
  PaperRecord,
  ProjectRecord,
  ResearchNode
} from '../../../shared/types'
import {
  computeAncestorPath,
  computeAutoLayout,
  PAPER_NODE_H,
  PAPER_NODE_W,
  RESEARCH_NODE_H,
  RESEARCH_NODE_W
} from '../lib/layout'

interface ResearchCardData extends Record<string, unknown> {
  node: ResearchNode
  isInLineage: boolean
  hasFocus: boolean
  isInlineEditing: boolean
  hasChildren: boolean
  isCollapsed: boolean
  hiddenDescendantCount: number
  direction: 'LR' | 'TB'
  onFork: (node: ResearchNode) => void
  onEdit: (nodeId: string) => void
  onCycleLight: (node: ResearchNode) => void
  onToggleCollapse: (nodeId: string) => void
  onUnbindGit: (node: ResearchNode) => void
  onCommitInlineTitle: (node: ResearchNode, title: string) => void
  onCancelInlineTitle: () => void
  onCopyContext: (nodeId: string) => void
  onClickGit: (hash: string) => void
}

interface PaperCardData extends Record<string, unknown> {
  paper: PaperRecord
  isInLineage: boolean
  hasFocus: boolean
  direction: 'LR' | 'TB'
  onOpenPaper: (paperId: string) => void
  onUnpin: (paperId: string) => void
}

interface SectionCardData extends Record<string, unknown> {
  section: CanvasSection
  onRename: (id: string, title: string) => void
  onCycleColor: (id: string) => void
  onDelete: (id: string) => void
  onResizeEnd: (id: string, w: number, h: number) => void
}

const SECTION_COLORS: CanvasSection['color'][] = ['neutral', 'blue', 'green', 'amber', 'purple']

function nodeToLight(status: NodeStatus): 'green' | 'blue' | 'red' {
  if (status === 'promising' || status === 'merged') return 'green'
  if (status === 'abandoned' || status === 'paused') return 'red'
  return 'blue'
}

function nextNodeLightStatus(status: NodeStatus): NodeStatus {
  const cur = nodeToLight(status)
  if (cur === 'blue') return 'promising'
  if (cur === 'green') return 'abandoned'
  return 'active'
}

function summarizeMarkdownBody(body: string): string[] {
  if (!body.trim()) return []
  return body
    .split('\n')
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '· ').trim())
    .filter((line) => line.length > 0 && !line.startsWith('```'))
    .slice(0, 3)
}

const ResearchNodeCard: React.FC<NodeProps<Node<ResearchCardData>>> = ({ data, selected }) => {
  const {
    node,
    isInLineage,
    hasFocus,
    isInlineEditing,
    hasChildren,
    isCollapsed,
    hiddenDescendantCount,
    direction,
    onFork,
    onEdit,
    onCycleLight,
    onToggleCollapse,
    onUnbindGit,
    onCommitInlineTitle,
    onCancelInlineTitle,
    onCopyContext,
    onClickGit
  } = data
  const [titleDraft, setTitleDraft] = useState(node.title)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setTitleDraft(node.title)
  }, [node.title])

  useEffect(() => {
    if (isInlineEditing) {
      setTimeout(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      }, 10)
    }
  }, [isInlineEditing])

  const targetPos = direction === 'LR' ? Position.Left : Position.Top
  const sourcePos = direction === 'LR' ? Position.Right : Position.Bottom
  const excerptLines = useMemo(() => summarizeMarkdownBody(node.body), [node.body])

  return (
    <div
      className={[
        'calm-card',
        selected ? 'is-selected' : '',
        hasFocus && !isInLineage ? 'is-dimmed' : '',
        node.status === 'abandoned' ? 'is-abandoned' : ''
      ].join(' ')}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (!isInlineEditing) onEdit(node.id)
      }}
    >
      <Handle type="target" position={targetPos} className="rf-handle subtle-handle" />

      <div className="calm-card-head">
        <button
          className={`signal-dot light-${nodeToLight(node.status)} active card-light-btn nodrag`}
          onClick={(e) => {
            e.stopPropagation()
            onCycleLight(node)
          }}
          title="点击切换 蓝 / 绿 / 红 灯"
        />
        {isInlineEditing ? (
          <input
            ref={inputRef}
            className="calm-inline-title-input nodrag"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => onCommitInlineTitle(node, titleDraft)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                e.preventDefault()
                onCommitInlineTitle(node, titleDraft)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setTitleDraft(node.title)
                onCancelInlineTitle()
              }
            }}
          />
        ) : (
          <div className="calm-card-title">{node.title}</div>
        )}
      </div>

      {excerptLines.length > 0 && !isInlineEditing && (
        <div className="calm-card-body">
          {excerptLines.map((line, i) => (
            <div key={i} className="truncate">
              {line}
            </div>
          ))}
        </div>
      )}

      <div className="calm-card-bottom">
        {node.gitCommit ? (
          <div className="calm-git-wrap nodrag">
            <button
              className="calm-git-link"
              onClick={(e) => {
                e.stopPropagation()
                onClickGit(node.gitCommit!)
              }}
              title="在右侧 Git 边栏定位此提交"
            >
              <GitBranch size={11} />
              {node.gitCommit.slice(0, 7)}
            </button>
            <button
              className="calm-git-unbind"
              onClick={(e) => {
                e.stopPropagation()
                onUnbindGit(node)
              }}
              title="解绑此 Git Commit"
            >
              <X size={10} />
            </button>
          </div>
        ) : (
          <span />
        )}
        <div className="calm-card-hover nodrag">
          {hasChildren && (
            <button
              className="rf-action-btn"
              onClick={(e) => {
                e.stopPropagation()
                onToggleCollapse(node.id)
              }}
              title={isCollapsed ? '展开子树' : '折叠子树'}
            >
              <Minus size={12} />
            </button>
          )}
          <button
            className="rf-action-btn"
            onClick={(e) => {
              e.stopPropagation()
              onFork(node)
            }}
            title="新增子节点 (Tab)"
          >
            <GitFork size={12} />
          </button>
          <button
            className="rf-action-btn"
            onClick={(e) => {
              e.stopPropagation()
              onCopyContext(node.id)
            }}
            title="复制上游上下文给 AI (⇧⌘C)"
          >
            <Copy size={12} />
          </button>
        </div>
      </div>

      {isCollapsed && hiddenDescendantCount > 0 && (
        <button
          className={`collapse-count-badge dir-${direction} nodrag`}
          onClick={(e) => {
            e.stopPropagation()
            onToggleCollapse(node.id)
          }}
          title={`展开已折叠的 ${hiddenDescendantCount} 个子节点`}
        >
          +{hiddenDescendantCount}
        </button>
      )}

      <Handle type="source" position={sourcePos} className="rf-handle subtle-handle" />
    </div>
  )
}

const PaperNodeCard: React.FC<NodeProps<Node<PaperCardData>>> = ({ data, selected }) => {
  const { paper, isInLineage, hasFocus, direction, onOpenPaper, onUnpin } = data
  const sourcePos = direction === 'LR' ? Position.Right : Position.Bottom

  return (
    <div
      className={[
        'calm-paper-card',
        selected ? 'is-selected' : '',
        hasFocus && !isInLineage ? 'is-dimmed' : ''
      ].join(' ')}
      onDoubleClick={(e) => {
        e.stopPropagation()
        onOpenPaper(paper.id)
      }}
      title="双击查看或编辑论文笔记"
    >
      <div className="calm-paper-head">
        <BookOpen size={12} className="muted-icon" />
        <span className="calm-paper-title">{paper.titleZh || paper.title}</span>
        <button
          className="rf-action-btn nodrag"
          onClick={(e) => {
            e.stopPropagation()
            onUnpin(paper.id)
          }}
          title="移出画布"
        >
          <X size={11} />
        </button>
      </div>
      {(paper.idea.keyMechanism || paper.venue) && (
        <div className="calm-paper-sub truncate">
          {paper.idea.keyMechanism || [paper.venue, paper.year].filter(Boolean).join(' · ')}
        </div>
      )}
      <Handle type="source" position={sourcePos} className="rf-handle subtle-handle paper-handle" />
    </div>
  )
}

const SectionNodeCard: React.FC<NodeProps<Node<SectionCardData>>> = ({ data, selected }) => {
  const { section, onRename, onCycleColor, onDelete, onResizeEnd } = data
  const [editing, setEditing] = useState(false)
  const [titleDraft, setTitleDraft] = useState(section.title)

  useEffect(() => {
    setTitleDraft(section.title)
  }, [section.title])

  return (
    <div className={`rf-section-box improved-section tint-${section.color} ${selected ? 'is-selected' : ''}`}>
      <NodeResizer
        minWidth={240}
        minHeight={160}
        isVisible={selected}
        lineClassName="section-resize-line"
        handleClassName="section-resize-handle"
        onResizeEnd={(_e, params) =>
          onResizeEnd(section.id, Math.round(params.width), Math.round(params.height))
        }
      />
      {/* Only the header bar is pointer-active & draggable — interior never blocks cards! */}
      <div className="rf-section-header improved-section-header">
        {editing ? (
          <input
            className="rf-section-title-input nodrag"
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => {
              setEditing(false)
              onRename(section.id, titleDraft.trim() || '分组')
            }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                setEditing(false)
                onRename(section.id, titleDraft.trim() || '分组')
              }
            }}
          />
        ) : (
          <span
            className="rf-section-title"
            onDoubleClick={(e) => {
              e.stopPropagation()
              setEditing(true)
            }}
            title="拖动标题栏移动整个分组与内部卡片，双击重命名"
          >
            {section.title}
          </span>
        )}
        <div className="rf-section-actions nodrag">
          <button
            className={`section-color-dot tint-${section.color}`}
            onClick={(e) => {
              e.stopPropagation()
              onCycleColor(section.id)
            }}
            title="切换底色"
          />
          <button
            className="rf-action-btn"
            onClick={(e) => {
              e.stopPropagation()
              onDelete(section.id)
            }}
            title="删除分组（保留内部卡片）"
          >
            <X size={11} />
          </button>
        </div>
      </div>
    </div>
  )
}

const nodeTypes = {
  research: ResearchNodeCard,
  paper: PaperNodeCard,
  section: SectionNodeCard
}

interface ContextMenuState {
  x: number
  y: number
  flowPos: CanvasNodePosition
  nodeId?: string
}

interface CanvasViewProps {
  project: ProjectRecord
  papers: PaperRecord[]
  selectedNodeId: string | null
  inlineEditNodeId: string | null
  disableDeleteKey?: boolean
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  onSelectNode: (nodeId: string | null) => void
  onEditNode: (nodeId: string) => void
  onClearInlineEdit: () => void
  onUpdateNodeQuick: (node: ResearchNode) => void
  onCreateNodeAt: (pos: CanvasNodePosition, parentId?: string) => void
  onForkNode: (parentNode: ResearchNode) => void
  onPasteChildNode: (parentNode: ResearchNode) => void
  onAddSiblingNode: (node: ResearchNode) => void
  onOpenPaper: (paperId: string) => void
  onDeleteCanvasItems: (payload: {
    researchIds: string[]
    paperIds: string[]
    sectionIds: string[]
  }) => void
  onLinkNodes: (parentId: string, childId: string) => void
  onUnlinkNodes: (parentId: string, childId: string) => void
  onLinkPaperToNode: (paperId: string, nodeId: string) => void
  onUnlinkPaperFromNode: (paperId: string, nodeId: string) => void
  onUnpinPaper: (paperId: string) => void
  onPinPaperAt: (paperId: string, x: number, y: number) => void
  onSaveCanvas: (canvas: CanvasState, recordUndo?: boolean) => void
  onCopyBranchContext: (nodeId: string) => void
  onFocusGitCommit: (hash: string) => void
}

const CanvasInner: React.FC<CanvasViewProps> = ({
  project,
  papers,
  selectedNodeId,
  inlineEditNodeId,
  disableDeleteKey,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onSelectNode,
  onEditNode,
  onClearInlineEdit,
  onUpdateNodeQuick,
  onCreateNodeAt,
  onForkNode,
  onPasteChildNode,
  onAddSiblingNode,
  onOpenPaper,
  onDeleteCanvasItems,
  onLinkNodes,
  onUnlinkNodes,
  onLinkPaperToNode,
  onUnlinkPaperFromNode,
  onUnpinPaper,
  onPinPaperAt,
  onSaveCanvas,
  onCopyBranchContext,
  onFocusGitCommit
}) => {
  const reactFlow = useReactFlow()
  const viewport = useViewport()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [showPaperPicker, setShowPaperPicker] = useState(false)
  const [paperQuery, setPaperQuery] = useState('')
  const [showCanvasSearch, setShowCanvasSearch] = useState(false)
  const [canvasSearchQuery, setCanvasSearchQuery] = useState('')
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [selectedCount, setSelectedCount] = useState(0)
  const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Track wire drag source so dropping a wire on empty canvas spawns a new connected node!
  const connectingSourceRef = useRef<string | null>(null)

  // Track section drag so all cards inside move smoothly together!
  const sectionDragRef = useRef<{
    sectionId: string
    startPos: CanvasNodePosition
    contained: { id: string; startPos: CanvasNodePosition }[]
  } | null>(null)

  const direction = project.canvas.direction || 'LR'
  const sections = project.canvas.sections || []
  const collapsedSet = useMemo(
    () => new Set(project.canvas.collapsedNodes || []),
    [project.canvas.collapsedNodes]
  )
  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers])

  // Compute children map + which nodes are hidden under collapsed subtrees
  const { childrenMap, hiddenNodeIds, hiddenDescendantCountMap } = useMemo(() => {
    const cMap = new Map<string, string[]>()
    for (const n of project.nodes) {
      for (const pid of n.parents) {
        const arr = cMap.get(pid) || []
        arr.push(n.id)
        cMap.set(pid, arr)
      }
    }

    // A node is hidden if it has at least one parent AND every parent is either collapsed or hidden
    const hidden = new Set<string>()
    let changed = true
    while (changed) {
      changed = false
      for (const n of project.nodes) {
        if (hidden.has(n.id) || n.parents.length === 0) continue
        const allBlocked = n.parents.every((pid) => collapsedSet.has(pid) || hidden.has(pid))
        if (allBlocked) {
          hidden.add(n.id)
          changed = true
        }
      }
    }

    const countMap = new Map<string, number>()
    for (const cid of collapsedSet) {
      const seen = new Set<string>()
      const stack = [...(cMap.get(cid) || [])]
      while (stack.length > 0) {
        const cur = stack.pop()!
        if (seen.has(cur) || !hidden.has(cur)) continue
        seen.add(cur)
        for (const ch of cMap.get(cur) || []) stack.push(ch)
      }
      countMap.set(cid, seen.size)
    }

    return { childrenMap: cMap, hiddenNodeIds: hidden, hiddenDescendantCountMap: countMap }
  }, [project.nodes, collapsedSet])

  const handleToggleCollapse = useCallback(
    (nodeId: string) => {
      const current = project.canvas.collapsedNodes || []
      const next = current.includes(nodeId)
        ? current.filter((id) => id !== nodeId)
        : [...current, nodeId]
      onSaveCanvas({ ...project.canvas, collapsedNodes: next }, true)
    },
    [project.canvas, onSaveCanvas]
  )

  const handleUnbindGit = useCallback(
    (node: ResearchNode) => {
      onUpdateNodeQuick({ ...node, gitCommit: undefined, gitBranch: undefined })
    },
    [onUpdateNodeQuick]
  )

  const { ancestorIds, ancestorEdgeIds } = useMemo(
    () => computeAncestorPath(project.nodes, selectedNodeId),
    [project.nodes, selectedNodeId]
  )

  const lineagePaperIds = useMemo(() => {
    const s = new Set<string>()
    for (const rn of project.nodes) {
      if (ancestorIds.has(rn.id)) {
        for (const pid of rn.papers) s.add(pid)
      }
    }
    return s
  }, [project.nodes, ancestorIds])

  const getViewportCenter = useCallback((): CanvasNodePosition => {
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (!rect) return { x: 240, y: 180 }
    const p = reactFlow.screenToFlowPosition({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    })
    return { x: Math.round(p.x - RESEARCH_NODE_W / 2), y: Math.round(p.y - RESEARCH_NODE_H / 2) }
  }, [reactFlow])

  const handleRenameSection = useCallback(
    (id: string, title: string) => {
      onSaveCanvas(
        {
          ...project.canvas,
          sections: (project.canvas.sections || []).map((s) => (s.id === id ? { ...s, title } : s))
        },
        true
      )
    },
    [project.canvas, onSaveCanvas]
  )

  const handleCycleSectionColor = useCallback(
    (id: string) => {
      onSaveCanvas(
        {
          ...project.canvas,
          sections: (project.canvas.sections || []).map((s) => {
            if (s.id !== id) return s
            const idx = SECTION_COLORS.indexOf(s.color)
            return { ...s, color: SECTION_COLORS[(idx + 1) % SECTION_COLORS.length] }
          })
        },
        true
      )
    },
    [project.canvas, onSaveCanvas]
  )

  const handleDeleteSection = useCallback(
    (id: string) => {
      onSaveCanvas(
        {
          ...project.canvas,
          sections: (project.canvas.sections || []).filter((s) => s.id !== id)
        },
        true
      )
    },
    [project.canvas, onSaveCanvas]
  )

  const handleResizeSection = useCallback(
    (id: string, width: number, height: number) => {
      onSaveCanvas(
        {
          ...project.canvas,
          sections: (project.canvas.sections || []).map((s) =>
            s.id === id ? { ...s, width, height } : s
          )
        },
        true
      )
    },
    [project.canvas, onSaveCanvas]
  )

  const handleCommitInlineTitle = useCallback(
    (node: ResearchNode, nextTitle: string) => {
      const trimmed = nextTitle.trim()
      onClearInlineEdit()
      if (trimmed && trimmed !== node.title) {
        onUpdateNodeQuick({ ...node, title: trimmed })
      }
    },
    [onClearInlineEdit, onUpdateNodeQuick]
  )

  const handleCycleLight = useCallback(
    (node: ResearchNode) => {
      onUpdateNodeQuick({ ...node, status: nextNodeLightStatus(node.status) })
    },
    [onUpdateNodeQuick]
  )

  const computedNodes = useMemo<Node[]>(() => {
    const out: Node[] = []
    const fallbackLayout = computeAutoLayout(project.nodes, project.canvas.pinnedPapers, direction)

    for (const sec of sections) {
      out.push({
        id: sec.id,
        type: 'section',
        dragHandle: '.improved-section-header',
        position: { x: sec.x, y: sec.y },
        style: { width: sec.width, height: sec.height, zIndex: -1 },
        zIndex: -1,
        data: {
          section: sec,
          onRename: handleRenameSection,
          onCycleColor: handleCycleSectionColor,
          onDelete: handleDeleteSection,
          onResizeEnd: handleResizeSection
        } satisfies SectionCardData
      })
    }

    for (const rn of project.nodes) {
      if (hiddenNodeIds.has(rn.id)) continue
      const pos = project.canvas.positions[rn.id] || fallbackLayout[rn.id] || { x: 100, y: 120 }
      const childList = childrenMap.get(rn.id) || []
      out.push({
        id: rn.id,
        type: 'research',
        position: pos,
        selected: rn.id === selectedNodeId,
        data: {
          node: rn,
          isInLineage: ancestorIds.has(rn.id),
          hasFocus: Boolean(selectedNodeId),
          isInlineEditing: inlineEditNodeId === rn.id,
          hasChildren: childList.length > 0,
          isCollapsed: collapsedSet.has(rn.id),
          hiddenDescendantCount: hiddenDescendantCountMap.get(rn.id) || 0,
          direction,
          onFork: onForkNode,
          onEdit: onEditNode,
          onCycleLight: handleCycleLight,
          onToggleCollapse: handleToggleCollapse,
          onUnbindGit: handleUnbindGit,
          onCommitInlineTitle: handleCommitInlineTitle,
          onCancelInlineTitle: onClearInlineEdit,
          onCopyContext: onCopyBranchContext,
          onClickGit: onFocusGitCommit
        } satisfies ResearchCardData
      })
    }

    for (const pid of new Set(project.canvas.pinnedPapers)) {
      const paper = paperMap.get(pid)
      if (!paper) continue
      const rfId = `paper:${pid}`
      const pos = project.canvas.positions[rfId] || fallbackLayout[rfId] || { x: 60, y: 20 }
      out.push({
        id: rfId,
        type: 'paper',
        position: pos,
        data: {
          paper,
          isInLineage: lineagePaperIds.has(pid),
          hasFocus: Boolean(selectedNodeId),
          direction,
          onOpenPaper,
          onUnpin: onUnpinPaper
        } satisfies PaperCardData
      })
    }

    return out
  }, [
    sections,
    project.nodes,
    project.canvas.positions,
    project.canvas.pinnedPapers,
    hiddenNodeIds,
    childrenMap,
    collapsedSet,
    hiddenDescendantCountMap,
    direction,
    selectedNodeId,
    inlineEditNodeId,
    ancestorIds,
    lineagePaperIds,
    paperMap,
    onForkNode,
    onEditNode,
    handleCycleLight,
    handleToggleCollapse,
    handleUnbindGit,
    handleCommitInlineTitle,
    onClearInlineEdit,
    onCopyBranchContext,
    onFocusGitCommit,
    onOpenPaper,
    onUnpinPaper,
    handleRenameSection,
    handleCycleSectionColor,
    handleDeleteSection,
    handleResizeSection
  ])

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState(computedNodes)

  useEffect(() => {
    setRfNodes(computedNodes)
  }, [computedNodes, setRfNodes])

  const rfEdges = useMemo<Edge[]>(() => {
    const edges: Edge[] = []
    const nodeIds = new Set(project.nodes.map((n) => n.id))
    const pinnedSet = new Set(project.canvas.pinnedPapers)

    for (const rn of project.nodes) {
      if (hiddenNodeIds.has(rn.id)) continue
      for (const pid of rn.parents) {
        if (!nodeIds.has(pid) || hiddenNodeIds.has(pid)) continue
        const edgeId = `branch:${pid}->${rn.id}`
        const isLineage = ancestorEdgeIds.has(edgeId)
        const dimmed = Boolean(selectedNodeId) && !isLineage
        const isAbandoned = rn.status === 'abandoned'
        edges.push({
          id: edgeId,
          source: pid,
          target: rn.id,
          type: 'default',
          style: {
            stroke: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--border-strong))',
            strokeWidth: isLineage ? 2 : 1.35,
            strokeDasharray: isAbandoned ? '4 4' : undefined,
            opacity: dimmed ? 0.22 : 0.85
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--faint-foreground))',
            width: 13,
            height: 13
          }
        })
      }

      for (const paperId of rn.papers) {
        if (!pinnedSet.has(paperId)) continue
        const isLineagePaper = ancestorIds.has(rn.id)
        edges.push({
          id: `cite:${paperId}->${rn.id}`,
          source: `paper:${paperId}`,
          target: rn.id,
          type: 'default',
          style: {
            stroke: isLineagePaper
              ? 'hsl(var(--primary) / 0.65)'
              : 'hsl(var(--faint-foreground) / 0.42)',
            strokeWidth: 1.25,
            strokeDasharray: '4 4',
            opacity: selectedNodeId && !isLineagePaper ? 0.22 : 1
          }
        })
      }
    }

    return edges
  }, [project.nodes, project.canvas.pinnedPapers, hiddenNodeIds, ancestorEdgeIds, ancestorIds, selectedNodeId])

  // Wrap currently selected cards into a neatly padded Section (⌘G) or spawn centered section
  const handleAddOrWrapSection = useCallback(() => {
    const selectedCards = rfNodes.filter(
      (n) => n.selected && (n.type === 'research' || n.type === 'paper')
    )
    let x: number
    let y: number
    let width: number
    let height: number

    if (selectedCards.length > 0) {
      const padX = 28
      const padTop = 48
      const padBottom = 26
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const c of selectedCards) {
        const w = c.measured?.width || (c.type === 'paper' ? PAPER_NODE_W : RESEARCH_NODE_W)
        const h = c.measured?.height || (c.type === 'paper' ? PAPER_NODE_H : RESEARCH_NODE_H)
        minX = Math.min(minX, c.position.x)
        minY = Math.min(minY, c.position.y)
        maxX = Math.max(maxX, c.position.x + w)
        maxY = Math.max(maxY, c.position.y + h)
      }
      x = Math.round(minX - padX)
      y = Math.round(minY - padTop)
      width = Math.max(280, Math.round(maxX - minX + padX * 2))
      height = Math.max(190, Math.round(maxY - minY + padTop + padBottom))
    } else {
      const center = getViewportCenter()
      x = center.x - 70
      y = center.y - 60
      width = 420
      height = 280
    }

    const next: CanvasSection = {
      id: `sec-${Date.now().toString(36)}`,
      title: selectedCards.length > 0 ? `分组 (${selectedCards.length})` : '阶段分组',
      color: 'blue',
      x,
      y,
      width,
      height
    }
    onSaveCanvas({ ...project.canvas, sections: [...sections, next] }, true)
  }, [rfNodes, getViewportCenter, project.canvas, sections, onSaveCanvas])

  // Section Dragging: automatically carry all cards whose centers lie inside the Section!
  const handleNodeDragStart = useCallback(
    (_event: unknown, draggedNode: Node) => {
      if (draggedNode.type !== 'section') {
        sectionDragRef.current = null
        return
      }
      const sec = sections.find((s) => s.id === draggedNode.id)
      if (!sec) return
      const contained: { id: string; startPos: CanvasNodePosition }[] = []
      for (const n of rfNodes) {
        if (n.type !== 'research' && n.type !== 'paper') continue
        const w = n.measured?.width || (n.type === 'paper' ? PAPER_NODE_W : RESEARCH_NODE_W)
        const h = n.measured?.height || (n.type === 'paper' ? PAPER_NODE_H : RESEARCH_NODE_H)
        const cx = n.position.x + w / 2
        const cy = n.position.y + h / 2
        if (cx >= sec.x && cx <= sec.x + sec.width && cy >= sec.y && cy <= sec.y + sec.height) {
          contained.push({ id: n.id, startPos: { x: n.position.x, y: n.position.y } })
        }
      }
      sectionDragRef.current = {
        sectionId: sec.id,
        startPos: { x: draggedNode.position.x, y: draggedNode.position.y },
        contained
      }
    },
    [sections, rfNodes]
  )

  const handleNodeDrag = useCallback(
    (_event: unknown, draggedNode: Node) => {
      const dragInfo = sectionDragRef.current
      if (!dragInfo || draggedNode.id !== dragInfo.sectionId || dragInfo.contained.length === 0) {
        return
      }
      const dx = draggedNode.position.x - dragInfo.startPos.x
      const dy = draggedNode.position.y - dragInfo.startPos.y
      const map = new Map(dragInfo.contained.map((c) => [c.id, c.startPos]))
      setRfNodes((prev) =>
        prev.map((n) => {
          const base = map.get(n.id)
          if (!base) return n
          return { ...n, position: { x: base.x + dx, y: base.y + dy } }
        })
      )
    },
    [setRfNodes]
  )

  const handleNodeDragStop = useCallback(
    (_event: unknown, draggedNode: Node, allDragged: Node[]) => {
      const dragInfo = sectionDragRef.current
      if (draggedNode.type === 'section') {
        const dx = dragInfo ? draggedNode.position.x - dragInfo.startPos.x : 0
        const dy = dragInfo ? draggedNode.position.y - dragInfo.startPos.y : 0
        const nextPositions = { ...project.canvas.positions }
        if (dragInfo && dragInfo.contained.length > 0) {
          for (const c of dragInfo.contained) {
            nextPositions[c.id] = {
              x: Math.round(c.startPos.x + dx),
              y: Math.round(c.startPos.y + dy)
            }
          }
        }
        sectionDragRef.current = null
        onSaveCanvas(
          {
            ...project.canvas,
            positions: nextPositions,
            sections: (project.canvas.sections || []).map((s) =>
              s.id === draggedNode.id
                ? {
                    ...s,
                    x: Math.round(draggedNode.position.x),
                    y: Math.round(draggedNode.position.y)
                  }
                : s
            )
          },
          true
        )
        return
      }

      // Support multi-selected cards dragged together!
      const moved = allDragged && allDragged.length > 0 ? allDragged : [draggedNode]
      const nextPositions = { ...project.canvas.positions }
      for (const n of moved) {
        if (n.type === 'research' || n.type === 'paper') {
          nextPositions[n.id] = {
            x: Math.round(n.position.x),
            y: Math.round(n.position.y)
          }
        }
      }
      onSaveCanvas({ ...project.canvas, positions: nextPositions }, true)
    },
    [project.canvas, onSaveCanvas]
  )

  const handleConnect = useCallback(
    (conn: Connection) => {
      connectingSourceRef.current = null
      if (!conn.source || !conn.target || conn.source === conn.target) return
      if (conn.source.startsWith('sec-') || conn.target.startsWith('sec-')) return
      if (conn.source.startsWith('paper:')) {
        const paperId = conn.source.slice('paper:'.length)
        if (!conn.target.startsWith('paper:')) onLinkPaperToNode(paperId, conn.target)
      } else if (!conn.target.startsWith('paper:')) {
        onLinkNodes(conn.source, conn.target)
      }
    },
    [onLinkNodes, onLinkPaperToNode]
  )

  // Drop wire on empty canvas -> spawn a new connected child node right where you release!
  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent) => {
      const sourceId = connectingSourceRef.current
      connectingSourceRef.current = null
      if (!sourceId || sourceId.startsWith('paper:') || sourceId.startsWith('sec-')) return
      const targetEl = event.target as HTMLElement | null
      if (!targetEl?.classList.contains('react-flow__pane')) return
      const clientX = 'changedTouches' in event ? event.changedTouches[0].clientX : event.clientX
      const clientY = 'changedTouches' in event ? event.changedTouches[0].clientY : event.clientY
      const flowPos = reactFlow.screenToFlowPosition({ x: clientX, y: clientY })
      onCreateNodeAt(
        { x: Math.round(flowPos.x - 20), y: Math.round(flowPos.y - 44) },
        sourceId
      )
    },
    [reactFlow, onCreateNodeAt]
  )

  const handleNodesDelete = useCallback(
    (deleted: Node[]) => {
      const researchIds: string[] = []
      const paperIds: string[] = []
      const sectionIds: string[] = []
      for (const n of deleted) {
        if (n.type === 'research') researchIds.push(n.id)
        else if (n.type === 'paper' && n.id.startsWith('paper:')) {
          paperIds.push(n.id.slice('paper:'.length))
        } else if (n.type === 'section') sectionIds.push(n.id)
      }
      if (researchIds.length || paperIds.length || sectionIds.length) {
        onDeleteCanvasItems({ researchIds, paperIds, sectionIds })
      }
    },
    [onDeleteCanvasItems]
  )

  const handleEdgesDelete = useCallback(
    (deleted: Edge[]) => {
      for (const e of deleted) {
        if (e.id.startsWith('branch:')) onUnlinkNodes(e.source, e.target)
        else if (e.id.startsWith('cite:') && e.source.startsWith('paper:')) {
          onUnlinkPaperFromNode(e.source.slice('paper:'.length), e.target)
        }
      }
    },
    [onUnlinkNodes, onUnlinkPaperFromNode]
  )

  const handleAutoLayout = (nextDir: 'LR' | 'TB') => {
    const positions = computeAutoLayout(project.nodes, project.canvas.pinnedPapers, nextDir)
    onSaveCanvas({ ...project.canvas, direction: nextDir, positions }, true)
    setTimeout(() => reactFlow.fitView({ padding: 0.22, duration: 240 }), 40)
  }

  const selectedResearchNode = project.nodes.find((n) => n.id === selectedNodeId) || null

  // Jump to a searched node (auto-expanding collapsed ancestors if needed)
  const focusCanvasNodeById = useCallback(
    (targetId: string) => {
      if (hiddenNodeIds.has(targetId)) {
        const { ancestorIds: anc } = computeAncestorPath(project.nodes, targetId)
        const nextCollapsed = (project.canvas.collapsedNodes || []).filter((id) => !anc.has(id))
        onSaveCanvas({ ...project.canvas, collapsedNodes: nextCollapsed }, false)
      }
      onSelectNode(targetId)
      setShowCanvasSearch(false)
      setCanvasSearchQuery('')
      setTimeout(() => {
        reactFlow.fitView({ nodes: [{ id: targetId }], padding: 0.9, duration: 260, maxZoom: 1.15 })
      }, 40)
    },
    [hiddenNodeIds, project.nodes, project.canvas, onSaveCanvas, onSelectNode, reactFlow]
  )

  const canvasSearchMatches = useMemo(() => {
    const q = canvasSearchQuery.trim().toLowerCase()
    if (!q) return project.nodes.slice(0, 8)
    return project.nodes
      .filter((n) => `${n.title} ${n.body}`.toLowerCase().includes(q))
      .slice(0, 10)
  }, [project.nodes, canvasSearchQuery])

  // Debounced viewport persistence (does not push Undo history)
  const handleMoveEnd = useCallback(
    (_event: unknown, vp: { x: number; y: number; zoom: number }) => {
      if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current)
      viewportSaveTimerRef.current = setTimeout(() => {
        onSaveCanvas(
          {
            ...project.canvas,
            viewport: {
              x: Math.round(vp.x),
              y: Math.round(vp.y),
              zoom: Number(vp.zoom.toFixed(3))
            }
          },
          false
        )
      }, 350)
    },
    [project.canvas, onSaveCanvas]
  )

  useEffect(() => {
    return () => {
      if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current)
    }
  }, [])

  // MindNode / Heptabase keyboard flow: Tab (child), Enter (sibling), Space (editor), ⌘G (group), ⌘F/⌘K (search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (disableDeleteKey || inlineEditNodeId) return
      const target = e.target as HTMLElement | null
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

      if (e.metaKey && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'k')) {
        e.preventDefault()
        setShowCanvasSearch((v) => !v)
        return
      }
      if (e.key === 'Escape' && showCanvasSearch) {
        e.preventDefault()
        setShowCanvasSearch(false)
        return
      }
      if (inInput) return

      if (e.metaKey && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        handleAddOrWrapSection()
      } else if (e.key === 'Tab' && selectedResearchNode) {
        e.preventDefault()
        onForkNode(selectedResearchNode)
      } else if (e.key === 'Enter' && !e.metaKey && selectedResearchNode) {
        e.preventDefault()
        onAddSiblingNode(selectedResearchNode)
      } else if (e.key === ' ' && selectedResearchNode) {
        e.preventDefault()
        onEditNode(selectedResearchNode.id)
      } else if (e.key === 'Escape' && contextMenu) {
        setContextMenu(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    disableDeleteKey,
    inlineEditNodeId,
    showCanvasSearch,
    selectedResearchNode,
    contextMenu,
    handleAddOrWrapSection,
    onForkNode,
    onAddSiblingNode,
    onEditNode
  ])

  const filteredPapers = useMemo(() => {
    const q = paperQuery.trim().toLowerCase()
    return papers
      .filter((p) => {
        if (!q) return true
        return `${p.title} ${p.titleZh || ''} ${p.venue || ''}`.toLowerCase().includes(q)
      })
      .slice(0, 14)
  }, [papers, paperQuery])

  const contextNode = contextMenu?.nodeId
    ? project.nodes.find((n) => n.id === contextMenu.nodeId) || null
    : null

  return (
    <div
      className="canvas-wrapper"
      ref={wrapperRef}
      onDoubleClick={(e) => {
        const el = e.target as HTMLElement | null
        if (!el?.classList.contains('react-flow__pane')) return
        const pos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
        onCreateNodeAt({ x: Math.round(pos.x - 120), y: Math.round(pos.y - 40) })
      }}
      onContextMenu={(e) => {
        const el = e.target as HTMLElement | null
        if (!el?.classList.contains('react-flow__pane')) return
        e.preventDefault()
        const flowPos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          flowPos: { x: Math.round(flowPos.x - 100), y: Math.round(flowPos.y - 36) }
        })
      }}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodesDelete={handleNodesDelete}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        onConnectStart={(_e, params) => {
          connectingSourceRef.current = params.nodeId || null
        }}
        onConnectEnd={handleConnectEnd}
        onEdgesDelete={handleEdgesDelete}
        onSelectionChange={({ nodes }) => {
          const cards = nodes.filter((n) => n.type === 'research' || n.type === 'paper')
          setSelectedCount(cards.length)
        }}
        onNodeClick={(_e, n) => {
          setContextMenu(null)
          if (n.type === 'research') onSelectNode(n.id)
        }}
        onNodeContextMenu={(e, n) => {
          if (n.type !== 'research') return
          e.preventDefault()
          onSelectNode(n.id)
          const flowPos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            flowPos,
            nodeId: n.id
          })
        }}
        onPaneClick={() => {
          onSelectNode(null)
          setShowPaperPicker(false)
          setShowCanvasSearch(false)
          setContextMenu(null)
        }}
        onMoveEnd={handleMoveEnd}
        panOnScroll
        zoomOnPinch
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panOnDrag={[1, 2]}
        deleteKeyCode={disableDeleteKey || inlineEditNodeId || showCanvasSearch ? null : ['Backspace', 'Delete']}
        minZoom={0.22}
        maxZoom={2}
        defaultViewport={project.canvas.viewport}
        fitView={!project.canvas.viewport}
        fitViewOptions={{ padding: 0.22 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={28}
          size={1}
          color="hsl(var(--faint-foreground) / 0.18)"
        />
      </ReactFlow>

      {/* macOS Context Menu */}
      {contextMenu && (
        <div
          className="ctx-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextNode ? (
            <>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  onEditNode(contextNode.id)
                }}
              >
                <Pencil size={12} /> <span>编辑 Markdown</span> <kbd>Space</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  onForkNode(contextNode)
                }}
              >
                <GitFork size={12} /> <span>新建子节点</span> <kbd>Tab</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  onAddSiblingNode(contextNode)
                }}
              >
                <Plus size={12} /> <span>新建同级节点</span> <kbd>Enter</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  onPasteChildNode(contextNode)
                }}
              >
                <ClipboardPaste size={12} /> <span>粘贴剪贴板为子节点</span> <kbd>⇧⌘V</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  onCopyBranchContext(contextNode.id)
                }}
              >
                <Copy size={12} /> <span>复制分支给 AI</span> <kbd>⇧⌘C</kbd>
              </button>
              {(childrenMap.get(contextNode.id)?.length || 0) > 0 && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    setContextMenu(null)
                    handleToggleCollapse(contextNode.id)
                  }}
                >
                  <ChevronRight size={12} />
                  <span>{collapsedSet.has(contextNode.id) ? '展开子树' : '折叠子树'}</span>
                </button>
              )}
              <div className="ctx-sep" />
              <div className="ctx-lights-row">
                {(
                  [
                    ['green', 'promising', '绿灯'],
                    ['blue', 'active', '蓝灯'],
                    ['red', 'abandoned', '红灯']
                  ] as ['green' | 'blue' | 'red', NodeStatus, string][]
                ).map(([color, st, label]) => (
                  <button
                    key={color}
                    className={`ctx-light-btn ${nodeToLight(contextNode.status) === color ? 'active' : ''}`}
                    onClick={() => {
                      setContextMenu(null)
                      onUpdateNodeQuick({ ...contextNode, status: st })
                    }}
                    title={label}
                  >
                    <span className={`signal-dot light-${color} active`} />
                  </button>
                ))}
              </div>
              <div className="ctx-sep" />
              <button
                className="ctx-item danger-text"
                onClick={() => {
                  setContextMenu(null)
                  onDeleteCanvasItems({
                    researchIds: [contextNode.id],
                    paperIds: [],
                    sectionIds: []
                  })
                }}
              >
                <Trash2 size={12} /> <span>删除节点</span> <kbd>⌫</kbd>
              </button>
            </>
          ) : (
            <>
              <button
                className="ctx-item"
                onClick={() => {
                  const pos = contextMenu.flowPos
                  setContextMenu(null)
                  onCreateNodeAt(pos)
                }}
              >
                <Plus size={12} /> <span>在此新建节点</span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  handleAddOrWrapSection()
                }}
              >
                <Group size={12} /> <span>新建分组框</span> <kbd>⌘G</kbd>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  handleAutoLayout(direction)
                }}
              >
                <LayoutGrid size={12} /> <span>自动整理布局</span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  setContextMenu(null)
                  reactFlow.fitView({ padding: 0.22, duration: 240 })
                }}
              >
                <Maximize2 size={12} /> <span>适配全图</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Quick Paper Popover */}
      {showPaperPicker && (
        <div className="canvas-paper-popover">
          <div className="minimal-search" style={{ width: '100%' }}>
            <Search size={12} />
            <input
              type="text"
              autoFocus
              placeholder="搜索 Shiori / 本地论文加入画布..."
              value={paperQuery}
              onChange={(e) => setPaperQuery(e.target.value)}
            />
          </div>
          <div className="canvas-paper-popover-list">
            {filteredPapers.map((p) => (
              <button
                key={p.id}
                className="canvas-paper-popover-item"
                onClick={() => {
                  const center = getViewportCenter()
                  onPinPaperAt(p.id, center.x - 160, center.y)
                  setShowPaperPicker(false)
                }}
              >
                <BookOpen size={12} className="muted-icon" />
                <span className="truncate">{p.titleZh || p.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* In-Canvas Quick Node Search (⌘F / ⌘K) */}
      {showCanvasSearch && (
        <div className="canvas-search-bar" onClick={(e) => e.stopPropagation()}>
          <div className="canvas-search-input-row">
            <Search size={14} className="muted-icon" />
            <input
              type="text"
              autoFocus
              placeholder="搜索画布节点标题或正文并跳转..."
              value={canvasSearchQuery}
              onChange={(e) => setCanvasSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canvasSearchMatches[0]) {
                  e.preventDefault()
                  focusCanvasNodeById(canvasSearchMatches[0].id)
                } else if (e.key === 'Escape') {
                  setShowCanvasSearch(false)
                }
              }}
            />
            <button className="icon-btn tiny" onClick={() => setShowCanvasSearch(false)}>
              <X size={12} />
            </button>
          </div>
          {canvasSearchMatches.length > 0 && (
            <div className="canvas-search-results">
              {canvasSearchMatches.map((m) => (
                <button
                  key={m.id}
                  className="canvas-search-item"
                  onClick={() => focusCanvasNodeById(m.id)}
                >
                  <span className={`signal-dot light-${nodeToLight(m.status)} active`} />
                  <span className="truncate">{m.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Quiet Zoom Indicator (bottom-left) */}
      <div className="canvas-zoom-pill">
        <button
          className="zoom-step-btn"
          onClick={() => reactFlow.zoomOut({ duration: 150 })}
          title="缩小"
        >
          <Minus size={12} />
        </button>
        <button
          className="zoom-value-btn"
          onClick={() => reactFlow.fitView({ padding: 0.22, duration: 220 })}
          title="点击适配全图"
        >
          {Math.round(viewport.zoom * 100)}%
        </button>
        <button
          className="zoom-step-btn"
          onClick={() => reactFlow.zoomIn({ duration: 150 })}
          title="放大"
        >
          <Plus size={12} />
        </button>
      </div>

      {/* Minimal Icon Floating Bottom Dock */}
      <div className="canvas-dock">
        <button
          className="dock-icon-btn"
          onClick={() => onCreateNodeAt(getViewportCenter())}
          title="新建节点（或双击空白处）"
        >
          <Plus size={15} />
        </button>
        <button
          className="dock-icon-btn"
          disabled={!selectedResearchNode}
          onClick={() => selectedResearchNode && onForkNode(selectedResearchNode)}
          title="新建子节点 (Tab)"
        >
          <GitFork size={14} />
        </button>
        <button
          className="dock-icon-btn"
          onClick={() => setShowPaperPicker((v) => !v)}
          title="从 Shiori 添加论文卡片"
        >
          <BookOpen size={14} />
        </button>
        <button
          className="dock-icon-btn"
          onClick={handleAddOrWrapSection}
          title={selectedCount > 1 ? `打包选中的 ${selectedCount} 张卡片 (⌘G)` : '新建分组框 (⌘G)'}
        >
          <Group size={14} />
        </button>
        <button
          className="dock-icon-btn"
          onClick={() => handleAutoLayout(direction === 'LR' ? 'TB' : 'LR')}
          title="自动排版并切换方向"
        >
          <LayoutGrid size={14} />
        </button>

        {(canUndo || canRedo) && (
          <>
            <div className="bar-divider" />
            <button className="dock-icon-btn" disabled={!canUndo} onClick={onUndo} title="撤销 (⌘Z)">
              <Undo2 size={14} />
            </button>
            <button className="dock-icon-btn" disabled={!canRedo} onClick={onRedo} title="重做 (⇧⌘Z)">
              <Redo2 size={14} />
            </button>
          </>
        )}

        {selectedResearchNode && (
          <>
            <div className="bar-divider" />
            <button
              className="dock-btn primary"
              onClick={() => onCopyBranchContext(selectedResearchNode.id)}
              title="复制上游路径给 AI (⇧⌘C)"
            >
              <Copy size={13} /> 复制给 AI
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export const CanvasView: React.FC<CanvasViewProps> = (props) => (
  <ReactFlowProvider>
    <CanvasInner {...props} />
  </ReactFlowProvider>
)
