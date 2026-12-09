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
  { value: 'promising', label: '有希望', light: 'green' },
  { value: 'merged', label: '已采纳', light: 'green' },
  { value: 'paused', label: '暂停', light: 'amber' },
  { value: 'abandoned', label: '已放弃', light: 'red' }
]

export function projectStatusOption(status: ProjectStatus): StatusOption<ProjectStatus> {
  return PROJECT_STATUSES.find((s) => s.value === status) || PROJECT_STATUSES[1]
}

export function nodeStatusOption(status: NodeStatus): StatusOption<NodeStatus> {
  return NODE_STATUSES.find((s) => s.value === status) || NODE_STATUSES[0]
}

/** Quick toggle on a canvas card dot: 进行中 → 有希望 → 已放弃 → 进行中 */
export function nextQuickNodeStatus(status: NodeStatus): NodeStatus {
  if (status === 'promising' || status === 'merged') return 'abandoned'
  if (status === 'abandoned' || status === 'paused') return 'active'
  return 'promising'
}

/** Dead-end statuses — included in the "已放弃的分支" section when copying context to an LLM */
export function isDeadEnd(status: NodeStatus): boolean {
  return status === 'abandoned' || status === 'paused'
}
