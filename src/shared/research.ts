import type { NodeProposal, DecisionEntry, ProjectRecord, ProposalAction, ResearchNode } from './types'

// Keep the ISO instant on disk, but show the calendar day of the local research session.
export function localDay(iso: string): string {
  if (!iso || iso.length <= 10) return iso || ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

export const PROPOSAL_ACTIONS: ProposalAction[] = ['freeze', 'unfreeze', 'adopt', 'abandon', 'branch', 'revisit', 'review']

export const PROPOSAL_LABELS: Record<ProposalAction, { badge: string; applyLabel: string }> = {
  freeze: { badge: '建议冻结', applyLabel: '确认冻结' },
  unfreeze: { badge: '建议解冻', applyLabel: '确认解冻' },
  adopt: { badge: '建议采纳', applyLabel: '确认采纳' },
  abandon: { badge: '建议放弃', applyLabel: '确认放弃' },
  branch: { badge: '建议另起分支', applyLabel: '新建分支' },
  revisit: { badge: '建议重新审视', applyLabel: '标记已阅' },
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

/** All Works directly or transitively owned by a specific Idea (sorted by progress). */
export function worksForIdea(p: ProjectRecord, ideaId: string): ResearchNode[] {
  return p.nodes
    .filter((n) => isWork(n) && owners(p, n).some((o) => o.id === ideaId))
    .sort((a, b) => progressAt(b).localeCompare(progressAt(a)) || b.id.localeCompare(a.id))
}

export function progressAt(n: ResearchNode): string {
  return typeof n.extra?.progressAt === 'string' ? n.extra.progressAt : n.updatedAt
}

export function workResult(n: ResearchNode): string {
  const last = isWork(n) ? receipts(n).filter((r) => r.work === n.id).at(-1) : undefined
  const result = typeof n.extra?.result === 'string' ? n.extra.result.trim() : ''
  if (!last || (n.extra?.resultReceipt === last.key && result)) return result
  const text = last.body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
    .map((line) => line.trim()).find((line) => line && !/^#|^```|^---/.test(line))
  return '最新回传 · ' + (text?.slice(0, 260) || '查看原文')
}

function validOpinion(p: NodeProposal): boolean {
  return !!p && PROPOSAL_ACTIONS.includes(p.action) && typeof p.summary === 'string'
    && typeof p.createdAt === 'string'
    && (p.author === undefined || typeof p.author === 'string')
    && (p.id === undefined || typeof p.id === 'string')
    && (p.topic === undefined || typeof p.topic === 'string')
    && (p.title === undefined || typeof p.title === 'string')
    && (!p.basis || (Array.isArray(p.basis) && p.basis.every((id) => typeof id === 'string')))
}

export function proposalsFor(n: ResearchNode): NodeProposal[] {
  if (!n.proposal) return []
  const others = Array.isArray(n.extra?.otherProposals) ? n.extra.otherProposals : []
  return [n.proposal, ...others.filter(validOpinion)]
}

/**
 * Decision group key for a proposal:
 * - Explicit `topic` groups multi-model opinions debating the same question.
 * - Lifecycle actions (`freeze`/`unfreeze`/`adopt`/`abandon`) default to `'route'` so competing
 *   recommendations on this node's fate stay together.
 * - Independent explorations (`branch`/`revisit`/`review`) default to their own independent topic
 *   so resolving `'route'` never discards a sibling `'branch'` proposal.
 */
export function proposalTopic(p: NodeProposal, index = 0): string {
  if (p.topic?.trim()) return p.topic.trim()
  if (['freeze', 'unfreeze', 'adopt', 'abandon'].includes(p.action)) return 'route'
  return p.id ? `${p.action}:${p.id}` : `${p.action}:${index + 1}`
}

export interface ProposalGroup {
  topic: string
  items: { proposal: NodeProposal; index: number }[]
}

export function proposalGroups(n: ResearchNode): ProposalGroup[] {
  const all = proposalsFor(n)
  const map = new Map<string, ProposalGroup>()
  all.forEach((proposal, index) => {
    const topic = proposalTopic(proposal, index)
    const existing = map.get(topic)
    if (existing) existing.items.push({ proposal, index })
    else map.set(topic, { topic, items: [{ proposal, index }] })
  })
  return Array.from(map.values())
}

export function deriveBranchTitle(p: NodeProposal): string {
  if (p.title?.trim()) return p.title.trim()
  const cleaned = p.summary
    .replace(/^(?:建议|推荐)?(?:独立研究|另起分支(?:研究)?|单独探索|新建分支(?:研究)?)/, '')
    .split(/[。！？；\n]/)[0]
    .replace(/^[:：，,\s]+/, '')
    .trim()
  return (cleaned || '新派生方案').slice(0, 32)
}

export function decisionsFor(n: ResearchNode): DecisionEntry[] {
  const log = n.extra?.decisions
  return Array.isArray(log) ? log.filter((d) => d && typeof d.at === 'string' && typeof d.action === 'string'
    && [d.note, d.previousJudgment, d.judgment].every((x) => x === undefined || typeof x === 'string')
    && (d.proposals === undefined || (Array.isArray(d.proposals) && d.proposals.every(validOpinion)))) : []
}

export function nodeHistory(nodes: ResearchNode[]) {
  return nodes.flatMap((node) => decisionsFor(node).map((entry) => ({ node, entry })))
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at))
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
