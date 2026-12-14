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
  type NodeChange,
  type NodeProps
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  BookOpen,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  FileText,
  GitBranch,
  GitFork,
  Group,
  Image as ImageIcon,
  Play,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  Pencil,
  Plus,
  Redo2,
  Scan,
  Search,
  Snowflake,
  Trash2,
  Undo2,
  X
} from 'lucide-react'
import { NODE_STATUSES, nextQuickNodeStatus, nodeStatusOption, normalizeNodeStatus } from '../../../shared/status'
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
import { isDiscussion, isWork, proposalGroups, proposalsFor, proposalActionLabel } from '../../../shared/research'
import { firstParagraph, cardPreview } from '../lib/cardText'
import { hasFiles } from '../lib/files'
import {
  computeAncestorPath,
  computeMindmapLayout,
  computeMindmapMeta,
  computeResearchLayout,
  MINDMAP_BRANCH_W,
  MINDMAP_LEAF_W,
  MINDMAP_ROOT_W,
  PAPER_NODE_H,
  PAPER_NODE_W,
  RESEARCH_NODE_H,
  RESEARCH_NODE_W
} from '../lib/layout'
import { edgeTypes } from './CanvasEdge'
import { MediaLightbox } from './MediaLightbox'
import { MetricChips } from './MetricChips'

interface ResearchCardData extends Record<string, unknown> {
  research: boolean
  depth?: number
  branchIndex?: number
  node: ResearchNode
  isInLineage: boolean
  hasFocus: boolean
  isInlineEditing: boolean
  hasChildren: boolean
  isCollapsed: boolean
  hiddenDescendantCount: number
  direction: 'LR' | 'TB'
  onFork: (node: ResearchNode, action?: 'idea' | 'work') => void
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
  onResizeEnd: (id: string, x: number, y: number, w: number, h: number) => void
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

  const initialNode = useRef(node)
  useEffect(() => {
    if (!isInlineEditing) {
      setTitleDraft(node.title)
      initialNode.current = node
    }
  }, [node, isInlineEditing])

  useEffect(() => {
    if (!isInlineEditing) return
    committedRef.current = false
    let cancelled = false
    let frames = 0
    let rafId = 0
    const tryFocus = (): void => {
      if (cancelled) return
      const el = inputRef.current
      if (!el) return
      if (document.activeElement === el) return
      // React Flow mounts new nodes with `visibility: hidden` until ResizeObserver measures them;
      // Chromium silently ignores `.focus()` on hidden elements, which previously left the input stuck.
      if (getComputedStyle(el).visibility !== 'hidden') {
        el.focus()
        el.select()
        if (document.activeElement === el) return
      }
      if (++frames < 60) rafId = requestAnimationFrame(tryFocus)
    }
    rafId = requestAnimationFrame(tryFocus)
    return () => {
      cancelled = true
      cancelAnimationFrame(rafId)
    }
  }, [isInlineEditing])

  const commitOnce = (value: string): void => {
    if (committedRef.current) return
    committedRef.current = true
    onCommitInlineTitle(initialNode.current, value)
  }

  const targetPos = direction === 'LR' ? Position.Left : Position.Top
  const sourcePos = direction === 'LR' ? Position.Right : Position.Bottom
  // Handles moved (left/right ↔ top/bottom): React Flow must re-measure them or edges keep the old sides
  const updateNodeInternals = useUpdateNodeInternals()
  useEffect(() => updateNodeInternals(id), [direction, id, updateNodeInternals, node.type])
  const thumbs = showMedia ? media : []
  const preview = useMemo(() => cardPreview(node), [node])
  const statusOpt = nodeStatusOption(node.status)
  const normStatus = normalizeNodeStatus(node.status)
  const deadEnd = normStatus === 'abandoned'
  const discussion = data.research && isDiscussion(node)
  const work = data.research && isWork(node)
  const isMain = !work && !discussion && node.parents.length === 0
  const isIdeaCard = data.research && !work && !discussion

