import { describe, expect, it } from 'vitest'
import { receiptSummary } from '../src/shared/research'
import { cardPreview, stripInline, summarizeForCard } from '../src/renderer/src/lib/cardText'
import type { ResearchNode } from '../src/shared/types'

describe('card text summary', () => {
  it('keeps structure, drops images and code', () => {
    const body = [
      '![rollout](assets/a.png)',
      '## 基线设定',
      '采用标准 **DDIM** 16-step `Diffusion` Action Head，',
      '输入为多视角 RGB。',
      '',
      '```python',
      'print("hidden")',
      '```',
      '- 推理频率偏低',
      '- [x] 注入延迟测试',
      '- [ ] 录制真机视频',
      '1. 分支 A：[Flow Matching](https://x.y)'
    ].join('\n')
    expect(summarizeForCard(body)).toEqual([
      { kind: 'h', text: '基线设定' },
      { kind: 'p', text: '采用标准 DDIM 16-step Diffusion Action Head， 输入为多视角 RGB。' },
      { kind: 'li', text: '推理频率偏低' },
      { kind: 'task', text: '注入延迟测试', done: true },
      { kind: 'task', text: '录制真机视频', done: false },
      { kind: 'li', text: '分支 A：Flow Matching' }
    ])
  })

  it('stops at the block / character budget', () => {
    const body = Array.from({ length: 20 }, (_, i) => `- item ${i}`).join('\n')
    expect(summarizeForCard(body, 5)).toHaveLength(5)
    expect(summarizeForCard('x'.repeat(1000), 7, 360)).toHaveLength(1)
  })

  it('hides headings that have no content (empty template sections)', () => {
    expect(summarizeForCard('## 假设与思路\n\n## 与 Agent 讨论要点\n\n## 实验记录与结论\n')).toEqual([])
    expect(summarizeForCard('## 假设\n\n## 结论\n有效')).toEqual([
      { kind: 'h', text: '结论' },
      { kind: 'p', text: '有效' }
    ])
  })

  it('strips inline markdown', () => {
    expect(stripInline('*a* and **b** ~~c~~ <i>d</i>')).toBe('a and b c d')
  })

  it('shows exact user summary on Work cards without injecting uneditable prefixes', () => {
    const work: ResearchNode = {
      id: 'n04',
      projectId: 'p1',
      title: '试验 A',
      type: 'experiment',
      status: 'active',
      parents: ['n01'],
      papers: [],
      metrics: [],
      media: [],
      body: '详细实验方案',
      filePath: '/tmp/n04.md',
      rev: '1',
      createdAt: '2026-12-13',
      updatedAt: '2026-12-13',
      extra: { ideasWork: true, summary: 'PushT 六组配对验证' }
    }
    expect(cardPreview(work)).toBe('PushT 六组配对验证')
  })
})

describe('receipt summaries', () => {
  it('leads with a finding title and skips tables', () => {
    const body = [
      '# S2 回传：部署时按 Q 挑选在全部检查点上稳定提升',
      '',
      '## 关键结果',
      '| 组 | A | B |',
      '|---|---|---|',
      '| PostBC | 0.815 | 0.885 |',
      '',
      '- **结论**：B 在 9/9 个检查点上不降。',
      '- 分歧门槛无效。'
    ].join('\n')
    expect(receiptSummary(body)).toBe('S2 回传：部署时按 Q 挑选在全部检查点上稳定提升。结论：B 在 9/9 个检查点上不降。分歧门槛无效。')
  })

  it('keeps the items of a list introduced with a colon and cuts at a sentence', () => {
    const body = '结果推翻了 H2 与 H3：\n\n1. **H2**：AUC -0.069，不成立。\n2. H3：-0.032，不成立。\n\n## 明细\n不应出现'
    expect(receiptSummary(body)).toBe('结果推翻了 H2 与 H3：H2：AUC -0.069，不成立。H3：-0.032，不成立。')
    expect(receiptSummary('短。' + '很长的句子。'.repeat(80), 40)).toMatch(/。…$/)
  })
})
