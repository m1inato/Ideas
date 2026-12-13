import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { expect, it } from 'vitest'
import { tempDir } from './helpers'

it('persists discussion summaries, abandonment rules, brief layering, judgment, freeze, and proposals', () => {
  const vault = tempDir()
  const cli = join(vault, 'cli.cjs')
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, '--vault', vault, '--json', ...args], { encoding: 'utf8' })
    return JSON.parse(result.stdout)
  }
  try {
    mkdirSync(join(vault, 'projects'))
    buildSync({ entryPoints: ['src/main/cli.ts'], platform: 'node', bundle: true, outfile: cli })
    const p = run('create', 'project', '--title', 'Example', '--empty').id
    const longDraft = join(vault, 'long-report.md')
    writeFileSync(longDraft, '# Long Idea\n\n' + '详细数学推导与历史实验日志。'.repeat(600), 'utf8')
    const root = run('create', 'idea', '--project', p, '--file', longDraft, '--summary', '双组独立校准核心主张')
    const ref = p + '/' + root.id
    const w1 = run('create', 'work', '--under', ref, '--title', 'Square 初步验证', '--result', '部署 Q 筛选有效，训练期无稳定增益', '--metric', 'Success=62%|+4%')
    const w2 = run('create', 'work', '--under', ref, '--title', '三步回报消融', '--status', 'abandoned', '--failure', '三个种子学习速度均下降')
    const d = run('create', 'discussion', '--under', ref, '--title', 'Question', '--summary', 'Unresolved')
    expect(run('context', p + '/' + d.id)).toMatchObject({ role: '讨论', summary: 'Unresolved', parents: [root.id] })

    // Update judgment & freeze orthogonally
    const withJudgment = run('update', ref, '--expect', root.rev, '--judgment', '部署阶段有效但训练期未转化为稳定收益；若新机制能解释该差异则重开。')
    expect(withJudgment.ok).toBe(true)
    expect(withJudgment.judgment).toContain('部署阶段有效')

    const frozenW1 = run('update', p + '/' + w1.id, '--expect', w1.rev, '--freeze')
    expect(frozenW1.frozen).toBe(true)
    expect(frozenW1.status).toBe('active')

    // Propose a researcher review decision without mutating node status/frozen
    const proposed = run('propose', ref, '--action', 'freeze', '--reason', '连续实验未见训练期稳定收益，建议暂冻', '--basis', w1.id, '--basis', w2.id)
    expect(proposed.ok).toBe(true)
    expect(proposed.frozen).toBeUndefined()
    expect(proposed.proposal).toMatchObject({ action: 'freeze', basis: [w1.id, w2.id] })

    const reviews = run('list', '--reviews')
    expect(reviews.proposals).toHaveLength(1)
    expect(reviews.proposals[0].id).toBe(root.id)

    // Layered brief is dramatically smaller than full context and surfaces judgment, proposal, works & drill-down
    const fullCtx = run('context', ref)
    const brief = run('brief', ref)
    expect(brief.ok).toBe(true)
    expect(brief.tokens).toBeLessThan(fullCtx.tokens / 3)
    expect(brief.brief).toContain('部署阶段有效')
    expect(brief.brief).toContain('建议冻结')
    expect(brief.brief).toContain('Square 初步验证')
    expect(brief.brief).toContain('三步回报消融')
    expect(brief.brief).toContain('已冻结')
    expect(brief.drillDown.some((x: { id: string }) => x.id === w1.id)).toBe(true)

    // Clear proposal
    const cleared = run('propose', ref, '--clear')
    expect(cleared.ok).toBe(true)
    expect(cleared.proposal).toBeUndefined()
    expect(run('list', '--reviews').proposals).toHaveLength(0)

    // Abandonment reason rules remain enforced
    const update = (rev: string, ...args: string[]) => run('update', ref, '--expect', rev, '--status', 'abandoned', ...args)
    expect(update(cleared.rev).error).toContain('--failure')
    const first = update(cleared.rev, '--failure', 'Evidence')
    const repeated = update(first.rev)
    expect(repeated.failureReason).toBe('Evidence')
    expect(update(repeated.rev, '--failure', '  ').error).toContain('--failure')
    const reopened = run('update', ref, '--expect', repeated.rev, '--status', 'active')
    expect(reopened.ok).toBe(true)
    expect(update(reopened.rev).error).toContain('--failure')
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})
