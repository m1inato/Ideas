import MiniSearch from 'minisearch'
import type { PaperRecord, ProjectRecord, PromptRecord } from '../../../shared/types'

export type SearchKind = 'project' | 'node' | 'paper' | 'prompt'

export interface SearchDoc {
  id: string
  kind: SearchKind
  title: string
  text: string
  subtitle: string
  projectId?: string
  targetId: string
}

export interface SearchHit {
  id: string
  kind: SearchKind
  title: string
  subtitle: string
  projectId?: string
  targetId: string
  score: number
}

const CJK = /[぀-ヿ㐀-鿿豈-﫿가-힯]/
const TOKEN_RE = /([぀-ヿ㐀-鿿豈-﫿가-힯]+)|([a-z0-9]+)/g

/**
 * Chinese has no spaces, so the default tokenizer would index a whole sentence as one word.
 * CJK runs are indexed as overlapping character bigrams (single characters stay as-is),
 * Latin text as lower-cased alphanumeric words.
 */
export function tokenize(text: string): string[] {
  const out: string[] = []
  for (const m of text.toLowerCase().matchAll(TOKEN_RE)) {
    if (m[1]) {
      const run = m[1]
      if (run.length === 1) out.push(run)
      for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
    } else if (m[2]) {
      out.push(m[2])
    }
  }
  return out
}

export function buildSearchDocs(projects: ProjectRecord[], papers: PaperRecord[], prompts: PromptRecord[] = []): SearchDoc[] {
  const docs: SearchDoc[] = []
  for (const p of projects) {
    docs.push({
      id: `project:${p.id}`,
      kind: 'project',
      title: p.title,
      text: [p.coreIdea, p.description, p.tags.join(' ')].join('\n'),
      subtitle: p.kind === 'mindmap' ? '学习导图' : '研究课题',
      targetId: p.id
    })
    for (const n of p.nodes) {
      docs.push({
        id: `node:${p.id}:${n.id}`,
        kind: 'node',
        title: n.title,
        text: [n.extra?.summary ?? '', n.extra?.result ?? '', n.body, n.failureReason ?? '', n.metrics.map((m) => `${m.key} ${m.value}`).join(' ')].join('\n'),
        subtitle: p.title,
        projectId: p.id,
        targetId: n.id
      })
    }
  }
  for (const paper of papers) {
    docs.push({
      id: `paper:${paper.id}`,
      kind: 'paper',
      title: paper.titleZh ? `${paper.titleZh} · ${paper.title}` : paper.title,
      text: [
        paper.authors.join(' '),
        paper.tags.join(' '),
        paper.venue ?? '',
        paper.year ?? '',
        paper.arxiv ?? '',
        paper.idea.coreProblem,
        paper.idea.keyMechanism,
        paper.idea.limitations,
        paper.idea.reusableComponents,
        paper.notesBody,
        paper.abstract ?? ''
      ].join('\n'),
      subtitle: [paper.venue, paper.year, paper.authors.slice(0, 2).join(', ')].filter(Boolean).join(' · '),
      targetId: paper.id
    })
  }
  for (const prompt of prompts) {
    docs.push({
      id: `prompt:${prompt.id}`,
      kind: 'prompt',
      title: prompt.title,
      text: [prompt.tags.join(' '), prompt.sourcePath ?? '', prompt.body].join('\n'),
      subtitle: [prompt.kind === 'skill' ? 'Skill' : 'Prompt', ...prompt.tags.map((t) => `#${t}`)].join(' · '),
      targetId: prompt.id
    })
  }
  return docs
}

export function createSearchIndex(docs: SearchDoc[]): MiniSearch<SearchDoc> {
  const index = new MiniSearch<SearchDoc>({
    fields: ['title', 'text'],
    storeFields: ['kind', 'title', 'subtitle', 'projectId', 'targetId'],
    tokenize,
    processTerm: (t) => t,
    searchOptions: {
      boost: { title: 3 },
      prefix: true,
      fuzzy: (term) => (term.length > 4 && !CJK.test(term) ? 0.2 : false),
      combineWith: 'AND'
    }
  })
  index.addAll(docs)
  return index
}

export function searchIndex(index: MiniSearch<SearchDoc>, query: string, limit = 40): SearchHit[] {
  const q = query.trim()
  if (!q) return []
  return index
    .search(q)
    .slice(0, limit)
    .map((r) => ({
      id: String(r.id),
      kind: r.kind as SearchKind,
      title: String(r.title),
      subtitle: String(r.subtitle ?? ''),
      projectId: r.projectId as string | undefined,
      targetId: String(r.targetId),
      score: r.score
    }))
}
