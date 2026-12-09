import { describe, expect, it } from 'vitest'
import { stripInline, summarizeForCard } from '../src/renderer/src/lib/cardText'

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

  it('strips inline markdown', () => {
    expect(stripInline('*a* and **b** ~~c~~ <i>d</i>')).toBe('a and b c d')
  })
})
