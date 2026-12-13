import { describe, expect, it } from 'vitest'
import {
  computeAncestorPath,
  computeMindmapLayout,
  computeMindmapMeta,
  computeResearchLayout,
  discussionSlot,
  nearby,
  nearbyMindmap,
  RESEARCH_NODE_W
} from '../src/shared/layout'
import type { ResearchNode } from '../src/shared/types'

const stub = (id: string, overrides: Partial<ResearchNode> = {}): ResearchNode => ({
  id,
  projectId: 'p1',
  title: id,
  type: 'experiment',
  status: 'active',
  parents: [],
  papers: [],
  metrics: [],
  media: [],
  body: '',
  filePath: `/tmp/${id}.md`,
  rev: '1',
  createdAt: '2026-12-13',
  updatedAt: '2026-12-13',
  ...overrides
})

describe('canvas nearby placement', () => {
  it('spreads work siblings horizontally instead of wrapping to the left or under another sibling', () => {
    const nodes = [stub('n01'), stub('n02'), stub('n03')]
    const positions = {
      'paper:p1': { x: -340, y: 120 },
      n01: { x: 120, y: 120 },
      n02: { x: 120, y: 420 },
      n03: { x: 536, y: 420 }
    }
    const pos = nearby(positions, nodes, { x: 536, y: 420 }, 'right', 190, undefined, 'horizontal')
    expect(pos.y).toBe(420)
    expect(pos.x).toBeGreaterThan(536)
  })

  it('spreads idea siblings vertically without jumping to another column', () => {
    const nodes = [stub('n01'), stub('n02')]
    const positions = {
      n01: { x: 120, y: 120 },
      n02: { x: 120, y: 360 }
    }
    const pos = nearby(positions, nodes, { x: 120, y: 360 }, 'down', 190, undefined, 'vertical')
    expect(pos.x).toBe(120)
    expect(pos.y).toBeGreaterThan(360)
  })
})

describe('2D research layout (Scheme 3)', () => {
  const sampleNodes = (): ResearchNode[] => [
    stub('idea1', { type: 'hypothesis', papers: ['paper-a'] }),
    stub('w1', { type: 'experiment', parents: ['idea1'] }),
    stub('w2', { type: 'experiment', parents: ['idea1'] }),
    stub('w1b', { type: 'experiment', parents: ['w1'] }),
    stub('idea2', { type: 'hypothesis', parents: ['idea1'], triggeredBy: ['w2'] }),
    stub('w3', { type: 'experiment', parents: ['idea2'] })
  ]

  it('places papers left, Ideas on top row LR, Works downward TB, and keeps Idea v2 clear of v1 Works', () => {
    const pos = computeResearchLayout(sampleNodes(), ['paper-a'])
    expect(pos['paper:paper-a'].x).toBeLessThan(pos.idea1.x)
    expect(pos.idea2.y).toBe(pos.idea1.y)
    // Parallel Works under Idea 1 sit side by side below Idea 1
    expect(pos.w1.y).toBeGreaterThan(pos.idea1.y)
    expect(pos.w2.y).toBe(pos.w1.y)
    expect(pos.w2.x).toBeGreaterThan(pos.w1.x + RESEARCH_NODE_W)
    // Next-round Work sits strictly below its parent Work
    expect(pos.w1b.y).toBeGreaterThan(pos.w1.y)
    // Idea v2 sits strictly to the right of Idea v1's widest Work
    expect(pos.idea2.x).toBeGreaterThan(pos.w2.x + RESEARCH_NODE_W)
    // Work under Idea v2 sits directly below Idea v2
    expect(pos.w3.x).toBe(pos.idea2.x)
    expect(pos.w3.y).toBeGreaterThan(pos.idea2.y)
  })

  it('pulls Idea v2 closer horizontally when Idea v1 is collapsed', () => {
    const expanded = computeResearchLayout(sampleNodes(), ['paper-a'])
    const collapsed = computeResearchLayout(sampleNodes(), ['paper-a'], undefined, new Set(['idea1']))
    expect(collapsed.idea2.x).toBeLessThan(expanded.idea2.x)
  })

  it('highlights triggering Work edges when inspecting Idea v2, while letting solid-only traversal skip triggers', () => {
    const nodes = sampleNodes()
    const withTriggers = computeAncestorPath(nodes, 'idea2', true)
    expect(withTriggers.ancestorIds.has('w2')).toBe(true)
    expect(withTriggers.ancestorEdgeIds.has('trigger:w2->idea2')).toBe(true)
    expect(withTriggers.ancestorEdgeIds.has('branch:idea1->idea2')).toBe(true)

    const solidOnly = computeAncestorPath(nodes, 'idea2', false)
    expect(solidOnly.ancestorIds.has('w2')).toBe(false)
    expect(solidOnly.ancestorEdgeIds.has('trigger:w2->idea2')).toBe(false)
  })
})

