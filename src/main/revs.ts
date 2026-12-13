import { hashContent } from './fsutil'
import { contentKey } from '../shared/research'
import type { ResearchNode } from '../shared/types'

const text = (v: unknown) => (typeof v === 'string' ? v : '')

/** Hash of `contentKey`: equal content revs mean only the review queue differs. */
export const contentRev = (n: Parameters<typeof contentKey>[0]): string => hashContent(contentKey(n))

/** The plan a handoff freezes: title, claim and text. Judgments, proposals and status are commentary on it. */
export function planRev(n: Pick<ResearchNode, 'title' | 'body'> & { extra?: Record<string, unknown> }): string {
  return hashContent(JSON.stringify([n.title, n.body, text(n.extra?.summary)]))
}

/** Receipt version entries are "rev" (older receipts) or "rev:plan". */
export function snapshotChanged(entry: string, current: ResearchNode): boolean {
  const [rev, plan] = entry.split(':')
  return plan ? plan !== planRev(current) : rev !== current.rev
}

export const snapshotRevOf = (entry: string): string => entry.split(':')[0]

/**
 * File revisions written since the content last changed. An `--expect` naming one of them is still
 * safe to apply: only the review queue moved, and the queue is merged field by field.
 */
export interface PriorRevs {
  content: string
  revs: string[]
}

export function priorRevsOf(n: ResearchNode): PriorRevs | undefined {
  const raw = n.extra?.priorRevs as Partial<PriorRevs> | undefined
  if (!raw || typeof raw.content !== 'string' || !Array.isArray(raw.revs)) return undefined
  return { content: raw.content, revs: raw.revs.filter((r): r is string => typeof r === 'string') }
}

/** True when `expected` is an earlier revision of `n` that differs from it only in the review queue. */
export function sameContentSince(n: ResearchNode, expected: string): boolean {
  const prior = priorRevsOf(n)
  return Boolean(prior && prior.revs.includes(expected) && prior.content === contentRev(n))
}
