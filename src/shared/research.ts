import type { ProjectRecord, ProposalAction, ResearchNode } from './types'

export const PROPOSAL_ACTIONS: ProposalAction[] = ['freeze', 'unfreeze', 'adopt', 'abandon', 'branch', 'revisit', 'review']

export const PROPOSAL_LABELS: Record<ProposalAction, { badge: string; applyLabel: string }> = {
  freeze: { badge: '建议冻结', applyLabel: '确认冻结' },
  unfreeze: { badge: '建议解冻', applyLabel: '确认解冻' },
  adopt: { badge: '建议采纳', applyLabel: '确认采纳' },
  abandon: { badge: '建议放弃', applyLabel: '确认放弃' },
  branch: { badge: '建议另起分支', applyLabel: '定位并分支' },
  revisit: { badge: '建议重新审视', applyLabel: '定位查看' },
  review: { badge: '需你判断', applyLabel: '标记已阅' }
}

export function proposalActionLabel(action: ProposalAction): { badge: string; applyLabel: string } {
  return PROPOSAL_LABELS[action] ?? { badge: '需你判断', applyLabel: '已知悉' }
}

export const isWork = (n: ResearchNode): boolean => n.type === 'experiment'
export const isDiscussion = (n: ResearchNode): boolean => n.type === 'discussion'
export const isIdea = (n: ResearchNode): boolean => !isWork(n) && !isDiscussion(n)
export const role = (n: ResearchNode): string =>
  isWork(n) ? 'Work' : isDiscussion(n) ? '讨论' : n.type === 'milestone' ? '里程碑' : 'Idea'

/** All Works directly or transitively owned by a specific Idea (sorted newest updated first). */
export function worksForIdea(p: ProjectRecord, ideaId: string): ResearchNode[] {
  return p.nodes
    .filter((n) => isWork(n) && owners(p, n).some((o) => o.id === ideaId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
}

export function nodeById(p: ProjectRecord, id: string): ResearchNode {
  const n = p.nodes.find((n) => n.id === id)
  if (!n) throw new Error(`找不到 ${p.id}/${id}，请用 list --project "${p.id}" 核对文件名与 YAML`)
  return n
}

/** First Idea on each parent path. Never cross a version boundary. */
export function owners(p: ProjectRecord, work: ResearchNode): ResearchNode[] {
  const seen = new Set<string>()
  const ideas: ResearchNode[] = []
  function walk(n: ResearchNode): void {
    if (seen.has(n.id)) return
    seen.add(n.id)
    if (isIdea(n)) ideas.push(n)
    else for (const id of n.parents) {
      const parent = p.nodes.find((x) => x.id === id)
      if (parent) walk(parent)
    }
  }
  walk(work)
  return ideas
}

export interface Receipt {
  key: string
  work: string
  versions: Record<string, string>
  body: string
  block: string
}

export function receipts(n: Pick<ResearchNode, 'body'>): Receipt[] {
  const matches = n.body.matchAll(/^<!-- ideas-result ([a-f0-9-]+\.[a-f0-9]+) (\S+) (\S+) -->\r?\n([\s\S]*?)^<!-- \/ideas-result -->/gm)
  return Array.from(matches, ([block, key, work, versions, body]) => {
    try {
      const map = JSON.parse(decodeURIComponent(versions))
      if (!map || typeof map !== 'object' || !Object.values(map).every((v) => typeof v === 'string')) return []
      return [{ key, work: decodeURIComponent(work), versions: map, body, block }]
    } catch {
      return []
    }
  }).flat()
}

export function pendingFor(p: ProjectRecord, idea: ResearchNode): Receipt[] {
  const checked = new Set(Array.isArray(idea.extra?.reviewedResults) ? idea.extra.reviewedResults : [])
  return p.nodes.filter(isWork).flatMap((n) => receipts(n)
    .filter((r) => r.work === n.id && Object.hasOwn(r.versions ?? {}, idea.id) && !checked.has(r.key)))
}

export function workState(n: ResearchNode): string {
  if (!isWork(n) || receipts(n).some((r) => r.work === n.id)) return ''
  if (n.metrics.length || n.failureReason || (typeof n.extra?.result === 'string' && n.extra.result.trim())) return ''
  return n.extra?.ideasWork ? '尚无执行记录，按未运行处理' : '未登记回传，执行情况见原文'
}

export function sourceOf(n: ResearchNode): string {
  return typeof n.extra?.sourcePath === 'string' ? n.extra.sourcePath : ''
}

export function imagePaths(n: ResearchNode): Record<string, string> {
  const map = n.extra?.sourceAssets
  return map && typeof map === 'object' ? map as Record<string, string> : {}
}
