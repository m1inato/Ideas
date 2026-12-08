import type { GitCommitInfo } from '../../../shared/types'

export const LANE_COLORS = [
  '#56b6c2', // steel cyan
  '#61afef', // mac blue
  '#98c379', // sage green
  '#e5c07b', // amber
  '#c678dd', // violet
  '#e06c75', // coral
  '#d19a66' // warm orange
]

export interface CommitGraphRow {
  commit: GitCommitInfo
  rowIndex: number
  lane: number
  color: string
  // Segments passing through or connecting from this row to rowIndex + 1
  segments: {
    fromLane: number
    toLane: number
    color: string
    kind: 'straight' | 'branch' | 'merge'
  }[]
  activeLanesAfter: number
}

export function computeGitGraphRows(commits: GitCommitInfo[]): {
  rows: CommitGraphRow[]
  maxLanes: number
} {
  // activeLanes[lane] = next expected commit hash in that lane (or null if free)
  const activeLanes: (string | null)[] = []
  const laneColorIndex = new Map<number, number>()
  let nextColorIdx = 0
  let maxLanes = 1

  const colorForLane = (lane: number): string => {
    if (!laneColorIndex.has(lane)) {
      laneColorIndex.set(lane, nextColorIdx++ % LANE_COLORS.length)
    }
    return LANE_COLORS[laneColorIndex.get(lane)!]
  }

  const rows: CommitGraphRow[] = []

  commits.forEach((commit, rowIndex) => {
    let lane = activeLanes.findIndex((h) => h === commit.hash)
    if (lane === -1) {
      const free = activeLanes.findIndex((h) => h === null)
      lane = free === -1 ? activeLanes.length : free
      activeLanes[lane] = commit.hash
    }

    const commitColor = colorForLane(lane)
    const segments: CommitGraphRow['segments'] = []

    // Clear any duplicate lanes waiting for the same commit (merge convergence)
    for (let i = 0; i < activeLanes.length; i++) {
      if (i !== lane && activeLanes[i] === commit.hash) {
        segments.push({
          fromLane: i,
          toLane: lane,
          color: colorForLane(i),
          kind: 'merge'
        })
        activeLanes[i] = null
      }
    }

    // Carry through unaffected active lanes to the next row
    for (let i = 0; i < activeLanes.length; i++) {
      if (i !== lane && activeLanes[i] !== null) {
        segments.push({
          fromLane: i,
          toLane: i,
          color: colorForLane(i),
          kind: 'straight'
        })
      }
    }

    // Assign parents of current commit
    if (commit.parents.length === 0) {
      activeLanes[lane] = null
    } else {
      const [firstParent, ...otherParents] = commit.parents
      // Check if firstParent is already tracked in another lane
      const existingFirst = activeLanes.findIndex((h, idx) => idx !== lane && h === firstParent)
      if (existingFirst !== -1) {
        segments.push({
          fromLane: lane,
          toLane: existingFirst,
          color: commitColor,
          kind: 'merge'
        })
        activeLanes[lane] = null
      } else {
        activeLanes[lane] = firstParent
        segments.push({
          fromLane: lane,
          toLane: lane,
          color: commitColor,
          kind: 'straight'
        })
      }

      for (const p of otherParents) {
        const existingP = activeLanes.findIndex((h) => h === p)
        if (existingP !== -1) {
          segments.push({
            fromLane: lane,
            toLane: existingP,
            color: colorForLane(existingP),
            kind: 'branch'
          })
        } else {
          const free = activeLanes.findIndex((h) => h === null)
          const pLane = free === -1 ? activeLanes.length : free
          activeLanes[pLane] = p
          segments.push({
            fromLane: lane,
            toLane: pLane,
            color: colorForLane(pLane),
            kind: 'branch'
          })
        }
      }
    }

    // Trim trailing nulls
    while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
      activeLanes.pop()
    }

    const used = Math.max(lane + 1, activeLanes.length)
    if (used > maxLanes) maxLanes = used

    rows.push({
      commit,
      rowIndex,
      lane,
      color: commitColor,
      segments,
      activeLanesAfter: used
    })
  })

  return { rows, maxLanes }
}
