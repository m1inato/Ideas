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
  useUpdateNodeInternals,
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
  Download,
  GitBranch,
  GitFork,
  Group,
  Image as ImageIcon,
  Play,
  LayoutGrid,
  Maximize2,
  Minus,
  Paperclip,
  Pencil,
  Plus,
  Redo2,
  Search,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import { NODE_STATUSES, nextQuickNodeStatus, nodeStatusOption } from '../../../shared/status'
import type {
  CanvasNodePosition,
  CanvasPatch,
  CanvasSection,
  CanvasViewport,
  NodePatch,
  PaperRecord,
  ProjectRecord,
  ResearchNode
} from '../../../shared/types'
import { cardMediaHeight, cardMediaItems, type CardMediaItem } from '../lib/cardMedia'
import { summarizeForCard } from '../lib/cardText'
import { hasFiles } from '../lib/files'
import { computeAncestorPath, computeAutoLayout, PAPER_NODE_H, PAPER_NODE_W, RESEARCH_NODE_H, RESEARCH_NODE_W } from '../lib/layout'
import { MediaLightbox } from './MediaLightbox'
import { MetricChips } from './MetricChips'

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
  media: CardMediaItem[]
  showMedia: boolean
  onPreviewMedia: (items: CardMediaItem[], index: number) => void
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


