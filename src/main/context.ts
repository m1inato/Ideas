import {
  isDiscussion,
  isIdea,
  isWork,
  nodeById,
  owners,
  pendingFor, localDay, decisionsFor, proposalsFor, nodeHistory, workResult,
  proposalActionLabel, proposalTopic, topicLabel, shortId,
  receipts,
  role,
  sourceOf,
  worksForIdea,
  workState
} from '../shared/research'
import { dirname, isAbsolute, join } from 'node:path'
import { isDeadEnd, nodeStatusOption } from '../shared/status'
import { estimateTokens } from '../shared/tokens'
import { replaceInProse } from '../shared/mdLiterals'
import { snapshotChanged, snapshotRevOf } from './revs'
import type { DecisionEntry, NodeProposal, BranchContext, PaperRecord, ProjectRecord, ResearchNode } from '../shared/types'

function opinion(p: NodeProposal, index?: number): string {
  return [
    p.id ? `[${p.id}]` : '',
    index === undefined ? '' : topicLabel(proposalTopic(p, index)),
    p.author || 'Agent',
    proposalActionLabel(p.action).badge + (p.title ? `「${p.title}」` : ''),
    p.summary,
    p.basis?.length ? '依据 ' + p.basis.join('、') : ''
  ].filter(Boolean).join(' · ')
}

function decisionLine(d: DecisionEntry, currentJudgment?: string): string {
  const proposals = (d.proposals ?? []).map((p, i) => (i === d.chosen ? '所选 ' : '原建议 ') + oneLine(opinion(p), 140))
  // The current judgment is printed in full above; repeating it here only reads as a duplicate.
  const judgment = d.judgment && (d.judgment === currentJudgment ? '（即当前判断）' : oneLine(d.judgment, 160))
  return [localDay(d.at), d.action, d.note, judgment, ...proposals].filter(Boolean).join(' · ')
}

/** Relative image / link targets mean nothing to an LLM — make them absolute paths. */
export function absolutizeMarkdownPaths(body: string, baseDir: string): string {
  return replaceInProse(body, /(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (m, pre, target, post) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(target) || isAbsolute(target)) return m
    try {
      return `${pre}${join(baseDir, decodeURIComponent(target))}${post}`
    } catch {
      return m
    }
  })
}

function metricsLine(node: ResearchNode): string | null {
  if (node.metrics.length === 0) return null
  return node.metrics.map((m) => `${m.key}: **${m.value}**${m.delta ? ` (${m.delta})` : ''}`).join(' · ')
}

function excerpt(text: string, max: number): string {
  const t = text.trim()
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t
}

/**
 * Markdown handed to an LLM: the lineage from the root to `targetNodeId`, the branches that were tried
 * and dropped along the way (so the model does not suggest them again), and the linked paper notes.
 */