describe('mindmap tidy tree layout', () => {
  const treeNodes = (): ResearchNode[] => [
    stub('root', { type: 'milestone', papers: ['p1'] }),
    stub('b1', { type: 'hypothesis', parents: ['root'] }),
    stub('b2', { type: 'hypothesis', parents: ['root'] }),
    stub('l1', { type: 'hypothesis', parents: ['b1'] }),
    stub('l2', { type: 'hypothesis', parents: ['b1'] })
  ]

  it('computes depths and distinct top-level branch indices', () => {
    const { depths, branchIndex } = computeMindmapMeta(treeNodes())
    expect(depths.get('root')).toBe(0)
    expect(depths.get('b1')).toBe(1)
    expect(depths.get('b2')).toBe(1)
    expect(depths.get('l1')).toBe(2)
    expect(branchIndex.get('b1')).toBe(0)
    expect(branchIndex.get('l1')).toBe(0)
    expect(branchIndex.get('b2')).toBe(1)
  })

  it('places root left of branches, branches left of leaves, and papers on the left rail', () => {
    const pos = computeMindmapLayout(treeNodes(), ['p1'])
    expect(pos['paper:p1'].x).toBeLessThan(pos.root.x)
    expect(pos.b1.x).toBeGreaterThan(pos.root.x)
    expect(pos.b2.x).toBe(pos.b1.x)
    expect(pos.l1.x).toBeGreaterThan(pos.b1.x)
    expect(pos.l2.y).toBeGreaterThan(pos.l1.y)
    expect(pos.b2.y).toBeGreaterThan(pos.l2.y)
    // Root sits vertically between its top and bottom branches
    expect(pos.root.y).toBeGreaterThan(pos.b1.y)
    expect(pos.root.y).toBeLessThan(pos.b2.y)
  })

  it('finds compact non-overlapping sibling slots via nearbyMindmap', () => {
    const occupied = { a: { x: 300, y: 120 }, b: { x: 300, y: 184 } }
    const slot = nearbyMindmap(occupied, { x: 300, y: 184 })
    expect(slot.x).toBe(300)
    expect(slot.y).toBeGreaterThan(184)
  })
})

describe('incremental placement from the evaluation canvases', () => {
  const paperRail = (count: number, x = 80) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => ['paper:p' + i, { x, y: -536 + i * 164 }]))

  it('keeps a discussion next to a root Idea whose left side is full of papers', () => {
    const idea = stub('n01', { type: 'hypothesis' })
    const disc = stub('n08', { type: 'discussion', parents: ['n01'] })
    const positions = { ...paperRail(9), n01: { x: 400, y: 120 }, n02: { x: 400, y: 364 } }
    const pos = discussionSlot(positions, [idea, stub('n02', { parents: ['n01'] }), disc], idea, positions.n01, 190)
    expect(Math.hypot(pos.x - 400, pos.y - 120)).toBeLessThan(320)
    expect(pos.x).toBeGreaterThanOrEqual(400)
  })

  it('does not drop a discussion on the edge between two Idea versions', () => {
    const v1 = stub('n01', { type: 'hypothesis' })
    const v2 = stub('n07', { type: 'hypothesis', parents: ['n01'] })
    const positions = { n01: { x: 400, y: 120 }, n07: { x: 1264, y: 120 } }
    const pos = discussionSlot(positions, [v1, v2], v2, positions.n07, 190)
    expect(pos.y + 190).toBeLessThanOrEqual(120)
  })

  it('places a third child Work to the right, never over the paper rail', () => {
    const nodes = [stub('n02'), stub('n03', { parents: ['n02'] }), stub('n04', { parents: ['n02'] })]
    const positions = { ...paperRail(4), n02: { x: 400, y: 364 }, n03: { x: 400, y: 608 }, n04: { x: 816, y: 608 } }
    const pos = nearby(positions, nodes, { x: 400, y: 608 }, 'down', 190)
    expect(pos.x).toBeGreaterThan(816)
    expect(pos.y).toBe(608)
  })
})
