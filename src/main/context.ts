import { isDiscussion, isIdea, isWork, nodeById, owners, pendingFor, receipts, role, sourceOf, workState } from '../shared/research'
import { dirname, isAbsolute, join } from 'node:path'
import { isDeadEnd, nodeStatusOption } from '../shared/status'
import { estimateTokens } from '../shared/tokens'
import type { BranchContext, PaperRecord, ProjectRecord, ResearchNode } from '../shared/types'

/** Relative image / link targets mean nothing to an LLM — make them absolute paths. */
export function absolutizeMarkdownPaths(body: string, baseDir: string): string {
  return body.replace(/(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (m, pre: string, target: string, post: string) => {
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
    const label = isDiscussion(node) ? role(node) : role(node) + ' / ' + status
    lines.push(`### ${idx + 1}. [${label}] ${node.title}`)
    const meta: string[] = [`ID: \`${node.id}\``]
    meta.push('REV ' + node.rev)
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
    for (const media of node.media) lines.push('- 附件：' + media.label + ' ' +
      (/^https?:/.test(media.path) ? media.path : join(project.dirPath, media.path)))
    if (isWork(node) && typeof node.extra?.result === 'string') lines.push('- 原记录结果：' + node.extra.result)
    const state = workState(node)
    if (state) lines.push('- ' + state)
    for (const r of receipts(node)) {
      if (current.length && !current.some((idea) => Object.hasOwn(r.versions, idea.id))) {
        lines.push('- 这次回传针对其他方案，仅作背景，不能作为本版验证。')
      }
      const versions = Object.entries(r.versions).map(([id, rev]) => id + '@' + rev +
        (nodeMap.get(id)?.rev !== rev ? '（现稿已有变化，需核对适用范围）' : ''))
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
    const mapped = body.replace(/(!?\[[^\]]*\]\()([^\s)]+)/g, (all, pre, path) => {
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
  const paused = sideBranches.filter((n) => n.status === 'paused')
  const deadEnds = sideBranches.filter((n) => isDeadEnd(n.status))
  if (paused.length) {
    lines.push('## 暂停的分支')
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