export function compileBranchContext(project: ProjectRecord, targetNodeId: string, papers: PaperRecord[], inSnapshot: string[] = []): BranchContext {
  const nodeMap = new Map(project.nodes.map((n) => [n.id, n]))
  const paperMap = new Map(papers.map((p) => [p.id, p]))

  const visited = new Set<string>()
  const ordered: ResearchNode[] = []
  const visit = (id: string): void => {
    if (visited.has(id)) return
    const node = nodeMap.get(id)
    if (!node) return
    visited.add(id)
    for (const pid of node.parents) visit(pid)
    ordered.push(node)
  }
  visit(targetNodeId)
  if (ordered.length === 0) return { markdown: '', tokens: 0 }

  // Off-lineage dead ends that branch from the lineage (including attempts made after the target)
  const children = new Map<string, string[]>()
  for (const n of project.nodes) for (const p of n.parents) children.set(p, [...(children.get(p) ?? []), n.id])
  const reachable = new Set<string>()
  const stack = ordered.map((n) => n.id)
  while (stack.length > 0) {
    const cur = stack.pop()!
    for (const c of children.get(cur) ?? []) {
      if (reachable.has(c) || visited.has(c)) continue
      reachable.add(c)
      stack.push(c)
    }
  }
  const target = nodeById(project, targetNodeId)
  const current = owners(project, target)
  const activeIds = new Set(current.map((n) => n.id))
  const pending = current.flatMap((idea) => pendingFor(project, idea).map((r) => ({ ...r, idea: idea.id })))
  const triggerWorkIds = new Set(ordered.flatMap((n) => n.triggeredBy ?? []))
  const related = project.nodes.filter(
    (n) =>
      isWork(n) &&
      !visited.has(n.id) &&
      (owners(project, n).some((idea) => activeIds.has(idea.id)) ||
        pending.some((r) => r.work === n.id) ||
        triggerWorkIds.has(n.id))
  )
  const lines: string[] = []
  lines.push(`# 研究分支上下文：${project.title}`)
  if (project.coreIdea || project.description) lines.push(`> ${(project.coreIdea || project.description).replace(/\n+/g, ' ')}`)
  if (project.gitRepoPath) lines.push(`- 绑定代码仓：\`${project.gitRepoPath}\``)
  lines.push(`- 当前聚焦节点：\`${targetNodeId}\`（演进路径共 ${ordered.length} 个节点）`)
  lines.push('')
  lines.push('## 一、分支演进脉络（Root → Current）')
  lines.push('')

  const describe = (node: ResearchNode, idx: number): void => {
    const status = node.status === 'paused' ? '暂停' : node.status === 'promising' ? '有希望' : nodeStatusOption(node.status).label
    const frozenSuffix = node.frozen ? ' · 已冻结' : ''
    const label = isDiscussion(node) ? role(node) + frozenSuffix : role(node) + ' / ' + status + frozenSuffix
    lines.push(`### ${idx + 1}. [${label}] ${node.title}`)
    const meta: string[] = [`ID: \`${node.id}\``]
    meta.push('REV ' + node.rev)
    if (node.frozen) meta.push('已冻结（保留历史结论，默认不继续派生）')
    if (isIdea(node) && !activeIds.has(node.id)) meta.push('历史方案，仅作背景')
    if (node.extra?.derivedFrom) meta.push('派生方案，继承的观测属于原版，须单独验证')
    if (node.triggeredBy?.length) meta.push('催生自工作 ' + node.triggeredBy.join('、'))
    if (isWork(node)) meta.push('归属 ' + (owners(project, node).map((n) => n.id).join('、') || '未关联'))
    if (node.papers.length) meta.push('论文 ' + node.papers.join('、'))
    if (node.parents.length > 0) meta.push(`Parent: ${node.parents.map((p) => `\`${p}\``).join(', ')}`)
    if (node.gitBranch || node.gitCommit) {
      meta.push(`Git: \`${node.gitBranch || ''}${node.gitCommit ? `@${node.gitCommit.slice(0, 10)}` : ''}\``)
    }
    lines.push(`- ${meta.join(' | ')}`)
    const m = metricsLine(node)
    if (m) lines.push(`- 核心指标：${m}`)
    if (node.failureReason) {
      const reason = isDiscussion(node) ? '备注' : node.status === 'paused' ? '暂停原因' : isDeadEnd(node.status) ? '放弃原因' : '历史原因'
      lines.push(`- ${reason}：${node.failureReason}`)
    }
    const source = sourceOf(node)
    if (source) lines.push('- 原稿：' + source)
    if (Array.isArray(node.extra?.unresolved) && node.extra.unresolved.length)
      lines.push('- 待定位，未核验：' + node.extra.unresolved.join('、'))
    if (node.extra?.summary) lines.push('- 主张：' + node.extra.summary)
    if (node.judgment) {
      const stamp = node.judgmentAt ? `（${localDay(node.judgmentAt)}）` : ''
      lines.push(`- 当前判断${stamp}：${node.judgment}`)
    }
    proposalsFor(node).forEach((p, i) => lines.push('- 待研究者复核 ' + opinion(p, i)))
    for (const d of decisionsFor(node).slice(-4)) lines.push('- 历史记录 ' + decisionLine(d))
    for (const media of node.media) lines.push('- 附件：' + media.label + ' ' +
      (/^https?:/.test(media.path) ? media.path : join(project.dirPath, media.path)))
    if (isWork(node) && typeof node.extra?.result === 'string') lines.push('- 原记录结果：' + node.extra.result)
    const state = workState(node)
    if (state) lines.push('- ' + state)
    for (const r of receipts(node)) {
      if (current.length && !current.some((idea) => Object.hasOwn(r.versions, idea.id))) {
        lines.push('- 这次回传针对其他方案，仅作背景，不能作为本版验证。')
      }
      const versions = Object.entries(r.versions).map(([id, entry]) => {
        const now = nodeMap.get(id)
        return id + '@' + snapshotRevOf(entry) + (!now || snapshotChanged(entry, now) ? '（下发后方案已改，需核对适用范围）' : '')
      })
      lines.push('- 回传 ' + r.key + ' 针对 ' + versions.join('、') +
        (r.work !== node.id ? '，原工作 ' + r.work + '，仅作背景' : ''))
    }
    if (node.id === target.id) lines.push('\n' + BODY)
    else if (inSnapshot.includes(node.id)) lines.push('（见下发原稿）')
    else if (node.body.trim()) lines.push('\n' + render(node))
    lines.push('')
  }
  const BODY = '\u0000CURRENT_BODY\u0000'
  const render = (n: ResearchNode) => {
    const body = n.body.replace(/^<!-- \/?ideas-result\b.*?-->[ \t]*\r?$/gm, '')
    if (!sourceOf(n)) return absolutizeMarkdownPaths(body, project.dirPath)
    const mapped = replaceInProse(body, /(!?\[[^\]]*\]\()([^\s)]+)/g, (all, pre, path) => {
      let decoded = path
      try { decoded = decodeURIComponent(path) } catch { return all }
      const assets = n.extra?.sourceAssets
      if (assets && typeof assets === 'object' && Object.hasOwn(assets, decoded)) {
        const local = (assets as Record<string, unknown>)[decoded]
        if (typeof local === 'string') return pre + join(project.dirPath, local)
      }
      return path.startsWith('assets/img-') ? pre + join(project.dirPath, path) : all
    })
    return absolutizeMarkdownPaths(mapped, dirname(sourceOf(n)))
  }
  ordered.forEach(describe)
  if (related.length) {
    lines.push('## 本方案的工作与证据（执行情况与科研判断分开）')
    related.forEach(describe)
  }
  if (pending.length) {
    lines.push('## 已归入工作，待复核 Idea 的判断与下一步')
    for (const r of pending) lines.push('- ' + r.idea + ' ← ' + r.work + '，复核标识 ' + r.key)
  }
  const sideBranches = project.nodes
    .filter((n) => reachable.has(n.id) && !isDiscussion(n) && !related.includes(n))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const paused = sideBranches.filter((n) => n.status === 'paused' || (n.frozen && !isDeadEnd(n.status)))
  const deadEnds = sideBranches.filter((n) => isDeadEnd(n.status))
  if (paused.length) {
    lines.push('## 已冻结 / 暂停的分支（默认不继续派生）')
    paused.forEach(describe)
  }
  let section = 2
  const numerals = ['一', '二', '三', '四']
  if (deadEnds.length > 0) {
    lines.push(`## ${numerals[section - 1]}、已尝试但放弃的分支（请勿重复建议）`)
    lines.push('')
    for (const n of deadEnds) {
      const parentTitles = n.parents.map((p) => nodeMap.get(p)?.title ?? p).join('、')
      lines.push(`### ✗ ${n.title}（${nodeStatusOption(n.status).label}${parentTitles ? `，分叉自「${parentTitles}」` : ''}）`)
      lines.push('- ID ' + n.id)
      const m = metricsLine(n)
      if (m) lines.push(`- 指标：${m}`)
      if (n.failureReason) lines.push(`- 放弃原因：${n.failureReason}`)
      if (n.body.trim()) {
        lines.push('')
        lines.push(excerpt(absolutizeMarkdownPaths(n.body, project.dirPath), 600))
      }
      lines.push('')
    }
    section++
  }

  const referenced = new Set<string>()
  for (const n of [...ordered, ...related]) for (const pid of n.papers) referenced.add(pid)
  for (const id of referenced) if (!paperMap.has(id)) lines.push('- 论文待定位：' + id)
  const paperNotes = Array.from(referenced)
    .map((pid) => paperMap.get(pid))
    .filter((p): p is PaperRecord => Boolean(p))
  if (paperNotes.length > 0) {
    lines.push(`## ${numerals[section - 1]}、本分支关联论文与 Idea 摘要`)
    lines.push('')
    for (const p of paperNotes) {
      lines.push(`### ${p.title}${p.titleZh ? `（${p.titleZh}）` : ''}`)
      const pMeta = [p.id, p.venue, p.year, p.arxiv ? `arXiv:${p.arxiv}` : ''].filter(Boolean).join(' · ')
      if (pMeta) lines.push(`- 来源：${pMeta}`)
      if (p.idea.coreProblem) lines.push(`- **Core Problem**：${p.idea.coreProblem}`)
      if (p.idea.keyMechanism) lines.push(`- **Key Mechanism**：${p.idea.keyMechanism}`)
      if (p.idea.limitations) lines.push(`- **Limitations / Gaps**：${p.idea.limitations}`)
      if (p.idea.reusableComponents) lines.push(`- **Reusable Components**：${p.idea.reusableComponents}`)
      if (!p.idea.keyMechanism && p.abstract) lines.push('- 摘要：' + p.abstract)
      if (p.hasShioriSummary && p.shioriDir) lines.push('- Shiori：' + join(p.shioriDir, 'summary.md'))
      if (p.notesBody) {
        lines.push('')
        lines.push(p.notesBody)
      }
      lines.push('')
    }
  }

  const attachedSet = new Set([...ordered, ...related].map((n) => n.id))
  const discussions = project.nodes.filter(
    (n) => isDiscussion(n) && !visited.has(n.id) && n.parents.some((pid) => attachedSet.has(pid))
  )
  if (discussions.length > 0) {
    lines.push('## 关联讨论记录')
    lines.push('')
    discussions.forEach(describe)
  }
  const omitted = project.nodes.filter(
    (n) => !visited.has(n.id) && !related.includes(n) && !paused.includes(n) && !deadEnds.includes(n) && !discussions.includes(n)
  )
  if (omitted.length) lines.push('其他分支（按需读取 ID）：' + omitted.map((n) => n.id).join('、'))
  const template = lines.join('\n').trim() + '\n'
  const markdown = template.replace(BODY, () => render(target))
  return { markdown, related: template.replace(BODY, inSnapshot.length ? '（见下发原稿）' : '（正文见 body）'), pending: pending.map((r) => r.key), tokens: estimateTokens(markdown) }
}

