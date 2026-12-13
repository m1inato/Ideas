import { describe, expect, it } from 'vitest'
import { buildSearchDocs, createSearchIndex, searchIndex, tokenize } from '../src/renderer/src/lib/search'
import type { PaperRecord, ProjectRecord, PromptRecord, ResearchNode } from '../src/shared/types'

const node = (id: string, title: string, body: string): ResearchNode => ({
  id,
  projectId: 'p',
  title,
  type: 'hypothesis',
  status: 'active',
  parents: [],
  papers: [],
  metrics: [],
  media: [],
  body,
  filePath: '',
  createdAt: '',
  updatedAt: '',
  rev: ''
})

const project: ProjectRecord = {
  id: 'p',
  kind: 'research',
  title: 'VLA Action Head 探索',
  description: '',
  coreIdea: '在 Action Chunking 中引入腕部触觉特征',
  status: 'idea',
  papers: [],
  tags: ['VLA'],
  repoTrusted: false,
  createdAt: '',
  updatedAt: '',
  dirPath: '',
  canvas: { positions: {}, pinnedPapers: [], collapsedNodes: [] },
  nodes: [
    node('n1', 'Baseline', '采用标准 DDIM 16-step Diffusion Action Head'),
    node('n2', '分支 B', '在 Cross-Attention 条件中显式注入历史 4 帧的腕部力/触觉特征')
  ]
}

const paper = {
  id: '2310.06825',
  source: 'vault',
  title: 'Mistral 7B',
  authors: ['Albert Q. Jiang'],
  tags: ['LLM'],
  hasShioriSummary: false,
  idea: { coreProblem: '', keyMechanism: 'sliding window attention', limitations: '', reusableComponents: '' },
  notesBody: '',
  hasVaultNote: true,
  rev: ''
} satisfies PaperRecord

describe('search', () => {
  it('splits Chinese into bigrams and Latin into words', () => {
    expect(tokenize('腕部触觉 Flow-Matching')).toEqual(['腕部', '部触', '触觉', 'flow', 'matching'])
  })

  it('finds Chinese words inside node bodies (impossible with whitespace tokenisation)', () => {
    const index = createSearchIndex(buildSearchDocs([project], [paper]))
    const hits = searchIndex(index, '触觉特征')
    expect(hits.map((h) => h.id)).toEqual(expect.arrayContaining(['node:p:n2', 'project:p']))
    expect(hits.find((h) => h.id === 'node:p:n2')?.targetId).toBe('n2')
  })

  it('matches authors, prefixes and small typos', () => {
    const index = createSearchIndex(buildSearchDocs([project], [paper]))
    expect(searchIndex(index, 'jiang')[0]?.id).toBe('paper:2310.06825')
    expect(searchIndex(index, 'slid')[0]?.id).toBe('paper:2310.06825')
    expect(searchIndex(index, 'difusion')[0]?.id).toBe('node:p:n1')
  })

  it('indexes prompt and skill cards by title, tags, and body', () => {
    const prompt: PromptRecord = {
      id: 'rebuttal-check',
      title: '审稿反驳校对',
      kind: 'prompt',
      tags: ['writing', 'icml'],
      pinned: true,
      body: '逐条核对实验数字与引用口径，保持克制。',
      filePath: '/tmp/rebuttal-check.md',
      createdAt: '2026-12-13',
      updatedAt: '2026-12-13',
      rev: '1'
    }
    const index = createSearchIndex(buildSearchDocs([project], [paper], [prompt]))
    const hits = searchIndex(index, '引用口径')
    expect(hits[0]?.id).toBe('prompt:rebuttal-check')
    expect(hits[0]?.kind).toBe('prompt')
  })
})