  if (!data.research) {
    const depth = data.depth ?? 0
    const tier = depth === 0 ? 0 : depth === 1 ? 1 : 2
    const bIdx = typeof data.branchIndex === 'number' && data.branchIndex >= 0 ? data.branchIndex % 5 : 0
    const hasNote = Boolean(node.body.trim() || media.length > 0)
    const hasPapers = node.papers.length > 0
    return (
      <div
        className={[
          'mindmap-node',
          `depth-${tier}`,
          tier > 0 ? `branch-${bIdx}` : '',
          selected ? 'is-selected' : '',
          hasFocus && !isInLineage ? 'is-dimmed' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        onDoubleClick={(e) => {
          e.stopPropagation()
          if (!isInlineEditing) onEdit(node.id)
        }}
      >
        <Handle id="in" type="target" position={Position.Left} isConnectableStart={false} className="rf-handle target-handle" />
        <div className="mindmap-node-row">
          {isInlineEditing ? (
            <input
              ref={inputRef}
              className="calm-inline-title-input mindmap-inline-input nodrag nowheel"
              value={titleDraft}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => commitOnce(titleDraft)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                // Tab finishes the title like Enter; letting it through would focus a hidden card button.
                if (e.key === 'Enter' || e.key === 'Tab') {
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
            <div className="mindmap-node-title" title={node.title}>
              {node.title}
            </div>
          )}
          {!isInlineEditing && (hasNote || hasPapers) && (
            <div className="mindmap-node-icons nodrag">
              {hasNote && (
                <button
                  className="mindmap-icon-pill"
                  onClick={(e) => {
                    e.stopPropagation()
                    onEdit(node.id)
                  }}
                  title="查看 / 编辑笔记与公式 (Space)"
                >
                  <FileText size={11} />
                </button>
              )}
              {hasPapers && (
                <button
                  className="mindmap-icon-pill"
                  onClick={(e) => {
                    e.stopPropagation()
                    onEdit(node.id)
                  }}
                  title={`已关联 ${node.papers.length} 篇论文`}
                >
                  <BookOpen size={11} />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="mindmap-node-hover nodrag">
          {hasChildren && (
            <button
              className="rf-action-btn"
              onClick={(e) => {
                e.stopPropagation()
                onToggleCollapse(node.id)
              }}
              title={isCollapsed ? '展开子节点' : '折叠子节点'}
            >
              {isCollapsed ? <Plus size={11} /> : <Minus size={11} />}
            </button>
          )}
          <button
            className="rf-action-btn"
            onClick={(e) => {
              e.stopPropagation()
              onFork(node)
            }}
            title="新建子节点 (Tab)"
          >
            <Plus size={11} />
          </button>
          <button
            className="rf-action-btn"
            onClick={(e) => {
              e.stopPropagation()
              onEdit(node.id)
            }}
            title="打开笔记 (Space)"
          >
            <Pencil size={11} />
          </button>
        </div>

        {isCollapsed && hiddenDescendantCount > 0 && (
          <button
            className="collapse-count-badge dir-LR mindmap-collapse-badge nodrag"
            onClick={(e) => {
              e.stopPropagation()
              onToggleCollapse(node.id)
            }}
            title={`展开已折叠的 ${hiddenDescendantCount} 个子节点`}
          >
            +{hiddenDescendantCount}
          </button>
        )}

        <Handle
          id="idea"
          type="source"
          position={Position.Right}
          className="rf-handle subtle-handle source-handle mindmap-source-handle"
          title="拖出新分支或连线到已有节点"
        />
      </div>
    )
  }

  return (
    <div
      className={[
        'calm-card',
        isMain ? 'is-main' : '',
        isIdeaCard ? 'is-idea' : '',
        work ? 'is-work' : '',
        discussion ? 'is-discussion' : '',
        discussion ? '' : `status-${normStatus}`,
        node.frozen ? 'is-frozen' : '',
        node.proposal ? 'has-proposal' : '',
        selected ? 'is-selected' : '',
        hasFocus && !isInLineage ? 'is-dimmed' : '',
        !discussion && normStatus === 'abandoned' ? 'is-abandoned' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (!isInlineEditing) onEdit(node.id)
      }}
    >
      {/* Input side: invisible, snaps when a connection is dragged near the card */}
      <Handle id="in" type="target" position={data.research ? Position.Left : targetPos} isConnectableStart={false} className="rf-handle target-handle" />
      {data.research && !discussion && <Handle id="above" type="target" position={Position.Top} isConnectableStart={false} className="rf-handle target-handle" />}

      <div className="calm-card-head">
        {discussion ? (
          <MessageSquare size={13} className="discussion-icon" />
        ) : (
          <button
            className={`signal-dot light-${statusOpt.light} active card-light-btn nodrag`}
            onClick={(e) => {
              e.stopPropagation()
              onCycleLight(node)
            }}
            title={`${statusOpt.label} · 点击切换 进行中 / 已采纳 / 已放弃`}
          />
        )}
        {isInlineEditing ? (
          <input
            ref={inputRef}
            className="calm-inline-title-input nodrag nowheel"
            value={titleDraft}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => commitOnce(titleDraft)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              // Tab finishes the title like Enter; letting it through would focus a hidden card button.
              if (e.key === 'Enter' || e.key === 'Tab') {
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
          <div className="calm-card-title" title={node.title}>{node.title}</div>
        )}
        {!isInlineEditing && node.frozen && (
          <span className="card-frozen-badge" title="已冻结：保留历史结论，当前不主动推进">
            <Snowflake size={11} />
          </span>
        )}
      </div>

      {!isInlineEditing && node.proposal && (
        <button
          type="button"
          className={`card-proposal-pill nodrag action-${node.proposal.action}`}
          onClick={(e) => {
            e.stopPropagation()
            onEdit(node.id)
          }}
          title={proposalsFor(node).map((p) => p.author + ' · ' + proposalActionLabel(p.action).badge + ' · ' + p.summary).join('\n')}
        >
          {proposalGroups(node).length > 1 ? (
            <span>{proposalGroups(node).length} 项独立决定待复核</span>
          ) : proposalsFor(node).length > 1 ? (
            <span>{proposalsFor(node).length} 条意见待复核</span>
          ) : (
            <>
              <span>{proposalActionLabel(node.proposal.action).badge}</span>
              <span className="truncate">{node.proposal.title || node.proposal.summary}</span>
            </>
          )}
        </button>
      )}

      {!isInlineEditing && (preview || node.metrics.length > 0 || (deadEnd && node.failureReason)) && (
        <div className="calm-card-text">
          {preview && <div className="calm-card-body"><p className="card-text-p">{preview}</p></div>}
          {node.metrics.length > 0 && <MetricChips metrics={node.metrics} max={4} className="calm-card-metrics" />}
          {deadEnd && node.failureReason && ![node.title, preview].includes(node.failureReason.trim()) && (
            <div className="calm-card-failure" title={node.failureReason}>
              {node.failureReason}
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
                title={node.gitCommit}
              >
                <GitBranch size={11} />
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
              <ImageIcon size={10} />
            </button>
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
              {isCollapsed ? <Plus size={12} /> : <Minus size={12} />}
            </button>
          )}
          {!discussion && (
            <button
              className="rf-action-btn"
              onClick={(e) => {
                e.stopPropagation()
                onFork(node, data.research ? 'work' : undefined)
              }}
              title={!data.research ? '新增子节点 (Tab)' : work ? '下方推进下一轮工作 (Enter)' : '向下开展工作 (Enter)'}
            >
              <GitFork size={12} />
            </button>
          )}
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

      {(!data.research || (!work && !discussion)) && (
        <Handle
          id="idea"
          type="source"
          position={data.research ? Position.Right : sourcePos}
          className="rf-handle subtle-handle source-handle"
          title={data.research ? '拖到右侧留新版本 (Tab)，或连线到已有节点' : '拖出新分支'}
        />
      )}
      {discussion && (
        <Handle
          id="discuss"
          type="source"
          position={Position.Right}
          className="rf-handle subtle-handle paper-handle"
          title="拖到任意 Idea 或 Work 建立虚线讨论关联"
        />
      )}
      {work && (
        <Handle
          id="trigger"
          type="source"
          position={Position.Right}
          className="rf-handle subtle-handle source-handle"
          title="拖到另一版 Idea 连触发虚线，或拖到空白催生新 Idea (⇧Tab)"
        />
      )}
      {data.research && !discussion && (
        <Handle
          id="work"
          type="source"
          position={Position.Bottom}
          className="rf-handle subtle-handle source-handle"
          title={work ? '向下推进下一轮工作 (Enter)，或连线到已有工作' : '向下开展工作 (Enter)，或连线到已有工作'}
        />
      )}
    </div>
  )
}

const PaperNodeCard: React.FC<NodeProps<Node<PaperCardData>>> = ({ id, data, selected }) => {
  const { paper, isInLineage, hasFocus, direction, onOpenPaper, onUnpin } = data
  const method = [paper.idea.keyMechanism, paper.idea.limitations, paper.notesBody, paper.abstract || '']
    .map((text) => firstParagraph(text, paper.titleZh || paper.title)).find(Boolean)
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
      {method && <div className="calm-paper-sub">{method}</div>}
      <Handle type="target" isConnectableStart={false} position={direction === 'LR' ? Position.Left : Position.Top} className="rf-handle target-handle" />
      <Handle type="source" position={sourcePos} className="rf-handle subtle-handle paper-handle" />
    </div>
  )
}

const SectionNodeCard: React.FC<NodeProps<Node<SectionCardData>>> = ({ data, selected }) => {
  const { section, onRename, onCycleColor, onDelete, onResizeEnd } = data
  const [editing, setEditing] = useState(false)
  const [titleDraft, setTitleDraft] = useState(section.title)
  useEffect(() => { if (!editing) setTitleDraft(section.title) }, [section.title, editing])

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
        onResizeEnd={(_e, params) => onResizeEnd(section.id, Math.round(params.x), Math.round(params.y), Math.round(params.width), Math.round(params.height))}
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
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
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
  onSetNodesFrozen: (nodeIds: string[], frozen: boolean) => void
  onUpdateCanvas: (patch: CanvasPatch, label: string, undoable?: boolean) => void
  onSetViewport: (viewport: CanvasViewport) => void
  onCreateNodeAt: (pos: CanvasNodePosition, parentId?: string, action?: 'idea' | 'work' | 'trigger') => void
  onForkNode: (parentNode: ResearchNode, action?: 'idea' | 'work') => void
  onTriggerIdea: (workNode: ResearchNode) => void
  onCreateDiscussion: (anchor?: ResearchNode | null, pos?: CanvasNodePosition) => void
  onPasteChildNode: (parentNode: ResearchNode) => void
  onAddSiblingNode: (node: ResearchNode) => void
  onOpenPaper: (paperId: string) => void
  onDeleteCanvasItems: (payload: { researchIds: string[]; paperIds: string[]; sectionIds: string[] }) => void
  onLinkNodes: (parentId: string, childId: string) => void
  onUnlinkNodes: (parentId: string, childId: string) => void
  onUnlinkTrigger: (workId: string, ideaId: string) => void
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
  onSetNodesFrozen,
  onUpdateCanvas,
  onSetViewport,
  onCreateNodeAt,
  onForkNode,
  onTriggerIdea,
  onCreateDiscussion,
  onPasteChildNode,
  onAddSiblingNode,
  onOpenPaper,
  onDeleteCanvasItems,
  onLinkNodes,
  onUnlinkNodes,
  onUnlinkTrigger,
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
  // Real rendered card dimensions (kept up to date by React Flow) — the estimate is only a fallback
  const measuredHeightsRef = useRef(new Map<string, number>())
  const measuredWidthsRef = useRef(new Map<string, number>())
  const heightOf = useCallback(
    (n: ResearchNode) =>
      measuredHeightsRef.current.get(n.id) ??
      RESEARCH_NODE_H + (showCardMedia ? cardMediaHeight(mediaByNode.get(n.id)?.length ?? 0) : 0),
    [showCardMedia, mediaByNode]
  )
  const mindmapWidthOf = useCallback(
    (n: ResearchNode, depth: number) =>
      measuredWidthsRef.current.get(n.id) ?? (depth === 0 ? MINDMAP_ROOT_W : depth === 1 ? MINDMAP_BRANCH_W : MINDMAP_LEAF_W),
    []
  )
  const mindmapHeightOf = useCallback(
    (n: ResearchNode, depth: number) =>
      measuredHeightsRef.current.get(n.id) ?? (depth === 0 ? 52 : depth === 1 ? 44 : 38),
    []
  )
  const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingViewport = useRef<(() => void) | null>(null)
  const connectingSourceRef = useRef<string | null>(null)
  const actionRef = useRef<'idea' | 'work' | 'trigger' | 'discuss'>('idea')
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
    (id: string, x: number, y: number, width: number, height: number) => updateSection(id, { x, y, width, height }, '调整分组大小'),
    [updateSection]
  )

  const handleCommitInlineTitle = useCallback(
    (node: ResearchNode, nextTitle: string) => {
      const trimmed = nextTitle.trim()
      onClearInlineEdit()
      if (trimmed && trimmed !== node.title) onPatchNode(node.id, { expect: node.rev, set: { title: trimmed } }, '重命名节点')
    },
    [onClearInlineEdit, onPatchNode]
  )

  const handleCycleLight = useCallback(
    (node: ResearchNode) => {
      onSelectNode(node.id)
      onPatchNode(node.id, { set: { status: nextQuickNodeStatus(node.status) } }, '修改状态')
    },
    [onSelectNode, onPatchNode]
  )

  const mindmapMeta = useMemo(
    () => (project.kind === 'mindmap' ? computeMindmapMeta(project.nodes) : null),
    [project.kind, project.nodes]
  )

  // Full layout only when some card has no saved position — not on every click
  const fallbackLayout = useMemo(() => {
    const positions = project.canvas.positions
    const missing =
      project.nodes.some((n) => !positions[n.id]) || project.canvas.pinnedPapers.some((pid) => !positions[`paper:${pid}`])
    if (!missing) return {}
    return project.kind === 'research'
      ? computeResearchLayout(project.nodes, project.canvas.pinnedPapers, heightOf, collapsedSet)
      : computeMindmapLayout(project.nodes, project.canvas.pinnedPapers, mindmapWidthOf, mindmapHeightOf, collapsedSet)
  }, [project.kind, project.nodes, project.canvas.positions, project.canvas.pinnedPapers, heightOf, mindmapWidthOf, mindmapHeightOf, collapsedSet])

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
          research: project.kind === 'research',
          depth: mindmapMeta?.depths.get(rn.id),
          branchIndex: mindmapMeta?.branchIndex.get(rn.id),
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
    mindmapMeta,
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
    mediaByNode,
    showCardMedia,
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
    const mh = measuredHeightsRef.current
    const mw = measuredWidthsRef.current
    for (const n of rfNodes) {
      if (n.type === 'research') {
        if (n.measured?.height) mh.set(n.id, n.measured.height)
        if (n.measured?.width) mw.set(n.id, n.measured.width)
      }
    }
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

  const [selectedEdges, setSelectedEdges] = useState<Set<string>>(() => new Set())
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
        const parent = project.nodes.find((n) => n.id === pid)
        if (!parent) continue
        const discussEdge = project.kind === 'research' && (isDiscussion(rn) || isDiscussion(parent))
        if (discussEdge) {
          const isLineageDiscuss = ancestorIds.has(rn.id) || ancestorIds.has(parent.id)
          edges.push({
            id: edgeId,
            source: pid,
            target: rn.id,
            type: 'adaptive',
            style: {
              stroke: isLineageDiscuss ? 'hsl(var(--primary) / 0.72)' : 'hsl(var(--faint-foreground) / 0.55)',
              strokeWidth: 1.35,
              strokeDasharray: '4 4',
              opacity: selectedNodeId && !isLineageDiscuss ? 0.35 : 0.95
            }
          })
          continue
        }
        if (project.kind === 'mindmap') {
          const parentDepth = mindmapMeta?.depths.get(parent.id) ?? 0
          const bIdx = mindmapMeta?.branchIndex.get(rn.id) ?? 0
          const branchStrokes = [
            'hsl(var(--primary) / 0.78)',
            'hsl(var(--brass) / 0.82)',
            'hsl(var(--wax) / 0.78)',
            'hsl(var(--success) / 0.76)',
            'hsl(var(--border-strong) / 0.85)'
          ]
          const baseStroke = branchStrokes[Math.abs(bIdx) % branchStrokes.length]
          edges.push({
            id: edgeId,
            source: pid,
            sourceHandle: 'idea',
            targetHandle: 'in',
            target: rn.id,
            type: 'adaptive',
            data: { preferAxis: 'horizontal', curvature: 0.44 },
            style: {
              stroke: isLineage ? 'hsl(var(--primary))' : baseStroke,
              strokeWidth: isLineage ? 2.4 : parentDepth === 0 ? 2.1 : 1.5,
              opacity: selectedNodeId && !isLineage ? 0.34 : 0.92
            }
          })
          continue
        }
        const down = project.kind === 'research' && (isWork(rn) || isWork(parent))
        const stopped = [rn, parent].some((n) => n.status === 'abandoned' || n.status === 'paused' || n.frozen)
        edges.push({
          id: edgeId,
          source: pid,
          sourceHandle: down ? 'work' : 'idea',
          targetHandle: down ? 'above' : 'in',
          target: rn.id,
          type: 'adaptive',
          data: { preferAxis: down ? 'vertical' : 'horizontal' },
          style: {
            stroke: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--border-strong))',
            strokeWidth: isLineage ? 2 : 1.45,
            opacity: (selectedNodeId && !isLineage ? 0.42 : 0.9) * (stopped ? 0.45 : 1)
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--faint-foreground))',
            width: 13,
            height: 13
          }
        })
      }
      for (const wid of rn.triggeredBy ?? []) {
        if (!nodeIds.has(wid) || hiddenNodeIds.has(wid)) continue
        const edgeId = `trigger:${wid}->${rn.id}`
        const isLineage = ancestorEdgeIds.has(edgeId)
        edges.push({
          id: edgeId,
          source: wid,
          target: rn.id,
          type: 'adaptive',
          data: { preferAxis: 'horizontal' },
          style: {
            stroke: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--primary) / 0.65)',
            strokeWidth: isLineage ? 2 : 1.55,
            strokeDasharray: '6 4',
            opacity: selectedNodeId && !isLineage ? 0.36 : 0.92
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: isLineage ? 'hsl(var(--primary))' : 'hsl(var(--primary) / 0.72)',
            width: 13,
            height: 13
          }
        })
      }
      // A derived version inherits its parent's papers; one line to the version that first cited it is enough.
      const inherited = new Set(rn.parents.flatMap((pid) => {
        const up = project.nodes.find((n) => n.id === pid)
        return up && !isWork(up) && !isDiscussion(up) && !isWork(rn) ? up.papers : []
      }))
      for (const paperId of rn.papers) {
        if (!pinnedSet.has(paperId) || (project.kind === 'research' && inherited.has(paperId))) continue
        const isLineagePaper = ancestorIds.has(rn.id)
        edges.push({
          id: `cite:${paperId}->${rn.id}`,
          source: `paper:${paperId}`,
          target: rn.id,
          type: 'adaptive',
          data: { lateral: true },
          style: {
            stroke: isLineagePaper ? 'hsl(var(--primary) / 0.72)' : 'hsl(var(--faint-foreground) / 0.5)',
            strokeWidth: 1.3,
            strokeDasharray: '4 4',
            opacity: selectedNodeId && !isLineagePaper ? 0.35 : 0.95
          }
        })
      }
    }
    return edges.map((edge) => selectedEdges.has(edge.id) ? { ...edge, selected: true } : edge)
  }, [project.kind, project.nodes, project.canvas.pinnedPapers, mindmapMeta, hiddenNodeIds, ancestorEdgeIds, ancestorIds, selectedNodeId, selectedEdges])

  useEffect(() => {
    if (selectedEdges.size && selectedEdges.size !== rfEdges.filter((edge) => edge.selected).length) {
      setSelectedEdges(new Set(rfEdges.filter((edge) => edge.selected).map((edge) => edge.id)))
    }
  }, [rfEdges, selectedEdges])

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
    (_event: unknown, draggedNode: Node, allDragged?: Node[]) => {
      draggingRef.current = true
      if (inlineEditNodeId) onClearInlineEdit()
      if (draggedNode.type === 'research' && (!allDragged || allDragged.length <= 1)) {
        onSelectNode(draggedNode.id)
      }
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
    [sections, rfNodes, onSelectNode, inlineEditNodeId, onClearInlineEdit]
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

  // Arrow keys move the selected cards (React Flow keyboard a11y) without any drag event. Save those
  // moves too, once the keys settle, as one undo step; otherwise the cards jump back on the next reload.
  const nudgeRef = useRef<{ timer?: ReturnType<typeof setTimeout>; ids: Set<string>; flush?: () => void }>({ ids: new Set() })
  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      onNodesChange(changes)
      if (draggingRef.current) return
      const moved = changes.filter((c) => c.type === 'position' && !c.dragging && c.position)
      if (!moved.length) return
      const nudge = nudgeRef.current
      for (const c of moved) if ('id' in c) nudge.ids.add(c.id)
      if (nudge.timer) clearTimeout(nudge.timer)
      nudge.flush = () => {
        const positions: Record<string, CanvasNodePosition> = {}
        const upsertSections: CanvasSection[] = []
        for (const n of reactFlow.getNodes()) {
          if (!nudge.ids.has(n.id)) continue
          const at = { x: Math.round(n.position.x), y: Math.round(n.position.y) }
          if (n.type === 'research' || n.type === 'paper') positions[n.id] = at
          else if (n.type === 'section') {
            const sec = sections.find((x) => x.id === n.id)
            if (sec) upsertSections.push({ ...sec, ...at })
          }
        }
        nudge.ids.clear()
        nudge.timer = undefined
        nudge.flush = undefined
        if (Object.keys(positions).length || upsertSections.length) onUpdateCanvas({ positions, upsertSections }, '微调位置')
      }
      nudge.timer = setTimeout(() => nudge.flush?.(), 450)
    },
    [onNodesChange, reactFlow, sections, onUpdateCanvas]
  )
  useEffect(() => () => {
    const nudge = nudgeRef.current
    if (nudge.timer) clearTimeout(nudge.timer)
    nudge.flush?.()
  }, [])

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
    (conn: Pick<Connection, 'source' | 'target'>) => {
      connectingSourceRef.current = null
      if (!conn.source || !conn.target || conn.source === conn.target) return
      if (sections.some((s) => s.id === conn.source || s.id === conn.target)) return
      if (conn.source.startsWith('paper:')) {
        if (!conn.target.startsWith('paper:')) onLinkPaperToNode(conn.source.slice('paper:'.length), conn.target)
      } else if (conn.target.startsWith('paper:')) {
        onLinkPaperToNode(conn.target.slice('paper:'.length), conn.source)
      } else {
        onLinkNodes(conn.source, conn.target)
      }
    },
    [onLinkNodes, onLinkPaperToNode, sections]
  )

  const handleConnectStart = useCallback(
    (_e: unknown, params: { handleType?: string | null; nodeId?: string | null; handleId?: string | null }) => {
      connectingSourceRef.current = params.handleType === 'source' ? (params.nodeId ?? null) : null
      actionRef.current =
        params.handleId === 'work'
          ? 'work'
          : params.handleId === 'trigger'
            ? 'trigger'
            : params.handleId === 'discuss'
              ? 'discuss'
              : 'idea'
    },
    []
  )

  const handleSelectionChange = useCallback(({ nodes }: { nodes: Node[] }) => {
    setSelectedCount(nodes.filter((n) => n.type === 'research' || n.type === 'paper').length)
  }, [])

  const handleSelectionEnd = useCallback(() => {
    const researchSel = reactFlow.getNodes().filter((n) => n.selected && n.type === 'research')
    if (researchSel.length === 1) onSelectNode(researchSel[0].id)
  }, [reactFlow, onSelectNode])

  const handleNodeClick = useCallback(
    (e: React.MouseEvent, n: Node) => {
      setContextMenu(null)
      if (inlineEditNodeId && n.id !== inlineEditNodeId) onClearInlineEdit()
      if (e.shiftKey || e.metaKey || e.ctrlKey) return
      if (n.type === 'research') onSelectNode(n.id)
      else onSelectNode(null)
    },
    [onSelectNode, inlineEditNodeId, onClearInlineEdit]
  )

  const handleNodeContextMenu = useCallback(
    (e: React.MouseEvent, n: Node) => {
      if (n.type !== 'research') return
      e.preventDefault()
      if (inlineEditNodeId && n.id !== inlineEditNodeId) onClearInlineEdit()
      onSelectNode(n.id)
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        flowPos: reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
        nodeId: n.id
      })
    },
    [onSelectNode, reactFlow, inlineEditNodeId, onClearInlineEdit]
  )

  const handlePaneClick = useCallback(() => {
    if (inlineEditNodeId) onClearInlineEdit()
    onSelectNode(null)
    setShowPaperPicker(false)
    setShowCanvasSearch(false)
    setContextMenu(null)
  }, [onSelectNode, inlineEditNodeId, onClearInlineEdit])

  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent) => {
      const sourceId = connectingSourceRef.current
      connectingSourceRef.current = null
      if (!sourceId) return
      const point = 'changedTouches' in event ? event.changedTouches[0] : event
      if (!point) return
      const { clientX, clientY } = point
      const hit = document.elementFromPoint(clientX, clientY)
      if (!hit || !wrapperRef.current?.contains(hit)) return
      // The centre of a wide card lies outside React Flow's handle snap radius.
      const target = hit.closest<HTMLElement>('.react-flow__node')?.dataset.id
      if (target) {
        handleConnect({ source: sourceId, target })
        return
      }
      if (sourceId.startsWith('paper:') || actionRef.current === 'discuss' || !hit.classList.contains('react-flow__pane')) return
      const flowPos = reactFlow.screenToFlowPosition({ x: clientX, y: clientY })
      onCreateNodeAt({ x: Math.round(flowPos.x - 20), y: Math.round(flowPos.y - 44) }, sourceId, actionRef.current)
    },
    [reactFlow, onCreateNodeAt, handleConnect]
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
        else if (e.id.startsWith('trigger:')) onUnlinkTrigger(e.source, e.target)
        else if (e.id.startsWith('cite:') && e.source.startsWith('paper:')) onUnlinkPaperFromNode(e.source.slice('paper:'.length), e.target)
      }
    },
    [onUnlinkNodes, onUnlinkTrigger, onUnlinkPaperFromNode]
  )

  const handleAutoLayout = (): void => {
    if (project.kind === 'research') {
      const positions = computeResearchLayout(project.nodes, project.canvas.pinnedPapers, heightOf, collapsedSet)
      onUpdateCanvas({ direction: 'LR', positions }, '自动整理布局')
      setTimeout(() => void reactFlow.fitView({ padding: 0.22, maxZoom: 1.05, duration: 240 }), 60)
      return
    }
    const positions = computeMindmapLayout(project.nodes, project.canvas.pinnedPapers, mindmapWidthOf, mindmapHeightOf, collapsedSet)
    onUpdateCanvas({ direction: 'LR', positions }, '自动整理导图布局')
    setTimeout(() => void reactFlow.fitView({ padding: 0.22, maxZoom: 1.1, duration: 240 }), 60)
  }

  // Follow an explicit creation just enough to edit its title. Never reframe
  // the user's canvas on refresh, CLI writes, or ordinary selections.
  useEffect(() => {
    if (!inlineEditNodeId) return
    if (hiddenNodeIds.has(inlineEditNodeId)) {
      const { ancestorIds } = computeAncestorPath(project.nodes, inlineEditNodeId, false)
      const expand = project.canvas.collapsedNodes.filter((id) => ancestorIds.has(id))
      if (expand.length) onUpdateCanvas({ expand }, '展开父节点', false)
      return
    }
    const pos = project.canvas.positions[inlineEditNodeId]
    if (!pos) return
    const frame = requestAnimationFrame(() => {
      const bounds = wrapperRef.current?.getBoundingClientRect()
      if (!bounds) return
      const point = reactFlow.flowToScreenPosition(pos)
      const vp = reactFlow.getViewport()
      const dx = Math.max(bounds.left + 22 - point.x, 0) + Math.min(bounds.right - 22 - point.x - RESEARCH_NODE_W * vp.zoom, 0)
      const dy = Math.max(bounds.top + 22 - point.y, 0) + Math.min(bounds.bottom - 85 - point.y - 94 * vp.zoom, 0)
      if (dx || dy) void reactFlow.setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy }, { duration: 160 })
    })
    return () => cancelAnimationFrame(frame)
  }, [inlineEditNodeId, hiddenNodeIds.has(inlineEditNodeId || '')])

  const selectedResearchNode = project.nodes.find((n) => n.id === selectedNodeId) || null
  const selectedResearchIds = useMemo(() => {
    const ids = rfNodes.filter((n) => n.selected && n.type === 'research').map((n) => n.id)
    if (ids.length > 0) return ids
    return selectedResearchNode ? [selectedResearchNode.id] : []
  }, [rfNodes, selectedResearchNode])
  const selectedAllFrozen = useMemo(() => {
    if (selectedResearchIds.length === 0) return false
    const byId = new Map(project.nodes.map((n) => [n.id, n]))
    return selectedResearchIds.every((id) => Boolean(byId.get(id)?.frozen))
  }, [selectedResearchIds, project.nodes])

  const focusCanvasNodeById = useCallback(
    (targetId: string) => {
      if (hiddenNodeIds.has(targetId)) {
        const { ancestorIds: anc } = computeAncestorPath(project.nodes, targetId, false)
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
    return project.nodes.filter((n) => `${n.title} ${n.extra?.summary ?? ''} ${n.extra?.result ?? ''} ${n.body} ${n.failureReason ?? ''}`.toLowerCase().includes(q)).slice(0, 10)
  }, [project.nodes, canvasSearchQuery])

  const [returnTo, setReturnTo] = useState<CanvasViewport | null>(null)
  const toggleFocus = useCallback(() => {
    if (returnTo) {
      void reactFlow.setViewport(returnTo, { duration: 240 })
      setReturnTo(null)
    } else if (selectedResearchNode) {
      setReturnTo(reactFlow.getViewport())
      void reactFlow.fitView({ nodes: [{ id: selectedResearchNode.id }], padding: 0.42, maxZoom: 1.18, duration: 240 })
    }
  }, [reactFlow, returnTo, selectedResearchNode])

  // Only the viewport field is written — a stale copy of the canvas can never be saved back
  const handleMoveEnd = useCallback(
    (_event: unknown, vp: { x: number; y: number; zoom: number }) => {
      if (returnTo) return
      if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current)
      const flush = () => {
        pendingViewport.current = null
        viewportSaveTimerRef.current = null
        onSetViewport({ x: vp.x, y: vp.y, zoom: vp.zoom })
      }
      pendingViewport.current = flush
      viewportSaveTimerRef.current = setTimeout(flush, 400)
    },
    [onSetViewport, returnTo]
  )

  useEffect(
    () => () => {
      if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current)
      pendingViewport.current?.()
    },
    []
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (disableShortcuts || preview || e.isComposing) return
      if (inlineEditNodeId) {
        const t = e.target as HTMLElement | null
        const inInline = Boolean(t?.classList?.contains('calm-inline-title-input'))
        if (!inInline && (e.key === 'Escape' || e.key === 'Enter')) {
          e.preventDefault()
          onClearInlineEdit()
        }
        return
      }
      const target = e.target as HTMLElement | null
      const inInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      )
      const inSidebar = Boolean(target?.closest('.git-sidebar'))
      const code = e.code

      if (e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey && (code === 'KeyF' || code === 'KeyK') && (!inInput || target?.closest('.canvas-wrapper'))) {
        e.preventDefault()
        setShowCanvasSearch((v) => !v)
        return
      }
      if (e.key === 'Escape') {
        if (showCanvasSearch) {
          e.preventDefault()
          setShowCanvasSearch(false)
          return
        }
        if (showPaperPicker) {
          e.preventDefault()
          setShowPaperPicker(false)
          return
        }
        if (contextMenu) {
          e.preventDefault()
          setContextMenu(null)
          return
        }
        if (returnTo && !inInput && !inSidebar) {
          e.preventDefault()
          toggleFocus()
          return
        }
        if (selectedResearchNode && !inInput && !inSidebar) {
          e.preventDefault()
          onSelectNode(null)
          return
        }
        return
      }

      if (inInput || inSidebar) return

      if (e.metaKey && !e.altKey && !e.ctrlKey) {
        if (code === 'KeyG' && !e.shiftKey) {
          e.preventDefault()
          handleAddOrWrapSection()
        } else if (code === 'Equal' || code === 'NumpadAdd') {
          e.preventDefault()
          void reactFlow.zoomIn({ duration: 150 })
        } else if (code === 'Minus' || code === 'NumpadSubtract') {
          e.preventDefault()
          void reactFlow.zoomOut({ duration: 150 })
        } else if (code === 'Digit0' || code === 'Numpad0') {
          e.preventDefault()
          setReturnTo(null)
          void reactFlow.fitView({ padding: 0.22, duration: 220 })
        }
        return
      }

      if (e.ctrlKey || e.altKey) return

      if (code === 'KeyF' && !e.shiftKey && (selectedResearchNode || returnTo)) {
        e.preventDefault()
        toggleFocus()
      } else if (code === 'KeyD' && !e.shiftKey && project.kind === 'research') {
        e.preventDefault()
        onCreateDiscussion(selectedResearchNode, getViewportCenter())
      } else if (e.key === 'Enter' && !e.shiftKey && selectedResearchNode) {
        if (project.kind === 'research' && isDiscussion(selectedResearchNode)) return
        e.preventDefault()
        if (project.kind === 'research') onForkNode(selectedResearchNode, 'work')
        else onAddSiblingNode(selectedResearchNode)
      } else if (e.key === 'Tab' && selectedResearchNode) {
        e.preventDefault()
        if (project.kind === 'research' && isDiscussion(selectedResearchNode)) return
        if (project.kind === 'research') {
          if (e.shiftKey) {
            if (isWork(selectedResearchNode)) onTriggerIdea(selectedResearchNode)
            else onAddSiblingNode(selectedResearchNode)
          } else {
            if (isWork(selectedResearchNode)) onAddSiblingNode(selectedResearchNode)
            else onForkNode(selectedResearchNode, 'idea')
          }
        } else {
          onForkNode(selectedResearchNode)
        }
      } else if (code === 'Space' && !e.shiftKey && selectedResearchNode) {
        e.preventDefault()
        onEditNode(selectedResearchNode.id)
      } else if (e.key === 'Tab') {
        // Nothing to extend: keep focus off the hidden buttons on cards, where Enter or Space would press them.
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    project.kind,
    toggleFocus,
    returnTo,
    disableShortcuts,
    inlineEditNodeId,
    preview,
    showCanvasSearch,
    showPaperPicker,
    selectedResearchNode,
    contextMenu,
    handleAddOrWrapSection,
    getViewportCenter,
    onForkNode,
    onTriggerIdea,
    onCreateDiscussion,
    onAddSiblingNode,
    onEditNode,
    onSelectNode,
    onClearInlineEdit,
    reactFlow
  ])

  const filteredPapers = useMemo(() => {
    const q = paperQuery.trim().toLowerCase()
    return papers
      .filter((p) => !q || `${p.title} ${p.titleZh || ''} ${p.venue || ''} ${p.authors.join(' ')} ${p.tags.join(' ')}`.toLowerCase().includes(q))
      .slice(0, 14)
  }, [papers, paperQuery])

  const contextNode = contextMenu?.nodeId ? project.nodes.find((n) => n.id === contextMenu.nodeId) || null : null

  return (
    <div
      className={['canvas-wrapper', viewport.zoom < 0.72 ? 'overview-scale' : '', dropActive ? 'is-drop-target' : ''].filter(Boolean).join(' ')}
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
        onEdgesChange={(changes) => {
          setSelectedEdges((prev) => {
            const next = new Set(prev)
            for (const change of changes) {
              if (change.type !== 'select') continue
              if (change.selected) next.add(change.id)
              else next.delete(change.id)
            }
            return next
          })
        }}
        onEdgeClick={(event) => {
          if (!event.shiftKey && !event.metaKey && !event.ctrlKey) onSelectNode(null)
        }}
        edgeTypes={edgeTypes}
        nodeTypes={nodeTypes}
        onNodesChange={handleNodesChange}
        onBeforeDelete={async ({ nodes, edges }) => {
          // React Flow adds incident edges even when only an unpin was requested.
          // The vault removes dependent references in the same undo record as the nodes.
          if (nodes.length) handleNodesDelete(nodes)
          else handleEdgesDelete(edges)
          return false
        }}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onSelectionChange={handleSelectionChange}
        onSelectionEnd={handleSelectionEnd}
        onNodeClick={handleNodeClick}
        onNodeContextMenu={handleNodeContextMenu}
        onPaneClick={handlePaneClick}
        onMoveEnd={handleMoveEnd}
        nodeDragThreshold={4}
        panOnScroll
        zoomOnPinch
        zoomOnDoubleClick={false}
        connectionRadius={56}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panOnDrag={[1, 2]}
        deleteKeyCode={disableShortcuts || inlineEditNodeId || showCanvasSearch || showPaperPicker || Boolean(contextMenu) || preview ? null : ['Backspace', 'Delete']}
        minZoom={0.22}
        maxZoom={2}
        defaultViewport={project.canvas.viewport}
        fitView={!project.canvas.viewport}
        fitViewOptions={{ padding: 0.22, maxZoom: 1.05 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={28} size={1} color="hsl(var(--faint-foreground) / 0.18)" />
      </ReactFlow>

      {preview && <MediaLightbox items={preview.items} index={preview.index} onClose={() => setPreview(null)} />}

      {dropActive && (
        <div className="canvas-drop-overlay">
          <Download size={18} />
          <span>Markdown 导入为一个想法，PDF 加入论文库。图片和视频可拖到已有卡片上。</span>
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
              {project.kind === 'mindmap' ? (
                <>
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
                </>
              ) : isDiscussion(contextNode) ? null : isWork(contextNode) ? (
                <>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onForkNode(contextNode, 'work')
                    }}
                  >
                    <GitFork size={12} /> <span>下方推进下一轮工作</span> <kbd>Enter</kbd>
                  </button>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onAddSiblingNode(contextNode)
                    }}
                  >
                    <Plus size={12} /> <span>右侧新建平行工作</span> <kbd>Tab</kbd>
                  </button>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onTriggerIdea(contextNode)
                    }}
                  >
                    <GitBranch size={12} /> <span>基于此工作催生新 Idea</span> <kbd>⇧Tab</kbd>
                  </button>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onCreateDiscussion(contextNode)
                    }}
                  >
                    <MessageSquare size={12} /> <span>挂载讨论卡片</span> <kbd>D</kbd>
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onForkNode(contextNode, 'work')
                    }}
                  >
                    <Plus size={12} /> <span>向下开展工作</span> <kbd>Enter</kbd>
                  </button>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onForkNode(contextNode, 'idea')
                    }}
                  >
                    <GitFork size={12} /> <span>右侧留新版本</span> <kbd>Tab</kbd>
                  </button>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onAddSiblingNode(contextNode)
                    }}
                  >
                    <Plus size={12} /> <span>另起平行想法</span> <kbd>⇧Tab</kbd>
                  </button>
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onCreateDiscussion(contextNode)
                    }}
                  >
                    <MessageSquare size={12} /> <span>挂载讨论卡片</span> <kbd>D</kbd>
                  </button>
                </>
              )}
              {!isDiscussion(contextNode) && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    setContextMenu(null)
                    onPasteChildNode(contextNode)
                  }}
                >
                  <ClipboardPaste size={12} /> <span>{project.kind === 'research' ? '粘贴剪贴板为讨论' : '粘贴剪贴板为子节点'}</span> <kbd>⇧⌘V</kbd>
                </button>
              )}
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
              {project.kind === 'research' && !isDiscussion(contextNode) && (
                <>
                  <div className="ctx-sep" />
                  <div className="ctx-status-list">
                    {NODE_STATUSES.map((s) => (
                      <button
                        key={s.value}
                        className={`ctx-status-btn ${normalizeNodeStatus(contextNode.status) === s.value ? 'active' : ''}`}
                        onClick={() => {
                          setContextMenu(null)
                          if (normalizeNodeStatus(contextNode.status) !== s.value) onPatchNode(contextNode.id, { set: { status: s.value } }, '修改状态')
                        }}
                        title={s.label}
                      >
                        <span className={`status-dot light-${s.light}`} />
                        <span>{s.label}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              {project.kind === 'research' && (() => {
                const batch = selectedResearchIds.includes(contextNode.id) && selectedResearchIds.length > 1
                const targetIds = batch ? selectedResearchIds : [contextNode.id]
                const allFrozen = batch ? selectedAllFrozen : Boolean(contextNode.frozen)
                return (
                  <button
                    className="ctx-item"
                    onClick={() => {
                      setContextMenu(null)
                      onSetNodesFrozen(targetIds, !allFrozen)
                    }}
                  >
                    <Snowflake size={12} />
                    <span>
                      {allFrozen
                        ? batch ? `解冻所选 ${targetIds.length} 个节点` : '解冻此节点'
                        : batch ? `冻结所选 ${targetIds.length} 个节点` : '冻结此节点'}
                    </span>
                  </button>
                )
              })()}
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
              {project.kind === 'research' && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    const pos = contextMenu.flowPos
                    setContextMenu(null)
                    onCreateDiscussion(null, pos)
                  }}
                >
                  <MessageSquare size={12} /> <span>在此新建讨论</span> <kbd>D</kbd>
                </button>
              )}
              {project.kind === 'research' && selectedResearchIds.length > 0 && (
                <button
                  className="ctx-item"
                  onClick={() => {
                    setContextMenu(null)
                    onSetNodesFrozen(selectedResearchIds, !selectedAllFrozen)
                  }}
                >
                  <Snowflake size={12} />
                  <span>
                    {selectedAllFrozen
                      ? `解冻所选 ${selectedResearchIds.length} 个节点`
                      : `冻结所选 ${selectedResearchIds.length} 个节点`}
                  </span>
                </button>
              )}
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
                  handleAutoLayout()
                }}
              >
                <LayoutGrid size={12} /> <span>{project.kind === 'research' ? '自动整理科研布局' : '自动整理布局'}</span>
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
              aria-label="搜索画布"
              value={canvasSearchQuery}
              onChange={(e) => setCanvasSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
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
        {(selectedResearchNode || returnTo) && (
          <>
            <button
              className={`zoom-step-btn zoom-focus-btn ${returnTo ? 'is-active' : ''}`}
              onClick={toggleFocus}
              title={returnTo ? '返回聚焦前视野 (F / Esc)' : '放大聚焦选中卡片 (F)'}
            >
              {returnTo ? <Minimize2 size={12} /> : <Scan size={12} />}
            </button>
            <div className="zoom-pill-sep" />
          </>
        )}
        <button className="zoom-step-btn" onClick={() => void reactFlow.zoomOut({ duration: 150 })} title="缩小">
          <Minus size={12} />
        </button>
        <button
          className="zoom-value-btn"
          onClick={() => {
            setReturnTo(null)
            void reactFlow.fitView({ padding: 0.22, duration: 220 })
          }}
          title="点击适配全图"
        >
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
          disabled={!selectedResearchNode || (project.kind === 'research' && isDiscussion(selectedResearchNode))}
          onClick={() => selectedResearchNode && onForkNode(selectedResearchNode, project.kind === 'research' ? 'work' : undefined)}
          title={
            project.kind === 'mindmap'
              ? '新建子节点 (Tab)'
              : selectedResearchNode && isWork(selectedResearchNode)
                ? '下方推进下一轮工作 (Enter)'
                : '向下开展工作 (Enter)'
          }
        >
          <GitFork size={14} />
        </button>
        <button className="dock-icon-btn" onClick={() => setShowPaperPicker((v) => !v)} title="添加论文卡片（也可把 PDF 拖到画布）">
          <BookOpen size={14} />
        </button>
        {project.kind === 'research' && (
          <button
            className="dock-icon-btn"
            onClick={() => onCreateDiscussion(selectedResearchNode, getViewportCenter())}
            title={selectedResearchNode ? '挂载讨论卡片到当前节点 (D)' : '新建独立讨论卡片 (D)'}
          >
            <MessageSquare size={14} />
          </button>
        )}
        {project.kind === 'research' && (
          <button
            className={`dock-icon-btn ${selectedAllFrozen ? 'is-active' : ''}`}
            disabled={selectedResearchIds.length === 0}
            onClick={() => selectedResearchIds.length > 0 && onSetNodesFrozen(selectedResearchIds, !selectedAllFrozen)}
            title={
              selectedResearchIds.length === 0
                ? '选中或框选节点后可冻结 / 解冻'
                : selectedAllFrozen
                  ? `解冻选中的 ${selectedResearchIds.length} 个节点`
                  : `冻结选中的 ${selectedResearchIds.length} 个节点（不改变原有状态）`
            }
          >
            <Snowflake size={14} />
          </button>
        )}
        <button
          className="dock-icon-btn"
          onClick={handleAddOrWrapSection}
          title={selectedCount > 1 ? `打包选中的 ${selectedCount} 张卡片 (⌘G)` : '新建分组框 (⌘G)'}
        >
          <Group size={14} />
        </button>
        <button
          className="dock-icon-btn"
          onClick={() => handleAutoLayout()}
          title={project.kind === 'research' ? '自动整理科研布局（论文左列 · Idea 顶行 · Work 向下）' : '自动整理导图布局'}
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
      </div>
    </div>
  )
}

export const CanvasView: React.FC<CanvasViewProps> = (props) => (
  <ReactFlowProvider>
    <CanvasInner {...props} />
  </ReactFlowProvider>
)
