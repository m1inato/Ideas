import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileBranchContext } from '../src/main/context'
import { ensureVault, loadProject, patchNode } from '../src/main/vault'
import { estimateTokens } from '../src/shared/tokens'
import { makeCtx, tempDir } from './helpers'

describe('copy branch context to an LLM', () => {
  it('includes the lineage, dropped sibling branches and absolute asset paths', async () => {
    const vault = join(tempDir(), 'vault')
    const ctx = makeCtx(vault)
    await ensureVault(ctx)
    await patchNode(ctx, 'vla-action-head', 'n04-sim2real', { set: { body: '真机视频 ![rollout](assets/rollout.png)' } })
    const project = (await loadProject(ctx, 'vla-action-head'))!
    const { markdown, tokens } = compileBranchContext(project, 'n04-sim2real', [])

    const order = ['Baseline: Diffusion Policy', '分支 B: Action Chunking', 'Sim2Real']
    const idx = order.map((t) => markdown.indexOf(t))
    expect(idx.every((i) => i >= 0)).toBe(true)
    expect([...idx].sort((a, b) => a - b)).toEqual(idx)

    expect(markdown).toContain('已尝试但放弃的分支')
    expect(markdown).toContain('✗ 分支 A: 4-step Flow Matching Action Head')
    expect(markdown).toContain('放弃原因：4 步欧拉积分')
    expect(markdown).toContain(`![rollout](${join(project.dirPath, 'assets/rollout.png')})`)
    expect(tokens).toBe(estimateTokens(markdown))
    expect(tokens).toBeGreaterThan(200)
  })

  it('estimates CJK text at roughly one token per character', () => {
    expect(estimateTokens('触觉条件编码')).toBe(5)
    expect(estimateTokens('a'.repeat(36))).toBe(10)
  })
})
