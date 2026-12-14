import React from 'react'
import { BaseEdge, Position, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react'
import { PAPER_NODE_W, RESEARCH_NODE_W } from '../lib/layout'

export interface AdaptiveEdgeData extends Record<string, unknown> {
  preferAxis?: 'horizontal' | 'vertical'
  /** Always join facing left/right sides when they do not overlap (paper rail citations). */
  lateral?: boolean
  curvature?: number
}

/**
 * Adaptive edge that anchors cleanly to the facing sides of each card's measured bounds.
 * Keeps creation handles (Right = new Idea, Bottom = new Work) independent from visual routing
 * so LR layouts, TB auto-layouts, paper citations, and manually dragged cards never loop back.
 */
export function CanvasEdge(props: EdgeProps) {
  const from = useInternalNode(props.source)
  const to = useInternalNode(props.target)
  if (!from?.internals?.positionAbsolute || !to?.internals?.positionAbsolute) return null

  const box = (node: NonNullable<typeof from>) => {
    const fallbackW = node.type === 'paper' ? PAPER_NODE_W : RESEARCH_NODE_W
    const fallbackH = node.type === 'paper' ? 92 : 120
    const w = (node.measured?.width ?? fallbackW) / 2
    const h = (node.measured?.height ?? fallbackH) / 2
    return {
      w,
      h,
      x: node.internals.positionAbsolute.x + w,
      y: node.internals.positionAbsolute.y + h
    }
  }

  const a = box(from)
  const b = box(to)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const gx = Math.abs(dx) - a.w - b.w
  const gy = Math.abs(dy) - a.h - b.h

  const edgeData = props.data as AdaptiveEdgeData | undefined
  const prefer = edgeData?.preferAxis
  const curvature = typeof edgeData?.curvature === 'number' ? edgeData.curvature : 0.28
  let across: boolean
  if (edgeData?.lateral && gx > 12) {
    across = true
  } else if (gx > 0 && gy <= 12) {
    across = true
  } else if (gy > 0 && gx <= 12) {
    across = false
  } else if (gx > 12 && gy > 12) {
    if (prefer === 'vertical') across = gx > gy * 1.35
    else if (prefer === 'horizontal') across = gx * 1.35 >= gy
    else across = gx >= gy
  } else {
    across = gx >= gy
  }

  const sx = across ? (dx >= 0 ? 1 : -1) : 0
  const sy = across ? 0 : dy >= 0 ? 1 : -1
  // Overlapping cards have no visible gap. A negative span makes the Bézier double back.
  const gap = across ? gx : gy
  if (gap <= 0) return null
  const pad = props.markerEnd ? Math.min(3, gap / 2) : 0

  const [path] = getBezierPath({
    sourceX: a.x + a.w * sx,
    sourceY: a.y + a.h * sy,
    targetX: b.x - (b.w + pad) * sx,
    targetY: b.y - (b.h + pad) * sy,
    sourcePosition: across ? (dx >= 0 ? Position.Right : Position.Left) : dy >= 0 ? Position.Bottom : Position.Top,
    targetPosition: across ? (dx >= 0 ? Position.Left : Position.Right) : dy >= 0 ? Position.Top : Position.Bottom,
    curvature
  })

  const style = props.selected
    ? { ...props.style, stroke: 'hsl(var(--primary))', opacity: 1, strokeWidth: 2.6 }
    : props.style

  return <BaseEdge id={props.id} path={path} markerEnd={props.markerEnd} interactionWidth={18} style={style} />
}

export const edgeTypes = { adaptive: CanvasEdge }
