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
    expect(run('context', p + '/' + d.id)).toMatchObject({ role: 'Discussion', summary: 'Unresolved', parents: [root.id] })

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
    expect(proposed.proposals).toMatchObject([{ action: 'freeze', topic: 'route', basis: [w1.id, w2.id] }])
    expect(proposed.proposal).toBeUndefined()
    expect(proposed.proposalId).toBe('p1')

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
    expect(cleared.proposals).toBeUndefined()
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

    // Thesis-replay regression:
    // 1) Same author supersedes stale route proposal; different author stays side-by-side on route
    // 2) Independent branch proposal coexists with route freeze; resolving freeze keeps branch; resolving branch creates real Idea node
    // 3) --drop silently clears an expired proposal; direct update --freeze auto-clears fulfilled route proposal
    const dec2 = run('propose', ref, '--author', 'Astra', '--action', 'freeze', '--reason', '12/2 筛选不稳，建议先不跑三步回报', '--basis', w1.id)
    expect(dec2.proposals).toHaveLength(1)
    const dec12 = run('propose', ref, '--author', 'Astra', '--action', 'freeze', '--reason', '12/12 保留在线筛选路线的冻结建议', '--basis', w1.id, '--basis', w2.id)
    expect(dec12.proposals).toHaveLength(1) // superseded stale Dec 2 wording!
    expect(dec12.proposals[0].summary).toContain('12/12')

    const secondModel = run('propose', ref, '--author', 'SecondReviewer', '--action', 'adopt', '--reason', '二审建议保留', '--basis', w1.id)
    expect(secondModel.proposals).toHaveLength(2) // multi-model opinions on same 'route' topic coexist

    const demoBranch = run(
      'propose', ref,
      '--author', 'Astra',
      '--action', 'branch',
      '--title', '示范回放独立方向',
      '--reason', '混入示范回放后 AUC 升至 0.703，建议独立分支研究',
      '--basis', w1.id
    )
    expect(demoBranch.proposals).toHaveLength(3)
    const branchPropId = demoBranch.proposals.find((x: { action: string }) => x.action === 'branch').id

    // Resolving freeze (topic 'route') freezes root and clears ONLY the 2 route opinions, keeping demoBranch intact!
    const afterFreeze = run('propose', ref, '--pick', '1', '--expect', demoBranch.rev)
    expect(afterFreeze.ok).toBe(true)
    expect(afterFreeze.frozen).toBe(true)
    expect(afterFreeze.proposals).toHaveLength(1)
    expect(afterFreeze.proposals[0].id).toBe(branchPropId)

    // Resolving branch proposal ACTUALLY creates the new derived Idea node with triggeredBy!
    const afterBranch = run('propose', ref, '--pick', branchPropId, '--expect', afterFreeze.rev)
    expect(afterBranch.ok).toBe(true)
    expect(afterBranch.createdNodeId).toBeTruthy()
    expect(afterBranch.proposals).toBeUndefined()
    const createdBranch = run('read', `${p}/${afterBranch.createdNodeId}`)
    expect(createdBranch.title).toBe('示范回放独立方向')
    expect(createdBranch.parents).toEqual([root.id])
    expect(createdBranch.triggeredBy).toEqual([w1.id])

    // --drop removes expired proposal silently; direct update --unfreeze auto-clears fulfilled unfreeze route proposal
    const staleRev = run('propose', ref, '--author', 'Astra', '--action', 'review', '--reason', '已过期的临时提醒')
    const staleId = staleRev.proposals[0].id
    const dropped = run('propose', ref, '--drop', staleId, '--expect', staleRev.rev)
    expect(dropped.ok).toBe(true)
    expect(dropped.proposals).toBeUndefined()

    const unfreezeProp = run('propose', ref, '--author', 'Astra', '--action', 'unfreeze', '--reason', '有新证据建议解冻')
    const directUnfreeze = run('update', ref, '--expect', unfreezeProp.rev, '--unfreeze')
    expect(directUnfreeze.ok).toBe(true)
    expect(directUnfreeze.frozen).toBeUndefined()
    expect(directUnfreeze.proposals).toBeUndefined() // auto-cleared fulfilled route proposal without 2nd confirmation!
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})
