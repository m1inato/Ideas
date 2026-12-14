import type { NodeProposal, DecisionEntry, ProjectRecord, ProposalAction, ResearchNode } from './types'
import { proseMatches } from './mdLiterals'

// Keep the ISO instant on disk, but show the calendar day of the local research session.
export function localDay(iso: string): string {
  if (!iso || iso.length <= 10) return iso || ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

export const PROPOSAL_ACTIONS: ProposalAction[] = ['freeze', 'unfreeze', 'adopt', 'abandon', 'keep', 'branch', 'revisit', 'review']
/** Actions about this node's own fate; by default they compete in one 'route' decision. */
export const ROUTE_ACTIONS: ProposalAction[] = ['freeze', 'unfreeze', 'adopt', 'abandon', 'keep']

export const PROPOSAL_LABELS: Record<ProposalAction, { badge: string; applyLabel: string }> = {
  freeze: { badge: '建议冻结', applyLabel: '确认冻结' },
  unfreeze: { badge: '建议解冻', applyLabel: '确认解冻' },
  adopt: { badge: '建议采纳', applyLabel: '确认采纳' },
  abandon: { badge: '建议放弃', applyLabel: '确认放弃' },
  keep: { badge: '建议维持原状', applyLabel: '确认维持' },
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
/** "n07-long-slug" → "n07" for inline annotations (the CLI accepts both). */
export const shortId = (id: string): string => /^n\d+(?=-|$)/.exec(id)?.[0] ?? id

/** Stable, language-independent role for machine output (CLI JSON). */
export const roleKey = (n: ResearchNode): 'Idea' | 'Work' | 'Discussion' | 'Milestone' =>
  isWork(n) ? 'Work' : isDiscussion(n) ? 'Discussion' : n.type === 'milestone' ? 'Milestone' : 'Idea'

const str = (v: unknown) => (typeof v === 'string' ? v : '')
/**
 * Everything a writer reasons about, without the review queue (proposals, decision log, reviewed
 * receipts) and timestamps. Two versions with the same key differ only in that queue.
 */
export function contentKey(n: Pick<ResearchNode, 'title' | 'type' | 'status' | 'frozen' | 'judgment' | 'body' | 'metrics' | 'parents' |
  'triggeredBy' | 'papers' | 'failureReason' | 'media' | 'gitBranch' | 'gitCommit'> & { extra?: Record<string, unknown> }): string {
  return JSON.stringify([
    n.title, n.type, n.status, Boolean(n.frozen), n.judgment ?? '', n.body, str(n.extra?.summary), str(n.extra?.result),
    n.metrics, n.parents, n.triggeredBy ?? [], n.papers, n.failureReason ?? '', n.media, n.gitBranch ?? '', n.gitCommit ?? ''
  ])
}

/** Agents often restate the label the brief already prints ("当前判断（日期）："). Keep only the judgment. */
export function cleanJudgment(text: string): string {
  return text.trim().replace(/^(?:[*_]{0,2})(?:当前判断|当前认识|Current judgment)(?:\s*[（(][^）)\n]{0,24}[）)])?(?:[*_]{0,2})\s*[:：]\s*(?:[*_]{2}\s*)?/i, '').trim()
}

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
  return '最新回传 · ' + (receiptSummary(last.body) || '查看原文')
}

/** List items read as one sentence: "；" between items unless a line already ends a clause. */
const joinLines = (lines: string[]) => lines.reduce((acc, l) => !acc ? l : acc + (/[。；;！？!?：:]$/.test(acc) ? '' : '；') + l, '')
const plain = (line: string) => line.replace(/\*\*|__|`/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim()

/**
 * One-paragraph gist of a server report: its title when it states the finding, then the first prose
 * block (a list introduced by "…：" keeps its items). Tables, code and later sections are skipped;
 * the cut falls on a sentence boundary and is marked with "…".
 */
export function receiptSummary(body: string, max = 280): string {
  const lines = body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
  const title = plain(lines.find((l) => /^#\s+\S/.test(l))?.replace(/^#\s+/, '') ?? '')
  const block: string[] = []
  let fence = false
  for (const raw of lines) {
    const line = raw.trim()
    if (/^(```|~~~)/.test(line)) { fence = !fence; continue }
    if (fence) continue
    const skip = !line || /^#/.test(line) || /^\|/.test(line) || /^[-*_]{3,}$/.test(line) || /^!\[/.test(line)
    if (skip) {
      if (block.length && !/[:：]$/.test(block.at(-1)!)) break
      continue
    }
    block.push(plain(line))
    if (joinLines(block).length >= max) break
  }
  const prose = joinLines(block)
  const text = title.length >= 10 ? (prose ? title + '。' + prose : title) : prose || title
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const stop = Math.max(...['。', '；', ';', '！', '？'].map((p) => cut.lastIndexOf(p)))
  return (stop >= max * 0.5 ? cut.slice(0, stop + 1) : cut.trimEnd()) + '…'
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
 * - Lifecycle actions (`freeze`/`unfreeze`/`adopt`/`abandon`/`keep`) default to `'route'` so competing
 *   recommendations on this node's fate stay together.
 * - Independent explorations (`branch`/`revisit`/`review`) default to their own independent topic
 *   so resolving `'route'` never discards a sibling `'branch'` proposal.
 */
export function proposalTopic(p: NodeProposal, index = 0): string {
  if (p.topic?.trim()) return p.topic.trim()
  if (ROUTE_ACTIONS.includes(p.action)) return 'route'
  return p.id ? `${p.action}:${p.id}` : `${p.action}:${index + 1}`
}

/** Human label of a decision group: "路线决定", "另起分支", or the agents' own topic. */
export function topicLabel(topic: string): string {
  if (topic === 'route') return '路线决定'
  const auto = /^(branch|revisit|review|keep):/.exec(topic)?.[1]
  if (auto) return auto === 'branch' ? '另起分支' : auto === 'revisit' ? '重新审视' : auto === 'keep' ? '维持原状' : '需你判断'
  return topic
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

/** Markdown link or reference definition: [, image, <angled>, inline, ref] — shared with the importer. */
export const MD_LINK = /(!?)\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))|^\s*\[[^\]]+\]:\s*(\S+)/gm

/**
 * Unresolved links recorded at import that still occur as links in the prose. Older imports also
 * recorded bracket pairs inside formulas, e.g. `[\Phi](s',m',o')`; those are not links.
 */
export function unresolvedLinks(n: Pick<ResearchNode, 'body' | 'extra'>): string[] {
  const stored = Array.isArray(n.extra?.unresolved) ? n.extra.unresolved.filter((x): x is string => typeof x === 'string') : []
  if (!stored.length) return []
  const live = new Set(proseMatches(n.body, MD_LINK).map((m) => m[2] || m[3] || m[4]))
  return stored.filter((href) => live.has(href))
}

export function sourceOf(n: ResearchNode): string {
  return typeof n.extra?.sourcePath === 'string' ? n.extra.sourcePath : ''
}

export function imagePaths(n: ResearchNode): Record<string, string> {
  const map = n.extra?.sourceAssets
  return map && typeof map === 'object' ? map as Record<string, string> : {}
}