export interface BriefDrillDownItem {
  id: string
  role: string
  title: string
  frozen?: boolean
  tokens: number
}

export interface BriefContext {
  markdown: string
  pending: string[]
  drillDown: BriefDrillDownItem[]
  tokens: number
}

function statusBadge(n: ResearchNode): string {
  const s = n.status === 'paused' ? '暂停' : n.status === 'promising' ? '有希望' : nodeStatusOption(n.status).label
  const parts = isDiscussion(n) ? [role(n)] : [role(n), s]
  if (n.frozen) parts.push('已冻结')
  return parts.join(' / ')
}

function oneLine(s: string | undefined, max = 180): string {
  if (!s) return ''
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean
}

/**
 * Layered, low-token research briefing for an Agent taking over a node.
 * Highlights current judgment, Work conclusions, historical trade-offs (abandoned/frozen),
 * unresolved Discussions, and a drill-down index so full bodies are fetched only on demand.
 */
export function compileBriefContext(
  project: ProjectRecord,
  targetNodeId: string,
  papers: PaperRecord[],
  options: { handoff?: boolean } = {}
): BriefContext {
  // In a handoff the reader is an executor on another machine: no review queue, no local paths, no CLI hints.
  const forHandoff = Boolean(options.handoff)
  const nodeMap = new Map(project.nodes.map((n) => [n.id, n]))
  const paperMap = new Map(papers.map((p) => [p.id, p]))
  const target = nodeMap.get(targetNodeId)
  if (!target) return { markdown: '', pending: [], drillDown: [], tokens: 0 }

  // Walk lineage (root -> target)
  const visited = new Set<string>()
  const lineage: ResearchNode[] = []
  const walk = (id: string): void => {
    if (visited.has(id)) return
    const n = nodeMap.get(id)
    if (!n) return
    visited.add(id)
    for (const pid of n.parents) walk(pid)
    lineage.push(n)
  }
  walk(targetNodeId)

  const currentIdeas = owners(project, target)
  const activeIdeaIds = new Set(currentIdeas.map((n) => n.id))
  const pending = currentIdeas.flatMap((idea) => pendingFor(project, idea).map((r) => ({ ...r, idea: idea.id })))
  const triggerIds = new Set(lineage.flatMap((n) => n.triggeredBy ?? []))

  // Works attached to the active Idea(s) or triggering them
  const ownedWorksMap = new Map<string, ResearchNode>()
  for (const idea of currentIdeas) {
    for (const w of worksForIdea(project, idea.id)) ownedWorksMap.set(w.id, w)
  }
  for (const tid of triggerIds) {
    const w = nodeMap.get(tid)
    if (w && isWork(w)) ownedWorksMap.set(w.id, w)
  }
  const allRelatedWorks = Array.from(ownedWorksMap.values())

  // Reachable side branches from lineage for historical trade-offs
  const children = new Map<string, string[]>()
  for (const n of project.nodes) for (const p of n.parents) children.set(p, [...(children.get(p) ?? []), n.id])
  const reachable = new Set<string>()
  const stack = lineage.map((n) => n.id)
  while (stack.length > 0) {
    const cur = stack.pop()!
    for (const c of children.get(cur) ?? []) {
      if (reachable.has(c) || visited.has(c)) continue
      reachable.add(c)
      stack.push(c)
    }
  }

  const lines: string[] = []
  lines.push(`# ${forHandoff ? '背景摘要' : '研究简报'}：${project.title}`)
  if (project.coreIdea || project.description) lines.push(`> ${oneLine(project.coreIdea || project.description, 220)}`)
  if (project.gitRepoPath && !forHandoff) lines.push(`- 绑定代码仓：\`${project.gitRepoPath}\``)
  lines.push(`- 当前聚焦：\`${target.id}\` [${statusBadge(target)}] ${target.title}${forHandoff ? '' : `（REV \`${target.rev}\`）`}`)
  if (target.frozen) lines.push('- **该节点已冻结**：保留历史结论，默认不围绕它继续派生工作，除非研究者要求解冻。')
  const targetSummary = typeof target.extra?.summary === 'string' ? target.extra.summary.trim() : ''
  if (targetSummary) lines.push(`- 核心主张：${oneLine(targetSummary, 240)}`)
  else if (target.body.trim()) lines.push(`- 正文摘录：${oneLine(target.body, 220)}`)
  if (isWork(target) && workResult(target)) {
    lines.push(`- 已有结果：${oneLine(workResult(target), 240)}`)
  }
  const targetMetrics = metricsLine(target)
  if (targetMetrics) lines.push(`- 核心指标：${targetMetrics}`)
  if (target.failureReason) lines.push(`- 原因记录：${oneLine(target.failureReason, 220)}`)
  lines.push('')

  // Current Judgment & Pending Proposal (check target first, then owning Ideas)
  const related = Array.from(new Set([target, ...lineage, ...currentIdeas, ...allRelatedWorks]))
  const judgmentHolders = related.filter((n) => n.judgment || (!forHandoff && n.proposal))
  if (judgmentHolders.length > 0) {
    lines.push(forHandoff ? '## 当前判断' : '## 当前判断与待复核建议')
    for (const h of judgmentHolders) {
      const prefix = h.id === target.id ? '' : `[\`${h.id}\` ${h.title}] `
      if (h.judgment) {
        const stamp = h.judgmentAt ? `（${localDay(h.judgmentAt)}）` : ''
        lines.push(`- ${prefix}当前判断${stamp}：${h.judgment}`)
      }
      if (!forHandoff) proposalsFor(h).forEach((p, i) => lines.push('- ' + prefix + '**待研究者拍板** ' + opinion(p, i)))
    }
    lines.push('')
  }

  const history = forHandoff ? [] : nodeHistory(related)
  const recent = history.filter(({ node }) => node === target).slice(0, 3)
  for (const item of history) {
    if (recent.length === 6) break
    if (!recent.includes(item)) recent.push(item)
  }
  recent.sort((a, b) => b.entry.at.localeCompare(a.entry.at))
  if (recent.length) {
    lines.push('## 最近判断与决定（完整记录见单卡 read）')
    for (const { node, entry } of recent) lines.push('- [' + node.id + '] ' + decisionLine(entry, node.judgment))
    lines.push('')
  }

  // Upstream Idea evolution path (concise 1-line per ancestor)
  const ancestors = lineage.filter((n) => n.id !== target.id)
  if (ancestors.length > 0) {
    lines.push('## 上游演进路径')
    for (const anc of ancestors) {
      const sum = typeof anc.extra?.summary === 'string' ? anc.extra.summary.trim() : ''
      const note = sum ? ` — ${oneLine(sum, 140)}` : anc.judgment ? ` — ${oneLine(anc.judgment, 140)}` : ''
      lines.push(`- [\`${anc.id}\` · ${statusBadge(anc)}] ${anc.title}${note}`)
    }
    lines.push('')
  }

  // Active / Adopted Works in dependency order: each Work under its first upstream Work, siblings by number
  const workIds = new Set(allRelatedWorks.map((w) => w.id))
  const below = new Map<string, ResearchNode[]>()
  const tops: ResearchNode[] = []
  for (const w of allRelatedWorks) {
    const up = w.parents.find((id) => workIds.has(id))
    if (up) below.set(up, [...(below.get(up) ?? []), w])
    else tops.push(w)
  }
  const byNumber = (a: ResearchNode, b: ResearchNode) => a.id.localeCompare(b.id, undefined, { numeric: true })
  const workTree: { w: ResearchNode; depth: number }[] = []
  const placed = new Set<string>()
  const place = (w: ResearchNode, depth: number): void => {
    if (placed.has(w.id)) return
    placed.add(w.id)
    workTree.push({ w, depth })
    for (const c of (below.get(w.id) ?? []).sort(byNumber)) place(c, depth + 1)
  }
  tops.sort(byNumber).forEach((w) => place(w, 0))
  allRelatedWorks.forEach((w) => place(w, 0))
  const activeWorks = workTree.filter(({ w }) => !w.frozen && !isDeadEnd(w.status) && w.status !== 'paused')
  if (activeWorks.length > 0) {
    lines.push('## 已有认识与工作进展（按依赖缩进）')
    for (const { w, depth } of activeWorks) {
      const resText = workResult(w)
      const sumText = typeof w.extra?.summary === 'string' && w.extra.summary.trim() ? w.extra.summary.trim() : ''
      const m = metricsLine(w)
      const st = workState(w)
      const extraUps = w.parents.filter((id) => workIds.has(id)).slice(1)
      const tags = [
        w.id === target.id && forHandoff ? '本任务' : '',
        triggerIds.has(w.id) ? '催生 ' + lineage.filter((n) => n.triggeredBy?.includes(w.id)).map((n) => shortId(n.id)).join('、') : '',
        extraUps.length ? '另依赖 ' + extraUps.map(shortId).join('、') : ''
      ].filter(Boolean)
      const bits = [resText ? oneLine(resText, 180) : sumText ? oneLine(sumText, 150) : '', m ? `指标 ${m}` : '', st].filter(Boolean)
      lines.push(`${'  '.repeat(depth)}- [\`${w.id}\` · ${statusBadge(w)}] ${w.title}${tags.length ? `（${tags.join('；')}）` : ''}${bits.length ? ` — ${bits.join(' | ')}` : ''}`)
    }
    lines.push('')
  }

  // Historical trade-offs: abandoned + frozen + paused branches/works
  const tradeOffCandidates = new Map<string, ResearchNode>()
  for (const w of allRelatedWorks) {
    if (w.frozen || isDeadEnd(w.status) || w.status === 'paused') tradeOffCandidates.set(w.id, w)
  }
  for (const n of project.nodes) {
    if (reachable.has(n.id) && !isDiscussion(n) && (n.frozen || isDeadEnd(n.status) || n.status === 'paused')) {
      tradeOffCandidates.set(n.id, n)
    }
  }
  const tradeOffs = Array.from(tradeOffCandidates.values())
  if (tradeOffs.length > 0) {
    lines.push('## 历史取舍（已放弃 / 已冻结，默认不重复推进）')
    for (const n of tradeOffs) {
      const m = metricsLine(n)
      const reason = n.failureReason
        ? oneLine(n.failureReason, 180)
        : workResult(n)
          ? oneLine(workResult(n), 160)
          : n.frozen
            ? '研究者手动冻结，暂不推进'
            : ''
      const bits = [reason, m ? `指标 ${m}` : ''].filter(Boolean)
      lines.push(`- [\`${n.id}\` · ${statusBadge(n)}] ${n.title}${bits.length ? ` — ${bits.join(' | ')}` : ''}`)
    }
    lines.push('')
  }

  // Unresolved Discussions
  const scopeIds = new Set([...lineage.map((n) => n.id), ...allRelatedWorks.map((n) => n.id)])
  const discussions = project.nodes.filter(
    (n) => isDiscussion(n) && n.id !== target.id && n.parents.some((pid) => scopeIds.has(pid))
  )
  if (discussions.length > 0) {
    lines.push('## 未决分歧与讨论')
    for (const d of discussions) {
      const sum = typeof d.extra?.summary === 'string' && d.extra.summary.trim() ? d.extra.summary.trim() : d.body
      lines.push(`- [\`${d.id}\` · ${statusBadge(d)}] ${d.title}${sum.trim() ? ` — ${oneLine(sum, 160)}` : ''}`)
    }
    lines.push('')
  }

  // Referenced Papers (concise mechanism & limitations)
  const paperIds = new Set<string>()
  for (const n of [...lineage, ...allRelatedWorks]) for (const pid of n.papers) paperIds.add(pid)
  const linkedPapers = Array.from(paperIds).map((pid) => ({ pid, rec: paperMap.get(pid) }))
  if (linkedPapers.length > 0) {
    lines.push('## 关联论文（精简）')
    for (const { pid, rec } of linkedPapers) {
      if (!rec) {
        lines.push(`- \`${pid}\`（论文待定位）`)
        continue
      }
      const title = rec.titleZh ? `${rec.titleZh} (${rec.title})` : rec.title
      const bits = [
        [rec.venue, rec.year].filter(Boolean).join(' '),
        rec.idea.keyMechanism ? `机制：${oneLine(rec.idea.keyMechanism, 120)}` : '',
        rec.idea.limitations ? `局限：${oneLine(rec.idea.limitations, 120)}` : ''
      ].filter(Boolean)
      lines.push(`- [\`${rec.id}\`] ${title}${bits.length ? ` — ${bits.join('；')}` : ''}`)
    }
    lines.push('')
  }

  // Pending server receipts waiting for Agent analysis
  if (pending.length > 0 && !forHandoff) {
    lines.push('## 待 Agent 分析的服务器回传')
    for (const r of pending) {
      const idea = nodeMap.get(r.idea)
      const drift = idea && r.versions[r.idea] !== undefined && snapshotChanged(r.versions[r.idea], idea) ? '，下发后方案已改，需核对适用范围' : ''
      lines.push(`- Idea \`${r.idea}\` ← Work \`${r.work}\`（复核键 \`${r.key}\`${drift}）`)
    }
    lines.push('')
  }

  // Drill-down index (exact commands to fetch full bodies on demand)
  const drillNodes = new Map<string, ResearchNode>()
  drillNodes.set(target.id, target)
  for (const n of [...ancestors, ...workTree.map(({ w }) => w), ...discussions, ...tradeOffs]) drillNodes.set(n.id, n)
  const drillDown: BriefDrillDownItem[] = Array.from(drillNodes.values()).map((n) => ({
    id: n.id,
    role: role(n),
    title: n.title,
    ...(n.frozen ? { frozen: true } : {}),
    tokens: estimateTokens(n.body)
  }))
  if (!forHandoff) {
    lines.push('## 按需深读（需要全文、公式推导或完整日志时再读取单卡）')
    const unique = (id: string) => project.nodes.filter((n) => shortId(n.id) === shortId(id)).length === 1
    for (const item of drillDown) {
      const ref = unique(item.id) ? shortId(item.id) : item.id
      lines.push(`- \`ideas read ${project.id}/${ref} --json\` · [${item.role}${item.frozen ? '/已冻结' : ''}] ${item.title}（正文约 ${item.tokens} tokens）`)
    }
    const otherIdeas = project.nodes.filter((n) => !drillNodes.has(n.id) && !activeIdeaIds.has(n.id))
    if (otherIdeas.length > 0) {
      lines.push(`- 课题内其他节点：${otherIdeas.map((n) => `\`${n.id}\``).join('、')}`)
    }
  }

  const markdown = lines.join('\n').trim() + '\n'
  return {
    markdown,
    pending: pending.map((r) => r.key),
    drillDown,
    tokens: estimateTokens(markdown)
  }
}
