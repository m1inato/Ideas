import dagre from '@dagrejs/dagre'
import { isDiscussion, isIdea, isWork } from './research'
import type { CanvasNodePosition, ResearchNode } from './types'

export const RESEARCH_NODE_W = 352
export const MAIN_NODE_W = 396
export const DISCUSSION_NODE_W = 276
export const RESEARCH_NODE_H = 220
export const PAPER_NODE_W = 248
export const PAPER_NODE_H = 112
export const MINDMAP_ROOT_W = 216
export const MINDMAP_BRANCH_W = 192
export const MINDMAP_LEAF_W = 172
export const MINDMAP_NODE_H = 44

export function nodeWidth(n: ResearchNode): number {
  if (isDiscussion(n)) return DISCUSSION_NODE_W
  return isIdea(n) && n.parents.length === 0 ? MAIN_NODE_W : RESEARCH_NODE_W
}

export function computeAncestorPath(
  nodes: ResearchNode[],
  targetId: string | null,
  includeTriggers = true
): {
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
    if (includeTriggers) {
      for (const triggerId of node.triggeredBy ?? []) {
        if (!nodeMap.has(triggerId)) continue
        ancestorEdgeIds.add(`trigger:${triggerId}->${curr}`)
        if (!ancestorIds.has(triggerId)) {
          stack.push(triggerId)
        }
      }
    }
  }

  return { ancestorIds, ancestorEdgeIds }
}

/**
 * Rightmost X edge of an Idea together with all Work descendants owned by it
 * (stopping at derived Ideas). Used so `Idea v2` placed to the right never collides
 * with parallel Works hanging below `Idea v1`.
 */
export function subtreeRightEdge(
  nodes: ResearchNode[],
  positions: Record<string, CanvasNodePosition>,
  rootIdeaId: string,
  collapsedIds?: Set<string>
): number {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const children = new Map<string, ResearchNode[]>()
  for (const n of nodes) {
    for (const pid of n.parents) {
      children.set(pid, [...(children.get(pid) ?? []), n])
    }
  }
  const root = byId.get(rootIdeaId)
  const rootPos = positions[rootIdeaId]
  let maxRight = (rootPos?.x ?? 400) + (root ? nodeWidth(root) : RESEARCH_NODE_W)

  const seen = new Set<string>([rootIdeaId])
  const stack = collapsedIds?.has(rootIdeaId) ? [] : [...(children.get(rootIdeaId) ?? [])]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (seen.has(cur.id) || !isWork(cur)) continue
    seen.add(cur.id)
    const p = positions[cur.id]
    if (p) maxRight = Math.max(maxRight, p.x + RESEARCH_NODE_W)
    if (!collapsedIds?.has(cur.id)) {
      for (const ch of children.get(cur.id) ?? []) stack.push(ch)
    }
  }
  return maxRight
}

/**
 * 2D orthogonal research canvas layout (Scheme 3):
 * - Left rail: pinned Papers stacked vertically beside the Ideas citing them
 * - Horizontal axis (left -> right): Idea version evolution (v1 -> v2 -> ...)
 * - Vertical axis (top -> bottom): Work execution rounds under each Idea (parallel Works side-by-side)
 */
