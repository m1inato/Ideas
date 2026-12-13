import React, { useState } from 'react'
import { localDay, nodeHistory, proposalActionLabel, proposalGroups, topicLabel, type ProposalGroup } from '../../../shared/research'
import type { NodeProposal, ProjectRecord, ResearchNode } from '../../../shared/types'

interface Navigation {
  project: ProjectRecord
  open: (id: string) => void
}

function Evidence({ proposal, project, open }: Navigation & { proposal: NodeProposal }) {
  return <div className="review-basis-list">
    {(proposal.basis ?? []).map((id) => {
      const target = project.nodes.find((n) => n.id === id)
      return <button key={id} type="button" className="review-basis-chip" disabled={!target}
        onClick={() => open(id)}>依据 → {target?.title ?? id}</button>
    })}
  </div>
}

function DecisionGroupBlock({
  group,
  multiGroup,
  resolve,
  ...nav
}: Navigation & {
  group: ProposalGroup
  multiGroup: boolean
  resolve: (choice: number | 'dismiss', topic: string, note?: string) => Promise<void>
}) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(choice: number | 'dismiss') {
    setBusy(true)
    try {
      await resolve(choice, group.topic, note.trim() || undefined)
    } finally {
      setBusy(false)
    }
  }

  const labelled = multiGroup || group.items.length > 1 || !/^(route|(branch|revisit|review|keep):)/.test(group.topic)
  return (
    <div className={multiGroup ? 'review-group-block is-multi' : 'review-group-block'}>
      {labelled && <div className="review-group-topic">{topicLabel(group.topic)}{group.items.length > 1 ? ` · ${group.items.length} 方意见` : ''}</div>}
      {group.items.map(({ proposal: p, index }) => {
        const meta = proposalActionLabel(p.action)
        return (
          <div key={p.id || index} className="review-option">
            <div className="review-option-head">
              <strong>{p.author || 'Agent'}</strong>
              <span className={'review-action-badge action-' + p.action}>
                {meta.badge}{p.title ? ` · ${p.title}` : ''}
              </span>
              <span className="review-date">{localDay(p.createdAt)}</span>
              <button
                type="button"
                disabled={busy}
                className="btn btn-primary btn-xs"
                onClick={() => void submit(index)}
              >
                {meta.applyLabel}
              </button>
            </div>
            <p className="review-item-summary">{p.summary}</p>
            <Evidence proposal={p} {...nav} />
          </div>
        )
      })}
      <div className="review-item-foot">
        <input
          className="review-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="决定理由或重看条件（可选）"
          aria-label="决定说明"
        />
        {group.items.length > 1 && <small>同题多方意见，选择其一后归档本组</small>}
        <button
          type="button"
          disabled={busy}
          className="btn btn-secondary btn-xs"
          onClick={() => void submit('dismiss')}
        >
          保留原状
        </button>
      </div>
    </div>
  )
}

export function ProposalPanel({ node, resolve, ...nav }: Navigation & {
  node: ResearchNode
  resolve: (choice: number | 'dismiss', topic: string, note?: string) => Promise<void>
}) {
  const groups = proposalGroups(node)
  return (
    <div className="review-options">
      {groups.map((group) => (
        <DecisionGroupBlock
          key={group.topic}
          group={group}
          multiGroup={groups.length > 1}
          resolve={resolve}
          {...nav}
        />
      ))}
    </div>
  )
}

export function DecisionHistory({ nodes, ...nav }: Navigation & { nodes: ResearchNode[] }) {
  const history = nodeHistory(nodes)
  if (!history.length) return null
  return <details className="idea-history">
    <summary>判断与决定 · {history.length}</summary>
    {history.map(({ node, entry: d }, index) => <div key={index} className="decision-entry">
      <div><time>{localDay(d.at)}</time> · {node.title} · <strong>{d.action}</strong></div>
      {d.note && <div>{d.note}</div>}
      {d.previousJudgment && <div className="decision-before">此前判断 · {d.previousJudgment}</div>}
      {d.judgment && <div>{d.judgment}</div>}
      {d.proposals?.map((p, i) => <div key={i}>
        <strong>{d.chosen === i ? '所选 · ' : ''}{p.author || 'Agent'}</strong> · {proposalActionLabel(p.action).badge}{p.title ? ` · ${p.title}` : ''} · {p.summary}
        <Evidence proposal={p} {...nav} />
      </div>)}
    </div>)}
  </details>
}
