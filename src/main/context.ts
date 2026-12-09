import { isAbsolute, join } from 'node:path'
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
export function compileBranchContext(project: ProjectRecord, targetNodeId: string, papers: PaperRecord[]): BranchContext {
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
  const deadEnds = project.nodes
    .filter((n) => reachable.has(n.id) && isDeadEnd(n.status))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  const lines: string[] = []
  lines.push(`# 研究分支上下文：${project.title}`)
  if (project.coreIdea || project.description) lines.push(`> ${(project.coreIdea || project.description).replace(/\n+/g, ' ')}`)
  if (project.gitRepoPath) lines.push(`- 绑定代码仓：\`${project.gitRepoPath}\``)
  lines.push(`- 当前聚焦节点：\`${targetNodeId}\`（演进路径共 ${ordered.length} 个节点）`)
  lines.push('')
  lines.push('## 一、分支演进脉络（Root → Current）')
  lines.push('')

  ordered.forEach((node, idx) => {
    lines.push(`### ${idx + 1}. [${node.type.toUpperCase()} / ${nodeStatusOption(node.status).label}] ${node.title}`)
    const meta: string[] = [`ID: \`${node.id}\``]
    if (node.parents.length > 0) meta.push(`Parent: ${node.parents.map((p) => `\`${p}\``).join(', ')}`)
    if (node.gitBranch || node.gitCommit) {
      meta.push(`Git: \`${node.gitBranch || ''}${node.gitCommit ? `@${node.gitCommit.slice(0, 10)}` : ''}\``)
    }
    if (node.wandbUrl) meta.push(`Run: ${node.wandbUrl}`)
    lines.push(`- ${meta.join(' | ')}`)
    const m = metricsLine(node)
    if (m) lines.push(`- 核心指标：${m}`)
    if (node.failureReason) lines.push(`- 放弃/失败原因：${node.failureReason}`)
    if (node.body.trim()) {
      lines.push('')
      lines.push(absolutizeMarkdownPaths(node.body.trim(), project.dirPath))
    }
    lines.push('')
  })

  let section = 2
  const numerals = ['一', '二', '三', '四']
  if (deadEnds.length > 0) {
    lines.push(`## ${numerals[section - 1]}、已尝试但放弃的分支（请勿重复建议）`)
    lines.push('')
    for (const n of deadEnds) {
      const parentTitles = n.parents.map((p) => nodeMap.get(p)?.title ?? p).join('、')
      lines.push(`### ✗ ${n.title}（${nodeStatusOption(n.status).label}${parentTitles ? `，分叉自「${parentTitles}」` : ''}）`)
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
  for (const n of ordered) for (const pid of n.papers) referenced.add(pid)
  for (const pid of project.papers) referenced.add(pid)
  const paperNotes = Array.from(referenced)
    .map((pid) => paperMap.get(pid))
    .filter((p): p is PaperRecord => Boolean(p))
  if (paperNotes.length > 0) {
    lines.push(`## ${numerals[section - 1]}、本分支关联论文与 Idea 摘要`)
    lines.push('')
    for (const p of paperNotes) {
      lines.push(`### ${p.title}${p.titleZh ? `（${p.titleZh}）` : ''}`)
      const pMeta = [p.venue, p.year, p.arxiv ? `arXiv:${p.arxiv}` : ''].filter(Boolean).join(' · ')
      if (pMeta) lines.push(`- 来源：${pMeta}`)
      if (p.idea.coreProblem) lines.push(`- **Core Problem**：${p.idea.coreProblem}`)
      if (p.idea.keyMechanism) lines.push(`- **Key Mechanism**：${p.idea.keyMechanism}`)
      if (p.idea.limitations) lines.push(`- **Limitations / Gaps**：${p.idea.limitations}`)
      if (p.idea.reusableComponents) lines.push(`- **Reusable Components**：${p.idea.reusableComponents}`)
      if (p.notesBody) {
        lines.push('')
        lines.push(p.notesBody)
      }
      lines.push('')
    }
  }

  const markdown = `${lines.join('\n').trim()}\n`
  return { markdown, tokens: estimateTokens(markdown) }
}