export function computeResearchLayout(
  nodes: ResearchNode[],
  pinnedPaperIds: string[],
  heightOf: (n: ResearchNode) => number = () => RESEARCH_NODE_H,
  collapsedIds: Set<string> = new Set()
): Record<string, CanvasNodePosition> {
  const positions: Record<string, CanvasNodePosition> = {}
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const WORK_GAP_X = 56
  const WORK_GAP_Y = 58
  const IDEA_GAP_X = 96
  const LANE_GAP_Y = 96
  const PAPER_GAP_X = 96
  const PAPER_GAP_Y = 26

  const ideas = nodes.filter(isIdea)
  const works = nodes.filter(isWork)
  const discussions = nodes.filter(isDiscussion)

  // Map each Work to its primary owner Idea (first Idea reached walking parents)
  const ownerOfWork = new Map<string, string | null>()
  const findOwner = (id: string, visiting = new Set<string>()): string | null => {
    if (ownerOfWork.has(id)) return ownerOfWork.get(id)!
    if (visiting.has(id)) return null
    visiting.add(id)
    const n = byId.get(id)
    if (!n) return null
    if (isIdea(n)) return n.id
    for (const pid of n.parents) {
      const found = findOwner(pid, visiting)
      if (found) {
        ownerOfWork.set(id, found)
        return found
      }
    }
    ownerOfWork.set(id, null)
    return null
  }
  for (const w of works) findOwner(w.id)

  // Build Work subtrees per owner Idea (and orphan works if any)
  const worksByOwner = new Map<string, ResearchNode[]>()
  const orphanWorks: ResearchNode[] = []
  for (const w of works) {
    const owner = ownerOfWork.get(w.id)
    if (owner) worksByOwner.set(owner, [...(worksByOwner.get(owner) ?? []), w])
    else orphanWorks.push(w)
  }

  // Helper: lay out a set of Work nodes starting at (originX, originY)
  // Returns { width, height } of the VISIBLE bounding box while still assigning positions to hidden works.
  const layoutWorkGroup = (
    groupWorks: ResearchNode[],
    rootIds: Set<string>,
    originX: number,
    originY: number,
    parentCollapsed: boolean
  ): { width: number; height: number } => {
    if (groupWorks.length === 0) return { width: 0, height: 0 }
    const groupSet = new Set(groupWorks.map((w) => w.id))
    const depthMemo = new Map<string, number>()
    const depthOf = (id: string, seen = new Set<string>()): number => {
      if (depthMemo.has(id)) return depthMemo.get(id)!
      if (seen.has(id)) return 1
      seen.add(id)
      const w = byId.get(id)
      if (!w) return 1
      let d = 1
      for (const pid of w.parents) {
        if (groupSet.has(pid)) d = Math.max(d, depthOf(pid, seen) + 1)
      }
      depthMemo.set(id, d)
      return d
    }
    for (const w of groupWorks) depthOf(w.id)

    // Assign each Work a single primary tree parent within the group (deepest parent, or root)
    const treeChildren = new Map<string, ResearchNode[]>()
    const topWorks: ResearchNode[] = []
    for (const w of groupWorks) {
      const workParents = w.parents.filter((pid) => groupSet.has(pid))
      if (workParents.length === 0 || w.parents.some((pid) => rootIds.has(pid) && workParents.length === 0)) {
        topWorks.push(w)
      } else {
        workParents.sort((a, b) => (depthMemo.get(b) ?? 1) - (depthMemo.get(a) ?? 1))
        const primary = workParents[0]
        treeChildren.set(primary, [...(treeChildren.get(primary) ?? []), w])
      }
    }

    // Compute per-depth row max height (visible nodes only affect visible row heights)
    const rowHeights = new Map<number, number>()
    const visibleAt = new Set<string>()
    const markVisible = (w: ResearchNode, hidden: boolean): void => {
      if (!hidden) {
        visibleAt.add(w.id)
        const d = depthMemo.get(w.id) ?? 1
        rowHeights.set(d, Math.max(rowHeights.get(d) ?? 0, heightOf(w)))
      }
      const nextHidden = hidden || collapsedIds.has(w.id)
      for (const ch of treeChildren.get(w.id) ?? []) markVisible(ch, nextHidden)
    }
    for (const tw of topWorks) markVisible(tw, parentCollapsed)

    const rowY = (d: number): number => {
      let y = originY
      for (let i = 1; i < d; i++) {
        y += (rowHeights.get(i) ?? RESEARCH_NODE_H) + WORK_GAP_Y
      }
      return y
    }

    const subWidthMemo = new Map<string, number>()
    const subWidth = (w: ResearchNode, respectCollapse: boolean): number => {
      const key = `${w.id}:${respectCollapse ? 1 : 0}`
      if (subWidthMemo.has(key)) return subWidthMemo.get(key)!
      const ch = respectCollapse && collapsedIds.has(w.id) ? [] : (treeChildren.get(w.id) ?? [])
      const total = ch.length === 0
        ? RESEARCH_NODE_W
        : Math.max(
            RESEARCH_NODE_W,
            ch.reduce((acc, c) => acc + subWidth(c, respectCollapse), 0) + (ch.length - 1) * WORK_GAP_X
          )
      subWidthMemo.set(key, total)
      return total
    }

    const place = (w: ResearchNode, x: number, hidden: boolean): void => {
      const d = depthMemo.get(w.id) ?? 1
      positions[w.id] = { x: Math.round(x), y: Math.round(rowY(d)) }
      const nextHidden = hidden || collapsedIds.has(w.id)
      let cx = x
      for (const ch of treeChildren.get(w.id) ?? []) {
        place(ch, cx, nextHidden)
        cx += subWidth(ch, !nextHidden) + WORK_GAP_X
      }
    }

    let cursorX = originX
    let maxVisRight = originX
    let maxVisBottom = originY
    for (const tw of topWorks) {
      place(tw, cursorX, parentCollapsed)
      const wSpan = subWidth(tw, !parentCollapsed)
      cursorX += wSpan + WORK_GAP_X
    }
    for (const id of visibleAt) {
      const p = positions[id]
      const n = byId.get(id)
      if (!p || !n) continue
      maxVisRight = Math.max(maxVisRight, p.x + RESEARCH_NODE_W)
      maxVisBottom = Math.max(maxVisBottom, p.y + heightOf(n))
    }
    return {
      width: visibleAt.size ? maxVisRight - originX : 0,
      height: visibleAt.size ? maxVisBottom - originY : 0
    }
  }

  // Build Idea version tree (Idea -> derived Idea)
  const ideaSet = new Set(ideas.map((n) => n.id))
  const ideaChildren = new Map<string, ResearchNode[]>()
  const rootIdeas: ResearchNode[] = []
  for (const idea of ideas) {
    const ideaParent = idea.parents.find((pid) => ideaSet.has(pid))
    if (ideaParent) ideaChildren.set(ideaParent, [...(ideaChildren.get(ideaParent) ?? []), idea])
    else rootIdeas.push(idea)
  }

  const startX = pinnedPaperIds.length > 0 ? PAPER_NODE_W + PAPER_GAP_X + 60 : 80
  const startY = 80
  const placedIdeas = new Set<string>()

  const layoutIdeaTree = (idea: ResearchNode, x: number, y: number): { width: number; height: number } => {
    if (placedIdeas.has(idea.id)) return { width: 0, height: 0 }
    placedIdeas.add(idea.id)
    const iW = nodeWidth(idea)
    const iH = heightOf(idea)
    positions[idea.id] = { x: Math.round(x), y: Math.round(y) }

    const owned = worksByOwner.get(idea.id) ?? []
    const workBox = layoutWorkGroup(owned, new Set([idea.id]), x, y + iH + WORK_GAP_Y, collapsedIds.has(idea.id))
    const colW = Math.max(iW, workBox.width)
    const colH = workBox.height > 0 ? iH + WORK_GAP_Y + workBox.height : iH

    const derived = (ideaChildren.get(idea.id) ?? []).filter((c) => !placedIdeas.has(c.id))
    let childY = y
    let maxRight = x + colW
    let maxBottom = y + colH
    const childX = x + colW + IDEA_GAP_X
    for (const child of derived) {
      const box = layoutIdeaTree(child, childX, childY)
      maxRight = Math.max(maxRight, childX + box.width)
      maxBottom = Math.max(maxBottom, childY + box.height)
      childY += box.height + LANE_GAP_Y
    }
    return { width: maxRight - x, height: maxBottom - y }
  }

  let laneY = startY
  for (const root of rootIdeas) {
    const box = layoutIdeaTree(root, startX, laneY)
    laneY += box.height + LANE_GAP_Y
  }
  // Any Idea stuck in an unusual cycle still gets placed
  for (const idea of ideas) {
    if (!placedIdeas.has(idea.id)) {
      const box = layoutIdeaTree(idea, startX, laneY)
      laneY += box.height + LANE_GAP_Y
    }
  }
  if (orphanWorks.length > 0) {
    layoutWorkGroup(orphanWorks, new Set(), startX, laneY, false)
  }

  // Place pinned Papers vertically on the left rail, ordered by the Y of their first citing node
  const uniquePapers = Array.from(new Set(pinnedPaperIds))
  const paperTargetY = (pid: string): number => {
    let best = Infinity
    for (const n of nodes) {
      if (n.papers.includes(pid) && positions[n.id]) best = Math.min(best, positions[n.id].y)
    }
    return Number.isFinite(best) ? best : startY
  }
  uniquePapers.sort((a, b) => paperTargetY(a) - paperTargetY(b))
  const hasLeftRail = uniquePapers.length > 0 || discussions.some((d) => d.parents.some((pid) => rootIdeas.some((r) => r.id === pid)))
  const paperX = Math.round(startX - PAPER_NODE_W - PAPER_GAP_X)
  let nextPaperY = startY
  for (const pid of uniquePapers) {
    const desired = Math.max(nextPaperY, paperTargetY(pid))
    positions[`paper:${pid}`] = { x: paperX, y: Math.round(desired) }
    nextPaperY = desired + PAPER_NODE_H + PAPER_GAP_Y
  }

  // Place Discussion nodes as side-attached cards next to their anchor (see discussionSlot)
  if (discussions.length > 0) {
    const placedNodes = nodes.filter((n) => !isDiscussion(n))
    for (const d of discussions) {
      const anchorId = d.parents.find((pid) => Boolean(positions[pid]))
      const anchor = anchorId ? byId.get(anchorId) : undefined
      const dH = heightOf(d)
      positions[d.id] = anchor
        ? discussionSlot(positions, [...placedNodes, d], anchor, positions[anchor.id], dH)
        : nearby(positions, [...placedNodes, d],
          { x: hasLeftRail ? Math.round(startX - DISCUSSION_NODE_W - PAPER_GAP_X) : startX, y: Math.round(Math.max(nextPaperY, laneY)) },
          'down', dH, DISCUSSION_NODE_W, 'vertical')
      placedNodes.push(d)
    }
  }

  return positions
}