const ResearchNodeCard: React.FC<NodeProps<Node<ResearchCardData>>> = ({ id, data, selected }) => {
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
    onClickGit,
    media,
    showMedia,
    onPreviewMedia
  } = data
  const [titleDraft, setTitleDraft] = useState(node.title)
  const inputRef = useRef<HTMLInputElement>(null)
  const committedRef = useRef(false)

  useEffect(() => setTitleDraft(node.title), [node.title])

  useEffect(() => {
    if (!isInlineEditing) return
    committedRef.current = false
    const t = setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 10)
    return () => clearTimeout(t)
  }, [isInlineEditing])

  const commitOnce = (value: string): void => {
    if (committedRef.current) return
    committedRef.current = true
    onCommitInlineTitle(node, value)
  }

  const targetPos = direction === 'LR' ? Position.Left : Position.Top
  const sourcePos = direction === 'LR' ? Position.Right : Position.Bottom
  // Handles moved (left/right ↔ top/bottom): React Flow must re-measure them or edges keep the old sides
  const updateNodeInternals = useUpdateNodeInternals()
  useEffect(() => updateNodeInternals(id), [direction, id, updateNodeInternals])
  const thumbs = showMedia ? media : []
  // With thumbnails the text block stays compact; without them the card shows more of the note
  const textBlocks = useMemo(
    () => summarizeForCard(node.body, thumbs.length > 0 ? 4 : 6, thumbs.length > 0 ? 200 : 300),
    [node.body, thumbs.length]
  )
  const statusOpt = nodeStatusOption(node.status)
  const deadEnd = node.status === 'abandoned' || node.status === 'paused'

  return (
    <div
      className={['calm-card', selected ? 'is-selected' : '', hasFocus && !isInLineage ? 'is-dimmed' : '', node.status === 'abandoned' ? 'is-abandoned' : ''].join(' ')}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (!isInlineEditing) onEdit(node.id)
      }}
    >
      {/* Input side: invisible, snaps when a connection is dragged near the card */}
      <Handle type="target" position={targetPos} className="rf-handle target-handle" />

      <div className="calm-card-head">
        <button
          className={`signal-dot light-${statusOpt.light} active card-light-btn nodrag`}
          onClick={(e) => {
            e.stopPropagation()
            onCycleLight(node)
          }}
          title={`${statusOpt.label} · 点击切换 进行中 / 有希望 / 已放弃（右键或编辑器里可选全部状态）`}
        />
        {isInlineEditing ? (
          <input
            ref={inputRef}
            className="calm-inline-title-input nodrag"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => commitOnce(titleDraft)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                e.preventDefault()
                commitOnce(titleDraft)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                committedRef.current = true
                setTitleDraft(node.title)
                onCancelInlineTitle()
              }
            }}
          />
        ) : (
          <div className="calm-card-title">{node.title}</div>
        )}
      </div>

      {!isInlineEditing && (textBlocks.length > 0 || node.metrics.length > 0 || (deadEnd && node.failureReason)) && (
        <div className="calm-card-text">
          {textBlocks.length > 0 && (
            <div className="calm-card-body">
              {textBlocks.map((b, i) =>
                b.kind === 'h' ? (
                  <div key={i} className="card-text-h">
                    {b.text}
                  </div>
                ) : b.kind === 'p' ? (
                  <p key={i} className="card-text-p">
                    {b.text}
                  </p>
                ) : (
                  <div key={i} className={`card-text-li ${b.kind === 'task' && b.done ? 'is-done' : ''}`}>
                    <span className="card-text-mark">{b.kind === 'task' ? (b.done ? '☑' : '☐') : '•'}</span>
                    <span className="card-text-li-body">{b.text}</span>
                  </div>
                )
              )}
            </div>
          )}
          {node.metrics.length > 0 && <MetricChips metrics={node.metrics} max={4} className="calm-card-metrics" />}
          {deadEnd && node.failureReason && (
            <div className="calm-card-failure" title={node.failureReason}>
              ✗ {node.failureReason}
            </div>
          )}
        </div>
      )}

      {thumbs.length > 0 && !isInlineEditing && (
        <>
          {/* Text above, pictures below — separated by an airy rule */}
          <div className="calm-card-divider" />
          <div className={`card-media count-${Math.min(thumbs.length, 3)} nodrag`}>
            {thumbs.slice(0, 3).map((m, i) => (
              <button
                key={m.url}
                className="card-media-item"
                onClick={(e) => {
                  e.stopPropagation()
                  onPreviewMedia(thumbs, i)
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                title={m.label}
              >
                {m.kind === 'video' ? <video src={m.url} muted preload="metadata" /> : <img src={m.url} alt={m.label} loading="lazy" draggable={false} />}
                {m.kind === 'video' && (
                  <span className="card-media-play">
                    <Play size={14} />
                  </span>
                )}
                {i === 2 && thumbs.length > 3 && <span className="card-media-more">+{thumbs.length - 3}</span>}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="calm-card-bottom">
        <div className="calm-card-badges nodrag">
          {node.gitCommit && (
            <div className="calm-git-wrap">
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
          )}
          {!showMedia && media.length > 0 && (
            <button
              className="calm-badge"
              onClick={(e) => {
                e.stopPropagation()
                onPreviewMedia(media, 0)
              }}
              title={`${media.length} 张图片 / 视频（点击预览；可在设置中改为在卡片上展开）`}
            >
              <ImageIcon size={10} /> {media.length}
            </button>
          )}
          {node.media.some((m) => m.kind === 'link') && (
            <span className="calm-badge is-static" title="文件附件">
              <Paperclip size={10} /> {node.media.filter((m) => m.kind === 'link').length}
            </span>
          )}
        </div>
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

      {/* Output side: a "+" to drag a new link or child from */}
      <Handle type="source" position={sourcePos} className="rf-handle subtle-handle source-handle" title="拖出连线到其他卡片，或拖到空白处新建子节点" />
    </div>
  )
}

const PaperNodeCard: React.FC<NodeProps<Node<PaperCardData>>> = ({ id, data, selected }) => {
  const { paper, isInLineage, hasFocus, direction, onOpenPaper, onUnpin } = data
  const sourcePos = direction === 'LR' ? Position.Right : Position.Bottom
  const updateNodeInternals = useUpdateNodeInternals()
  useEffect(() => updateNodeInternals(id), [direction, id, updateNodeInternals])
  return (
    <div
      className={['calm-paper-card', selected ? 'is-selected' : '', hasFocus && !isInLineage ? 'is-dimmed' : ''].join(' ')}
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
        <div className="calm-paper-sub truncate">{paper.idea.keyMechanism || [paper.venue, paper.year].filter(Boolean).join(' · ')}</div>
      )}
      <Handle type="source" position={sourcePos} className="rf-handle subtle-handle paper-handle" />
    </div>
  )
}

const SectionNodeCard: React.FC<NodeProps<Node<SectionCardData>>> = ({ data, selected }) => {
  const { section, onRename, onCycleColor, onDelete, onResizeEnd } = data
  const [editing, setEditing] = useState(false)
  const [titleDraft, setTitleDraft] = useState(section.title)
  useEffect(() => setTitleDraft(section.title), [section.title])

  const commit = (): void => {
    setEditing(false)
    const next = titleDraft.trim() || '分组'
    if (next !== section.title) onRename(section.id, next)
  }

  return (
    <div className={`rf-section-box improved-section tint-${section.color} ${selected ? 'is-selected' : ''}`}>
      <NodeResizer
        minWidth={240}
        minHeight={160}
        isVisible={selected}
        lineClassName="section-resize-line"
        handleClassName="section-resize-handle"
        onResizeEnd={(_e, params) => onResizeEnd(section.id, Math.round(params.width), Math.round(params.height))}
      />
      <div className="rf-section-header improved-section-header">
        {editing ? (
          <input
            className="rf-section-title-input nodrag"
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') commit()
              if (e.key === 'Escape') {
                setTitleDraft(section.title)
                setEditing(false)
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

const nodeTypes = { research: ResearchNodeCard, paper: PaperNodeCard, section: SectionNodeCard }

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
  /** A modal is open — canvas keyboard shortcuts are off */
  disableShortcuts?: boolean
  canUndo: boolean
  canRedo: boolean
  focusRequest: { nodeId: string; nonce: number } | null
  onUndo: () => void
  onRedo: () => void
  onSelectNode: (nodeId: string | null) => void
  onEditNode: (nodeId: string) => void
  onClearInlineEdit: () => void
  onPatchNode: (nodeId: string, patch: NodePatch, label: string) => void
  onUpdateCanvas: (patch: CanvasPatch, label: string, undoable?: boolean) => void
  onSetViewport: (viewport: CanvasViewport) => void
  onCreateNodeAt: (pos: CanvasNodePosition, parentId?: string) => void
  onForkNode: (parentNode: ResearchNode) => void
  onPasteChildNode: (parentNode: ResearchNode) => void
  onAddSiblingNode: (node: ResearchNode) => void
  onOpenPaper: (paperId: string) => void
  onDeleteCanvasItems: (payload: { researchIds: string[]; paperIds: string[]; sectionIds: string[] }) => void
  onLinkNodes: (parentId: string, childId: string) => void
  onUnlinkNodes: (parentId: string, childId: string) => void
  onLinkPaperToNode: (paperId: string, nodeId: string) => void
  onUnlinkPaperFromNode: (paperId: string, nodeId: string) => void
  onUnpinPaper: (paperId: string) => void
  onPinPaperAt: (paperId: string, x: number, y: number) => void
  onCopyBranchContext: (nodeId: string) => void
  onFocusGitCommit: (hash: string) => void
  /** targetNodeId: the files were dropped onto this card (attach to it) */
  onDropFiles: (files: File[], pos: CanvasNodePosition, targetNodeId?: string) => void
  /** Global setting: show image / video thumbnails on cards */
  showCardMedia: boolean
}

const CanvasInner: React.FC<CanvasViewProps> = ({
  project,
  papers,
  selectedNodeId,
  inlineEditNodeId,
  disableShortcuts,
  canUndo,
  canRedo,
  focusRequest,
  onUndo,
  onRedo,
  onSelectNode,
  onEditNode,
  onClearInlineEdit,
  onPatchNode,
  onUpdateCanvas,
  onSetViewport,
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
  onCopyBranchContext,
  onFocusGitCommit,
  onDropFiles,
  showCardMedia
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
  const [dropActive, setDropActive] = useState(false)
  const [preview, setPreview] = useState<{ items: CardMediaItem[]; index: number } | null>(null)
  const openPreview = useCallback((items: CardMediaItem[], index: number) => setPreview({ items, index }), [])
  const mediaByNode = useMemo(
    () => new Map(project.nodes.map((n) => [n.id, cardMediaItems(n, project.dirPath)])),
    [project.nodes, project.dirPath]
  )
  // Real rendered card heights (kept up to date by React Flow) — the estimate is only a fallback
  const measuredHeightsRef = useRef(new Map<string, number>())
  const heightOf = useCallback(
    (n: ResearchNode) =>
      measuredHeightsRef.current.get(n.id) ??
      RESEARCH_NODE_H + (showCardMedia ? cardMediaHeight(mediaByNode.get(n.id)?.length ?? 0) : 0),
    [showCardMedia, mediaByNode]
  )
  const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const connectingSourceRef = useRef<string | null>(null)
  const draggingRef = useRef(false)
  const sectionDragRef = useRef<{
    sectionId: string
    startPos: CanvasNodePosition
    contained: { id: string; startPos: CanvasNodePosition }[]
  } | null>(null)

  const direction = project.canvas.direction || 'LR'
  const sections = useMemo(() => project.canvas.sections || [], [project.canvas.sections])
  const collapsedSet = useMemo(() => new Set(project.canvas.collapsedNodes || []), [project.canvas.collapsedNodes])
  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers])

  const { childrenMap, hiddenNodeIds, hiddenDescendantCountMap } = useMemo(() => {
    const cMap = new Map<string, string[]>()
    for (const n of project.nodes) {
      for (const pid of n.parents) cMap.set(pid, [...(cMap.get(pid) || []), n.id])
    }
    const hidden = new Set<string>()
    let changed = true
    while (changed) {
      changed = false
      for (const n of project.nodes) {
        if (hidden.has(n.id) || n.parents.length === 0) continue
        if (n.parents.every((pid) => collapsedSet.has(pid) || hidden.has(pid))) {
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
      const collapsed = (project.canvas.collapsedNodes || []).includes(nodeId)
      onUpdateCanvas(collapsed ? { expand: [nodeId] } : { collapse: [nodeId] }, collapsed ? '展开子树' : '折叠子树')
    },
    [project.canvas.collapsedNodes, onUpdateCanvas]
  )

  const handleUnbindGit = useCallback(
    (node: ResearchNode) => onPatchNode(node.id, { set: { gitCommit: null, gitBranch: null } }, '解绑 Git'),
    [onPatchNode]
  )

  const { ancestorIds, ancestorEdgeIds } = useMemo(() => computeAncestorPath(project.nodes, selectedNodeId), [project.nodes, selectedNodeId])

  const lineagePaperIds = useMemo(() => {
    const s = new Set<string>()
    for (const rn of project.nodes) if (ancestorIds.has(rn.id)) for (const pid of rn.papers) s.add(pid)
    return s
  }, [project.nodes, ancestorIds])

  const getViewportCenter = useCallback((): CanvasNodePosition => {
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (!rect) return { x: 240, y: 180 }
    const p = reactFlow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    return { x: Math.round(p.x - RESEARCH_NODE_W / 2), y: Math.round(p.y - RESEARCH_NODE_H / 2) }
  }, [reactFlow])

  const updateSection = useCallback(
    (id: string, patch: Partial<CanvasSection>, label: string) => {
      const s = sections.find((x) => x.id === id)
      if (s) onUpdateCanvas({ upsertSections: [{ ...s, ...patch }] }, label)
    },
    [sections, onUpdateCanvas]
  )

  const handleRenameSection = useCallback((id: string, title: string) => updateSection(id, { title }, '重命名分组'), [updateSection])
  const handleCycleSectionColor = useCallback(
    (id: string) => {
      const s = sections.find((x) => x.id === id)
      if (!s) return
      const idx = SECTION_COLORS.indexOf(s.color)
      updateSection(id, { color: SECTION_COLORS[(idx + 1) % SECTION_COLORS.length] }, '分组底色')
    },
    [sections, updateSection]
  )
  const handleDeleteSection = useCallback((id: string) => onUpdateCanvas({ removeSections: [id] }, '删除分组'), [onUpdateCanvas])
  const handleResizeSection = useCallback(
    (id: string, width: number, height: number) => updateSection(id, { width, height }, '调整分组大小'),
    [updateSection]
  )

  const handleCommitInlineTitle = useCallback(
    (node: ResearchNode, nextTitle: string) => {
      const trimmed = nextTitle.trim()
      onClearInlineEdit()
      if (trimmed && trimmed !== node.title) onPatchNode(node.id, { set: { title: trimmed } }, '重命名节点')
    },
    [onClearInlineEdit, onPatchNode]
  )

  const handleCycleLight = useCallback(
    (node: ResearchNode) => onPatchNode(node.id, { set: { status: nextQuickNodeStatus(node.status) } }, '修改状态'),
    [onPatchNode]
  )

  // Full dagre layout only when some card has no saved position — not on every click
  const fallbackLayout = useMemo(() => {
    const positions = project.canvas.positions
    const missing =
      project.nodes.some((n) => !positions[n.id]) || project.canvas.pinnedPapers.some((pid) => !positions[`paper:${pid}`])
    return missing ? computeAutoLayout(project.nodes, project.canvas.pinnedPapers, direction, heightOf) : {}
  }, [project.nodes, project.canvas.positions, project.canvas.pinnedPapers, direction])

  const computedNodes = useMemo<Node[]>(() => {
    const out: Node[] = []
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
      out.push({
        id: rn.id,
        type: 'research',
        position: project.canvas.positions[rn.id] || fallbackLayout[rn.id] || { x: 100, y: 120 },
        data: {
          node: rn,
          isInLineage: ancestorIds.has(rn.id),
          hasFocus: Boolean(selectedNodeId),
          isInlineEditing: inlineEditNodeId === rn.id,
          hasChildren: (childrenMap.get(rn.id) || []).length > 0,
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
          onClickGit: onFocusGitCommit,
          media: mediaByNode.get(rn.id) ?? [],
          showMedia: showCardMedia,
          onPreviewMedia: openPreview
        } satisfies ResearchCardData
      })
    }
    for (const pid of new Set(project.canvas.pinnedPapers)) {
      const paper = paperMap.get(pid)
      if (!paper) continue
      const rfId = `paper:${pid}`
      out.push({
        id: rfId,
        type: 'paper',
        position: project.canvas.positions[rfId] || fallbackLayout[rfId] || { x: 60, y: 20 },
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
    fallbackLayout,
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

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node>([])
  useEffect(() => {
    const m = measuredHeightsRef.current
    for (const n of rfNodes) if (n.type === 'research' && n.measured?.height) m.set(n.id, n.measured.height)
  }, [rfNodes])
  const lastSelectedRef = useRef<string | null | undefined>(undefined)

  // Sync without throwing away React Flow's measurements (which would hide every card for a frame)
  // or a multi-selection; never while a drag is in progress.
  useEffect(() => {
    if (draggingRef.current) return
    const selectionChanged = lastSelectedRef.current !== selectedNodeId
    lastSelectedRef.current = selectedNodeId
    setRfNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]))
      return computedNodes.map((n) => {
        const p = prevMap.get(n.id)
        const selected = n.type === 'research' && selectionChanged ? n.id === selectedNodeId : Boolean(p?.selected)
        return p?.measured ? { ...n, selected, measured: p.measured } : { ...n, selected }
      })
    })
  }, [computedNodes, selectedNodeId, setRfNodes])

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
        edges.push({
          id: edgeId,
          source: pid,
          target: rn.id,
          type: 'default',
          style: {
            stroke: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--border-strong))',
            strokeWidth: isLineage ? 2 : 1.35,
            strokeDasharray: rn.status === 'abandoned' ? '4 4' : undefined,
            opacity: selectedNodeId && !isLineage ? 0.22 : 0.85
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
            stroke: isLineagePaper ? 'hsl(var(--primary) / 0.65)' : 'hsl(var(--faint-foreground) / 0.42)',
            strokeWidth: 1.25,
            strokeDasharray: '4 4',
            opacity: selectedNodeId && !isLineagePaper ? 0.22 : 1
          }
        })
      }
    }
    return edges
  }, [project.nodes, project.canvas.pinnedPapers, hiddenNodeIds, ancestorEdgeIds, ancestorIds, selectedNodeId])

  const handleAddOrWrapSection = useCallback(() => {
    const selectedCards = rfNodes.filter((n) => n.selected && (n.type === 'research' || n.type === 'paper'))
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
    onUpdateCanvas({ upsertSections: [next] }, '新建分组')
  }, [rfNodes, getViewportCenter, onUpdateCanvas])

  const handleNodeDragStart = useCallback(
    (_event: unknown, draggedNode: Node) => {
      draggingRef.current = true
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
      sectionDragRef.current = { sectionId: sec.id, startPos: { x: draggedNode.position.x, y: draggedNode.position.y }, contained }
    },
    [sections, rfNodes]
  )

  const handleNodeDrag = useCallback(
    (_event: unknown, draggedNode: Node) => {
      const info = sectionDragRef.current
      if (!info || draggedNode.id !== info.sectionId || info.contained.length === 0) return
      const dx = draggedNode.position.x - info.startPos.x
      const dy = draggedNode.position.y - info.startPos.y
      const map = new Map(info.contained.map((c) => [c.id, c.startPos]))
      setRfNodes((prev) =>
        prev.map((n) => {
          const base = map.get(n.id)
          return base ? { ...n, position: { x: base.x + dx, y: base.y + dy } } : n
        })
      )
    },
    [setRfNodes]
  )

  const handleNodeDragStop = useCallback(
    (_event: unknown, draggedNode: Node, allDragged: Node[]) => {
      draggingRef.current = false
      const info = sectionDragRef.current
      sectionDragRef.current = null
      const positions: Record<string, CanvasNodePosition> = {}
      if (draggedNode.type === 'section') {
        const dx = info ? draggedNode.position.x - info.startPos.x : 0
        const dy = info ? draggedNode.position.y - info.startPos.y : 0
        for (const c of info?.contained ?? []) positions[c.id] = { x: Math.round(c.startPos.x + dx), y: Math.round(c.startPos.y + dy) }
        const sec = sections.find((s) => s.id === draggedNode.id)
        onUpdateCanvas(
          {
            positions,
            upsertSections: sec ? [{ ...sec, x: Math.round(draggedNode.position.x), y: Math.round(draggedNode.position.y) }] : []
          },
          '移动分组'
        )
        return
      }
      const moved = allDragged && allDragged.length > 0 ? allDragged : [draggedNode]
      for (const n of moved) {
        if (n.type === 'research' || n.type === 'paper') positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) }
      }
      if (Object.keys(positions).length > 0) onUpdateCanvas({ positions }, '移动卡片')
    },
    [sections, onUpdateCanvas]
  )

  const handleConnect = useCallback(
    (conn: Connection) => {
      connectingSourceRef.current = null
      if (!conn.source || !conn.target || conn.source === conn.target) return
      if (conn.source.startsWith('sec-') || conn.target.startsWith('sec-')) return
      if (conn.source.startsWith('paper:')) {
        if (!conn.target.startsWith('paper:')) onLinkPaperToNode(conn.source.slice('paper:'.length), conn.target)
      } else if (!conn.target.startsWith('paper:')) {
        onLinkNodes(conn.source, conn.target)
      }
    },
    [onLinkNodes, onLinkPaperToNode]
  )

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
      onCreateNodeAt({ x: Math.round(flowPos.x - 20), y: Math.round(flowPos.y - 44) }, sourceId)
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
        else if (n.type === 'paper' && n.id.startsWith('paper:')) paperIds.push(n.id.slice('paper:'.length))
        else if (n.type === 'section') sectionIds.push(n.id)
      }
      if (researchIds.length || paperIds.length || sectionIds.length) onDeleteCanvasItems({ researchIds, paperIds, sectionIds })
    },
    [onDeleteCanvasItems]
  )

  const handleEdgesDelete = useCallback(
    (deleted: Edge[]) => {
      for (const e of deleted) {
        if (e.id.startsWith('branch:')) onUnlinkNodes(e.source, e.target)
        else if (e.id.startsWith('cite:') && e.source.startsWith('paper:')) onUnlinkPaperFromNode(e.source.slice('paper:'.length), e.target)
      }
    },
    [onUnlinkNodes, onUnlinkPaperFromNode]
  )

  const handleAutoLayout = (nextDir: 'LR' | 'TB'): void => {
    const positions = computeAutoLayout(project.nodes, project.canvas.pinnedPapers, nextDir, heightOf)
    onUpdateCanvas({ direction: nextDir, positions }, '自动排版')
    setTimeout(() => void reactFlow.fitView({ padding: 0.22, duration: 240 }), 60)
  }

  const selectedResearchNode = project.nodes.find((n) => n.id === selectedNodeId) || null

  const focusCanvasNodeById = useCallback(
    (targetId: string) => {
      if (hiddenNodeIds.has(targetId)) {
        const { ancestorIds: anc } = computeAncestorPath(project.nodes, targetId)
        const toExpand = (project.canvas.collapsedNodes || []).filter((id) => anc.has(id))
        if (toExpand.length > 0) onUpdateCanvas({ expand: toExpand }, '展开子树', false)
      }
      onSelectNode(targetId)
      setShowCanvasSearch(false)
      setCanvasSearchQuery('')
      setTimeout(() => void reactFlow.fitView({ nodes: [{ id: targetId }], padding: 0.9, duration: 260, maxZoom: 1.15 }), 80)
    },
    [hiddenNodeIds, project.nodes, project.canvas.collapsedNodes, onUpdateCanvas, onSelectNode, reactFlow]
  )

  // Global search (⌘P) asked us to show a node
  useEffect(() => {
    if (focusRequest) focusCanvasNodeById(focusRequest.nodeId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce])

  const canvasSearchMatches = useMemo(() => {
    const q = canvasSearchQuery.trim().toLowerCase()
    if (!q) return project.nodes.slice(0, 8)
    return project.nodes.filter((n) => `${n.title} ${n.body} ${n.failureReason ?? ''}`.toLowerCase().includes(q)).slice(0, 10)
  }, [project.nodes, canvasSearchQuery])

  // Only the viewport field is written — a stale copy of the canvas can never be saved back
  const handleMoveEnd = useCallback(
    (_event: unknown, vp: { x: number; y: number; zoom: number }) => {
      if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current)
      viewportSaveTimerRef.current = setTimeout(() => onSetViewport({ x: vp.x, y: vp.y, zoom: vp.zoom }), 400)
    },
    [onSetViewport]
  )

  useEffect(
    () => () => {
      if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current)
    },
    []
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (disableShortcuts || inlineEditNodeId || preview) return
      const target = e.target as HTMLElement | null
      const inInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      )
      if (e.metaKey && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'k') && (!inInput || target?.closest('.canvas-wrapper'))) {
        e.preventDefault()
        setShowCanvasSearch((v) => !v)
        return
      }
      if (e.key === 'Escape' && showCanvasSearch) {
        e.preventDefault()
        setShowCanvasSearch(false)
        return
      }
      // Tab / Enter / Space only act on the canvas — not while a sidebar button or field has focus
      const inCanvasScope = !target || target === document.body || Boolean(target.closest('.canvas-wrapper'))
      if (inInput || !inCanvasScope) return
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
  }, [disableShortcuts, inlineEditNodeId, preview, showCanvasSearch, selectedResearchNode, contextMenu, handleAddOrWrapSection, onForkNode, onAddSiblingNode, onEditNode])

  const filteredPapers = useMemo(() => {
    const q = paperQuery.trim().toLowerCase()
    return papers
      .filter((p) => !q || `${p.title} ${p.titleZh || ''} ${p.venue || ''} ${p.authors.join(' ')} ${p.tags.join(' ')}`.toLowerCase().includes(q))
      .slice(0, 14)
  }, [papers, paperQuery])

  const contextNode = contextMenu?.nodeId ? project.nodes.find((n) => n.id === contextMenu.nodeId) || null : null

  return (
    <div
      className={`canvas-wrapper ${dropActive ? 'is-drop-target' : ''}`}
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
        setContextMenu({ x: e.clientX, y: e.clientY, flowPos: { x: Math.round(flowPos.x - 100), y: Math.round(flowPos.y - 36) } })
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!dropActive) setDropActive(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setDropActive(false)
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        setDropActive(false)
        const pos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
        const card = (e.target as HTMLElement | null)?.closest?.('.react-flow__node-research')
        onDropFiles(Array.from(e.dataTransfer.files), { x: Math.round(pos.x - 120), y: Math.round(pos.y - 40) }, card?.getAttribute('data-id') ?? undefined)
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
        onSelectionChange={({ nodes }) => setSelectedCount(nodes.filter((n) => n.type === 'research' || n.type === 'paper').length)}
        onNodeClick={(_e, n) => {
          setContextMenu(null)
          if (n.type === 'research') onSelectNode(n.id)
        }}
        onNodeContextMenu={(e, n) => {
          if (n.type !== 'research') return
          e.preventDefault()
          onSelectNode(n.id)
          setContextMenu({ x: e.clientX, y: e.clientY, flowPos: reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY }), nodeId: n.id })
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
        zoomOnDoubleClick={false}
        connectionRadius={56}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panOnDrag={[1, 2]}
        deleteKeyCode={disableShortcuts || inlineEditNodeId || showCanvasSearch || preview ? null : ['Backspace', 'Delete']}
        minZoom={0.22}
        maxZoom={2}
        defaultViewport={project.canvas.viewport}
        fitView={!project.canvas.viewport}
        fitViewOptions={{ padding: 0.22 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={28} size={1} color="hsl(var(--faint-foreground) / 0.18)" />
      </ReactFlow>

      {preview && <MediaLightbox items={preview.items} index={preview.index} onClose={() => setPreview(null)} />}

      {dropActive && (
        <div className="canvas-drop-overlay">
          <Download size={18} />
          <span>松开以导入：拖到卡片上 → 附加到该卡片；拖到空白处 → 图片 / 视频新建节点，PDF 建论文卡片</span>
        </div>
      )}

      {contextMenu && (
        <div
          className="ctx-menu"
          ref={(el) => {
            // Keep the menu inside the window (it used to spill over the dock / off-screen near the bottom)
            if (!el) return
            const r = el.getBoundingClientRect()
            const left = Math.max(8, Math.min(contextMenu.x, window.innerWidth - r.width - 8))
            const top = Math.max(48, Math.min(contextMenu.y, window.innerHeight - r.height - 8))
            el.style.left = `${left}px`
            el.style.top = `${top}px`
          }}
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
              <div className="ctx-status-list">
                {NODE_STATUSES.map((s) => (
                  <button
                    key={s.value}
                    className={`ctx-status-btn ${contextNode.status === s.value ? 'active' : ''}`}
                    onClick={() => {
                      setContextMenu(null)
                      if (contextNode.status !== s.value) onPatchNode(contextNode.id, { set: { status: s.value } }, '修改状态')
                    }}
                    title={s.label}
                  >
                    <span className={`status-dot light-${s.light}`} />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
              <div className="ctx-sep" />
              <button
                className="ctx-item danger-text"
                onClick={() => {
                  setContextMenu(null)
                  onDeleteCanvasItems({ researchIds: [contextNode.id], paperIds: [], sectionIds: [] })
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
                  void reactFlow.fitView({ padding: 0.22, duration: 240 })
                }}
              >
                <Maximize2 size={12} /> <span>适配全图</span>
              </button>
            </>
          )}
        </div>
      )}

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
            {filteredPapers.length === 0 && <div className="empty-state compact">没有匹配的论文（也可以把 PDF 直接拖到画布上）</div>}
          </div>
        </div>
      )}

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
                <button key={m.id} className="canvas-search-item" onClick={() => focusCanvasNodeById(m.id)}>
                  <span className={`signal-dot light-${nodeStatusOption(m.status).light} active`} />
                  <span className="truncate">{m.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="canvas-zoom-pill">
        <button className="zoom-step-btn" onClick={() => void reactFlow.zoomOut({ duration: 150 })} title="缩小">
          <Minus size={12} />
        </button>
        <button className="zoom-value-btn" onClick={() => void reactFlow.fitView({ padding: 0.22, duration: 220 })} title="点击适配全图">
          {Math.round(viewport.zoom * 100)}%
        </button>
        <button className="zoom-step-btn" onClick={() => void reactFlow.zoomIn({ duration: 150 })} title="放大">
          <Plus size={12} />
        </button>
      </div>

      <div className="canvas-dock">
        <button className="dock-icon-btn" onClick={() => onCreateNodeAt(getViewportCenter())} title="新建节点（或双击空白处）">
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
        <button className="dock-icon-btn" onClick={() => setShowPaperPicker((v) => !v)} title="添加论文卡片（也可把 PDF 拖到画布）">
          <BookOpen size={14} />
        </button>
        <button
          className="dock-icon-btn"
          onClick={handleAddOrWrapSection}
          title={selectedCount > 1 ? `打包选中的 ${selectedCount} 张卡片 (⌘G)` : '新建分组框 (⌘G)'}
        >
          <Group size={14} />
        </button>
        <button className="dock-icon-btn" onClick={() => handleAutoLayout(direction === 'LR' ? 'TB' : 'LR')} title="自动排版并切换方向">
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
            <button className="dock-btn primary" onClick={() => onCopyBranchContext(selectedResearchNode.id)} title="复制上游路径给 AI (⇧⌘C)">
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
