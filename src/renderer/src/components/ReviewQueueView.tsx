import React, { useMemo } from 'react'
import { ArrowUpRight, Check, CheckCircle2, ClipboardCopy, Inbox, Snowflake, X } from 'lucide-react'
import { isIdea, pendingFor, proposalActionLabel, role } from '../../../shared/research'
import type { ProjectRecord, ResearchNode } from '../../../shared/types'

interface ReviewQueueViewProps {
  projects: ProjectRecord[]
  query: string
  onOpenNode: (projectId: string, nodeId: string, openEditor?: boolean) => void
  onResolveProposal: (projectId: string, node: ResearchNode, decision: 'apply' | 'dismiss') => Promise<void>
  onHandoffNode: (projectId: string, nodeId: string) => Promise<void>
}

interface ProposalItem {
  project: ProjectRecord
  node: ResearchNode
}

interface UnreviewedReceiptItem {
  project: ProjectRecord
  idea: ResearchNode
  workId: string
  workTitle: string
  key: string
}

export const ReviewQueueView: React.FC<ReviewQueueViewProps> = ({
  projects,
  query,
  onOpenNode,
  onResolveProposal,
  onHandoffNode
}) => {
  const { proposals, receipts } = useMemo(() => {
    const q = query.trim().toLowerCase()
    const propsList: ProposalItem[] = []
    const receiptList: UnreviewedReceiptItem[] = []
    for (const p of projects) {
      for (const n of p.nodes) {
        if (n.proposal) {
          const hay = [p.title, n.title, n.proposal.summary, proposalActionLabel(n.proposal.action).badge, ...(n.proposal.basis ?? [])]
            .join(' ')
            .toLowerCase()
          if (!q || hay.includes(q)) propsList.push({ project: p, node: n })
        }
        if (isIdea(n)) {
          for (const r of pendingFor(p, n)) {
            const work = p.nodes.find((x) => x.id === r.work)
            const workTitle = work?.title ?? r.work
            const hay = [p.title, n.title, workTitle, r.work].join(' ').toLowerCase()
            if (!q || hay.includes(q)) {
              receiptList.push({ project: p, idea: n, workId: r.work, workTitle, key: r.key })
            }
          }
        }
      }
    }
    propsList.sort((a, b) => (b.node.proposal!.createdAt || '').localeCompare(a.node.proposal!.createdAt || ''))
    return { proposals: propsList, receipts: receiptList }
  }, [projects, query])

  return (
    <div className="review-queue">
      {proposals.length === 0 ? (
        <div className="minimal-empty-card">
          <CheckCircle2 size={22} />
          <div className="minimal-empty-title">
            {query ? '没有匹配的待复核事项' : '当前没有需要你拍板的事项'}
          </div>
          {!query && (
            <div className="review-empty-sub">
              日常文献整理、数据归档由 Agent 直接维护；仅当 Agent 提出冻结、放弃、采纳或分叉建议时才会出现在这里。
            </div>
          )}
        </div>
      ) : (
        <div className="review-list">
          {proposals.map(({ project, node }) => {
            const prop = node.proposal!
            const meta = proposalActionLabel(prop.action)
            const dateStr = prop.createdAt ? prop.createdAt.slice(5, 10).replace('-', '/') : ''
            return (
              <article key={`${project.id}/${node.id}`} className={`review-item action-${prop.action}`}>
                <div className="review-item-head">
                  <div className="review-item-title-group">
                    <span className="review-proj-tag">{project.title}</span>
                    <button
                      type="button"
                      className="review-node-link"
                      onClick={() => onOpenNode(project.id, node.id, false)}
                      title="跳转到画布定位此节点"
                    >
                      {node.frozen && <Snowflake size={12} className="frozen-icon" />}
                      <span>{node.title}</span>
                      <span className="review-role-pill">{role(node)}</span>
                    </button>
                  </div>
                  <div className="review-item-meta">
                    <span className={`review-action-badge action-${prop.action}`}>{meta.badge}</span>
                    {dateStr && <span className="review-date">{dateStr}</span>}
                  </div>
                </div>

                <p className="review-item-summary">{prop.summary}</p>

                <div className="review-item-foot">
                  <div className="review-basis-list">
                    {(prop.basis ?? []).map((bid) => {
                      const bn = project.nodes.find((x) => x.id === bid)
                      return (
                        <button
                          key={bid}
                          type="button"
                          className="review-basis-chip"
                          onClick={() => onOpenNode(project.id, bid, true)}
                          title={bn ? `查看依据：${bn.title}` : bid}
                        >
                          依据 → {bn ? bn.title : bid}
                        </button>
                      )
                    })}
                  </div>
                  <div className="review-item-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => void onResolveProposal(project.id, node, 'apply')}
                    >
                      <Check size={12} /> {meta.applyLabel}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void onResolveProposal(project.id, node, 'dismiss')}
                    >
                      <X size={12} /> 保留原状
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => onOpenNode(project.id, node.id, false)}
                      title="在画布上查看该分支"
                    >
                      <ArrowUpRight size={12} /> 画布定位
                    </button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {receipts.length > 0 && (
        <details className="review-agent-pending">
          <summary>
            <Inbox size={13} />
            <span>待 Agent 分析的服务器回传（{receipts.length}）</span>
            <span className="review-agent-hint">已归入 Work，尚未由 Agent 完成分析与复核</span>
          </summary>
          <div className="review-agent-list">
            {receipts.map((r) => (
              <div key={`${r.project.id}/${r.idea.id}/${r.key}`} className="review-agent-row">
                <div className="review-agent-info">
                  <span className="review-proj-tag">{r.project.title}</span>
                  <span>
                    {r.idea.title} ← <strong>{r.workTitle}</strong>
                  </span>
                </div>
                <div className="review-item-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => void onHandoffNode(r.project.id, r.idea.id)}
                  >
                    <ClipboardCopy size={11} /> 交给 Agent 分析
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => onOpenNode(r.project.id, r.workId, true)}
                  >
                    查看回传
                  </button>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
