import type { NodeStatus, ProjectStatus } from './types'

export type LightColor = 'blue' | 'green' | 'amber' | 'red'

export interface StatusOption<T extends string> {
  value: T
  label: string
  light: LightColor
}

export const PROJECT_STATUSES: StatusOption<ProjectStatus>[] = [
  { value: 'idea', label: 'Idea 灵感', light: 'blue' },
  { value: 'exploring', label: '调研中', light: 'blue' },
  { value: 'experimenting', label: '实验中', light: 'amber' },
  { value: 'writing', label: '论文撰写', light: 'green' },
  { value: 'done', label: '已完成', light: 'green' },
  { value: 'paused', label: '暂停', light: 'red' }
]

export const NODE_STATUSES: StatusOption<NodeStatus>[] = [
  { value: 'active', label: '进行中', light: 'blue' },
  { value: 'merged', label: '已采纳', light: 'green' },
  { value: 'abandoned', label: '已放弃', light: 'red' }
]

export function normalizeNodeStatus(status: NodeStatus): 'active' | 'merged' | 'abandoned' {
  if (status === 'merged' || status === 'promising') return 'merged'
  if (status === 'abandoned' || status === 'paused') return 'abandoned'
  return 'active'
}

export function projectStatusOption(status: ProjectStatus): StatusOption<ProjectStatus> {
  return PROJECT_STATUSES.find((s) => s.value === status) || PROJECT_STATUSES[1]
}

export function nodeStatusOption(status: NodeStatus): StatusOption<NodeStatus> {
  const norm = normalizeNodeStatus(status)
  return NODE_STATUSES.find((s) => s.value === norm) || NODE_STATUSES[0]
}

/** Quick toggle on a canvas card dot: 进行中 → 已采纳 → 已放弃 → 进行中 */
export function nextQuickNodeStatus(status: NodeStatus): NodeStatus {
  const norm = normalizeNodeStatus(status)
  if (norm === 'active') return 'merged'
  if (norm === 'merged') return 'abandoned'
  return 'active'
}

/** Dead-end statuses — included in the "已放弃的分支" section when copying context to an LLM */
export function isDeadEnd(status: NodeStatus): boolean {
  return status === 'abandoned'
}
