import dagre from '@dagrejs/dagre'
import type { CanvasNodePosition, ResearchNode } from '../../../shared/types'

export const RESEARCH_NODE_W = 352
export const RESEARCH_NODE_H = 220
export const PAPER_NODE_W = 248
export const PAPER_NODE_H = 112

export function computeAncestorPath(nodes: ResearchNode[], targetId: string | null): {
  ancestorIds: Set<string>
  ancestorEdgeIds: Set<string>
} {
  const ancestorIds = new Set<string>()
  const ancestorEdgeIds = new Set<string>()
  if (!targetId) return { ancestorIds, ancestorEdgeIds }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]))
  const stack = [targetId]

  while (stack.length > 0) {
    const curr = stack.pop()!
    if (ancestorIds.has(curr)) continue
    ancestorIds.add(curr)
    const node = nodeMap.get(curr)
    if (!node) continue
    for (const parentId of node.parents) {
      ancestorEdgeIds.add(`branch:${parentId}->${curr}`)
      if (!ancestorIds.has(parentId)) {
        stack.push(parentId)
      }
    }
  }

  return { ancestorIds, ancestorEdgeIds }
}

export function computeAutoLayout(
  nodes: ResearchNode[],
  pinnedPaperIds: string[],
  direction: 'LR' | 'TB' = 'LR',
  /** Real card height (cards with thumbnails are taller) — defaults to the base height */
  heightOf: (n: ResearchNode) => number = () => RESEARCH_NODE_H
): Record<string, CanvasNodePosition> {
  const heights = new Map(nodes.map((n) => [n.id, heightOf(n)]))
  const g = new dagre.graphlib.Graph()
  g.setDefaultEdgeLabel(() => ({}))
  g.setGraph({
    rankdir: direction,
    nodesep: direction === 'LR' ? 56 : 70,
    ranksep: direction === 'LR' ? 96 : 84,
    marginx: 40,
    marginy: 40
  })

  for (const n of nodes) {
    g.setNode(n.id, { width: RESEARCH_NODE_W, height: heights.get(n.id) ?? RESEARCH_NODE_H })
  }
  for (const n of nodes) {
    for (const pid of n.parents) {
      if (nodes.some((x) => x.id === pid)) {
        g.setEdge(pid, n.id)
      }
    }
  }

  // Also lay out pinned papers above/near the nodes that cite them
  const paperSet = new Set(pinnedPaperIds)
  for (const pid of paperSet) {
    g.setNode(`paper:${pid}`, { width: PAPER_NODE_W, height: PAPER_NODE_H })
  }
  for (const n of nodes) {
    for (const pid of n.papers) {
      if (paperSet.has(pid)) {
        g.setEdge(`paper:${pid}`, n.id)
      }
    }
  }

  dagre.layout(g)

  const positions: Record<string, CanvasNodePosition> = {}
  for (const n of nodes) {
    const pos = g.node(n.id)
    if (pos) {
      positions[n.id] = {
        x: Math.round(pos.x - RESEARCH_NODE_W / 2),
        y: Math.round(pos.y - (heights.get(n.id) ?? RESEARCH_NODE_H) / 2)
      }
    }
  }
  for (const pid of paperSet) {
    const pos = g.node(`paper:${pid}`)
    if (pos) {
      positions[`paper:${pid}`] = {
        x: Math.round(pos.x - PAPER_NODE_W / 2),
        y: Math.round(pos.y - PAPER_NODE_H / 2)
      }
    }
  }

  return positions
}