/**
 * Where a discussion card goes. Beside a Work it hangs on the left (the side-attachment used for
 * papers), else on the right. Over an Idea the left side is contested — the paper rail beside a root
 * Idea, the version edge beside a derived one — so it sits above, where the Idea row leaves room.
 * The first free slot wins; if none is free, the nearest result of the searches.
 */
export function discussionSlot(
  positions: Record<string, CanvasNodePosition>,
  nodes: ResearchNode[],
  anchor: ResearchNode,
  at: CanvasNodePosition,
  height: number
): CanvasNodePosition {
  const left = { x: Math.round(at.x - DISCUSSION_NODE_W - 64), y: Math.round(at.y) }
  const right = { x: Math.round(at.x + nodeWidth(anchor) + 64), y: Math.round(at.y) }
  const above = { x: Math.round(at.x), y: Math.round(at.y - height - 56) }
  const tries: [CanvasNodePosition, 'down' | 'right', 'vertical' | 'horizontal'][] = isWork(anchor)
    ? [[left, 'down', 'vertical'], [right, 'down', 'vertical']]
    : [[above, 'right', 'horizontal'], [left, 'down', 'vertical']]
  let best: CanvasNodePosition | undefined
  let bestDist = Infinity
  for (const [start, axis, spread] of tries) {
    const pos = nearby(positions, nodes, start, axis, height, DISCUSSION_NODE_W, spread)
    if (pos.x === start.x && pos.y === start.y) return pos
    const dist = Math.hypot(pos.x - at.x, pos.y - at.y)
    if (dist < bestDist) {
      best = pos
      bestDist = dist
    }
  }
  return best!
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

/**
 * Compute node depths and top-level branch indices for a mindmap tree.
 * Depth 0 = root, depth 1 = main branch, depth >= 2 = subtopic/leaf.
 */
export function computeMindmapMeta(nodes: ResearchNode[]): {
  depths: Map<string, number>
  branchIndex: Map<string, number>
} {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const children = new Map<string, ResearchNode[]>()
  const roots: ResearchNode[] = []
  for (const n of nodes) {
    const pid = n.parents.find((p) => p !== n.id && byId.has(p))
    if (pid) children.set(pid, [...(children.get(pid) ?? []), n])
    else roots.push(n)
  }

  const depths = new Map<string, number>()
  const branchIndex = new Map<string, number>()
  let topBranchSeq = 0

  const walk = (n: ResearchNode, depth: number, branch: number): void => {
    if (depths.has(n.id)) return
    depths.set(n.id, depth)
    branchIndex.set(n.id, branch)
    const kids = children.get(n.id) ?? []
    for (const kid of kids) {
      const nextBranch = depth === 0 ? topBranchSeq++ : branch
      walk(kid, depth + 1, nextBranch)
    }
  }

  for (const r of roots) walk(r, 0, -1)
  for (const n of nodes) {
    if (!depths.has(n.id)) walk(n, 0, -1)
  }

  return { depths, branchIndex }
}

/**
 * Compact tidy horizontal mindmap tree layout (left root -> right branches).
 * Vertically centers each parent beside its children subtree and keeps pinned papers on the left rail.
 */
export function computeMindmapLayout(
  nodes: ResearchNode[],
  pinnedPaperIds: string[],
  widthOf?: (n: ResearchNode, depth: number) => number,
  heightOf?: (n: ResearchNode, depth: number) => number,
  collapsedIds: Set<string> = new Set()
): Record<string, CanvasNodePosition> {
  const positions: Record<string, CanvasNodePosition> = {}
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const children = new Map<string, ResearchNode[]>()
  const roots: ResearchNode[] = []

  for (const n of nodes) {
    const pid = n.parents.find((p) => p !== n.id && byId.has(p))
    if (pid) children.set(pid, [...(children.get(pid) ?? []), n])
    else roots.push(n)
  }

  const { depths } = computeMindmapMeta(nodes)
  const getW = (n: ResearchNode): number => {
    const d = depths.get(n.id) ?? 0
    if (widthOf) return widthOf(n, d)
    return d === 0 ? MINDMAP_ROOT_W : d === 1 ? MINDMAP_BRANCH_W : MINDMAP_LEAF_W
  }
  const getH = (n: ResearchNode): number => {
    const d = depths.get(n.id) ?? 0
    if (heightOf) return heightOf(n, d)
    return d === 0 ? 52 : d === 1 ? 44 : 38
  }

  const GAP_Y = 20
  const ROOT_GAP_Y = 56
  const GAP_X_ROOT = 84
  const GAP_X = 64

  const subtreeH = new Map<string, number>()
  const measuring = new Set<string>()
  const measure = (id: string): number => {
    if (subtreeH.has(id)) return subtreeH.get(id)!
    const n = byId.get(id)
    if (!n || measuring.has(id)) return MINDMAP_NODE_H
    measuring.add(id)
    const ownH = getH(n)
    const kids = collapsedIds.has(id) ? [] : (children.get(id) ?? [])
    if (kids.length === 0) {
      subtreeH.set(id, ownH)
      return ownH
    }
    let total = 0
    for (let i = 0; i < kids.length; i++) {
      if (i > 0) total += GAP_Y
      total += measure(kids[i].id)
    }
    const h = Math.max(ownH, total)
    subtreeH.set(id, h)
    return h
  }

  const placed = new Set<string>()
  const place = (n: ResearchNode, x: number, topY: number): void => {
    if (placed.has(n.id)) return
    placed.add(n.id)
    const d = depths.get(n.id) ?? 0
    const ownW = getW(n)
    const ownH = getH(n)
    const span = measure(n.id)
    positions[n.id] = { x: Math.round(x), y: Math.round(topY + (span - ownH) / 2) }

    const kids = collapsedIds.has(n.id) ? [] : (children.get(n.id) ?? [])
    if (kids.length === 0) return

    let kidsTotal = 0
    for (let i = 0; i < kids.length; i++) {
      if (i > 0) kidsTotal += GAP_Y
      kidsTotal += measure(kids[i].id)
    }
    let curY = topY + (span - kidsTotal) / 2
    const nextX = x + ownW + (d === 0 ? GAP_X_ROOT : GAP_X)
    for (const kid of kids) {
      const kh = measure(kid.id)
      place(kid, nextX, curY)
      curY += kh + GAP_Y
    }
  }

  const startX = pinnedPaperIds.length > 0 ? 380 : 120
  let curRootY = 96
  for (const r of roots) {
    const h = measure(r.id)
    place(r, startX, curRootY)
    curRootY += h + ROOT_GAP_Y
  }
  for (const n of nodes) {
    if (!placed.has(n.id)) {
      const h = measure(n.id)
      place(n, startX, curRootY)
      curRootY += h + ROOT_GAP_Y
    }
  }

  // Pinned papers in a tidy left rail aligned with their first citing node
  const uniquePapers = Array.from(new Set(pinnedPaperIds))
  if (uniquePapers.length > 0) {
    const paperX = startX - PAPER_NODE_W - 88
    const paperTargets = uniquePapers.map((pid, idx) => {
      const citing = nodes.find((n) => n.papers.includes(pid) && positions[n.id])
      return { pid, idx, wantY: citing ? positions[citing.id].y - 24 : 96 + idx * (PAPER_NODE_H + 24) }
    })
    paperTargets.sort((a, b) => a.wantY - b.wantY || a.idx - b.idx)
    let nextY = -Infinity
    for (const item of paperTargets) {
      const y = Math.max(item.wantY, nextY)
      positions[`paper:${item.pid}`] = { x: Math.round(paperX), y: Math.round(y) }
      nextY = y + PAPER_NODE_H + 24
    }
  }

  return positions
}

/** Find a compact non-overlapping slot for a newly added mindmap node. */
export function nearbyMindmap(
  positions: Record<string, CanvasNodePosition>,
  start: CanvasNodePosition,
  width = MINDMAP_BRANCH_W,
  height = MINDMAP_NODE_H
): CanvasNodePosition {
  const occupied = Object.entries(positions).map(([id, pos]) => ({
    ...pos,
    width: id.startsWith('paper:') ? PAPER_NODE_W : width,
    height: id.startsWith('paper:') ? PAPER_NODE_H : height
  }))
  const free = (p: CanvasNodePosition) =>
    !occupied.some(
      (r) =>
        p.x < r.x + r.width + 16 &&
        p.x + width + 16 > r.x &&
        p.y < r.y + r.height + 14 &&
        p.y + height + 14 > r.y
    )
  const stepY = height + 20
  for (let step = 0; step <= 20; step++) {
    for (const sign of step === 0 ? [1] : [1, -1]) {
      const candidate = { x: Math.round(start.x), y: Math.round(start.y + step * sign * stepY) }
      if (free(candidate)) return candidate
    }
  }
  return { x: Math.round(start.x), y: Math.round(start.y + stepY) }
}

/** Preserve saved and implicit positions. Only explicit auto-layout moves existing cards. */
export function nearby(
  positions: Record<string, CanvasNodePosition>,
  nodes: ResearchNode[],
  start: CanvasNodePosition,
  axis: 'right' | 'down',
  height: number,
  width = RESEARCH_NODE_W,
  spread: 'horizontal' | 'vertical' = axis === 'down' ? 'horizontal' : 'vertical',
  oneWay = spread === 'horizontal'
): CanvasNodePosition {
  const sizes = new Map(nodes.map((n) => [n.id, estimatedHeight(n)]))
  const occupied = Object.entries(positions).map(([id, pos]) => {
    const node = nodes.find((n) => n.id === id)
    return {
      ...pos,
      width: id.startsWith('paper:') ? PAPER_NODE_W : node ? nodeWidth(node) : RESEARCH_NODE_W,
      height: sizes.get(id) ?? (id.startsWith('paper:') ? PAPER_NODE_H : RESEARCH_NODE_H)
    }
  })
  const free = ({ x, y }: CanvasNodePosition) => !occupied.some((r) =>
    x < r.x + r.width + 28 && x + width + 28 > r.x &&
    y < r.y + r.height + 28 && y + height + 28 > r.y)
  const stepX = width + 64
  const stepY = height + 52

  // First try staying on the preferred sibling band. Columns of Works flow rightwards only: stepping
  // left would cross the parent's column or the paper rail. Vertical bands try below, then above,
  // unless `oneWay` (a paper rail grows downwards, keeping the space over an Idea for discussions).
  const signs = oneWay ? [1] : [1, -1]
  for (let step = 0; step <= (oneWay ? 16 : 8); step++) {
    for (const sign of step === 0 ? [1] : signs) {
      const pos = {
        x: start.x + (spread === 'horizontal' ? step * sign * stepX : 0),
        y: start.y + (spread === 'vertical' ? step * sign * stepY : 0)
      }
      if (free(pos)) return pos
    }
  }

  for (let ring = 1; ; ring++) {
    for (let forward = 0; forward <= ring; forward++) {
      for (const sign of [1, -1]) {
        const side = (ring - forward) * sign
        const pos = {
          x: start.x + (axis === 'right' ? forward : side) * stepX,
          y: start.y + (axis === 'down' ? forward : side) * stepY
        }
        if (free(pos)) return pos
      }
    }
  }
}

export function estimatedHeight(n: Pick<ResearchNode, 'media' | 'body'>): number {
  const images = n.media.some((m) => m.kind !== 'link') || /!\[.*?\]\(/.test(n.body)
  return 190 + (images ? 214 : 0)
}
