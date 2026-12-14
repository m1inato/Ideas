import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tempDir } from './helpers'

// Replays the failure points of the 2026-12-14 two-agent evaluation (Gemini as lead, DeepSeek as executor).
const root = tempDir('ideas-cli-agent-')
const cli = join(root, 'cli.cjs')
let n = 0

beforeAll(() => {
  buildSync({ entryPoints: ['src/main/cli.ts'], platform: 'node', bundle: true, outfile: cli, logLevel: 'silent' })
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

function vault() {
  const dir = join(root, 'v' + ++n)
  mkdirSync(join(dir, 'projects'), { recursive: true })
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, '--vault', dir, '--json', ...args], { encoding: 'utf8', cwd: dir })
    return { ...JSON.parse(r.stdout), exit: r.status }
  }
  const file = (name: string, text: string) => {
    writeFileSync(join(dir, name), text, 'utf8')
    return join(dir, name)
  }
  return { dir, run, file }
}

function project(run: ReturnType<typeof vault>['run'], file: ReturnType<typeof vault>['file']) {
  const p = run('create', 'project', '--title', '测试B-Few Demo', '--empty').id
  const idea = run('create', 'idea', '--project', p, '--file', file('plan.md', '# 少示范\n\n方案正文 v5\n'), '--summary', '核心主张')
  const e1 = run('create', 'work', '--under', `${p}/${idea.id}`, '--title', 'E1 离线预训练与评估', '--file', file('e1.md', '# E1\n\n目标与判据\n'))
  return { p, idea, e1 }
}

describe('node references', () => {
  it('accepts node numbers and case-insensitive IDs, and suggests candidates', () => {
    const { run, file } = vault()
    const { p, idea } = project(run, file)
    expect(p).toBe('测试b-few-demo')
    const w = run('create', 'work', '--under', '测试B-Few-Demo/n1', '--title', '具身迁移：RoboMME 与真机')
    expect(w.ok).toBe(true)
    expect(w.parents).toEqual([idea.id])
    expect(run('read', `${p}/n03`).id).toBe(w.id)
    expect(run('read', `${p}/${w.id.replace('robomme', 'RoboMME')}`).id).toBe(w.id)
    const miss = run('read', `${p}/n03-RoboMME-typo`)
    expect(miss.ok).toBe(false)
    expect(miss.error).toContain('找不到')
    expect(run('read', 'nope/n01').error).toContain('课题不存在')
  })

  it('prints help for the subcommand only', () => {
    const { run } = vault()
    const help = run('create', 'work', '--help').usage as string
    expect(help).toContain('--under')
    expect(help).toContain('link --parent')
    expect(help).not.toContain('ideas propose')
    expect((run('handoff', '--help').usage as string)).toContain('--full')
  })
})

describe('papers', () => {
  it('rejects a Work link before writing the paper, and reads paper cards', () => {
    const { dir, run, file } = vault()
    const { p, idea, e1 } = project(run, file)
    const bad = run('create', 'paper', '--id', '2603.04639', '--title', 'RoboMME', '--link', `${p}/${e1.id}`)
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain(idea.id)
    expect(existsSync(join(dir, 'papers'))).toBe(false)

    const ok = run('create', 'paper', '--id', '2603.04639', '--title', 'RoboMME', '--mechanism', '16 个任务', '--link', `${p}/n1`)
    expect(ok.linkedTo).toBe(`${p}/${idea.id}`)
    expect(run('read', 'n01').error).toContain('课题/节点')
    for (const args of [['read', '--paper', '2603.04639'], ['read', '2603.04639'], ['read', `${p}/2603.04639`]]) {
      const card = run(...args)
      expect(card.paper).toMatchObject({ id: '2603.04639', mechanism: '16 个任务', citedBy: [{ project: p, id: idea.id }] })
    }
  })
})

describe('revisions and snapshots', () => {
  it('lets a proposal pass under an older --expect, but not a pick', () => {
    const { run, file } = vault()
    const { p, idea } = project(run, file)
    const ref = `${p}/${idea.id}`
    const seen = run('read', ref).rev
    const proposed = run('propose', ref, '--author', 'Gemini-Main', '--action', 'freeze', '--reason', '先冻结')
    expect(proposed.rev).not.toBe(seen)
    const judged = run('update', ref, '--expect', seen, '--judgment', '当前判断（2026-12-14）：仍有希望')
    expect(judged.ok).toBe(true)
    expect(judged.judgment).toBe('仍有希望')
    expect(judged.proposals).toHaveLength(1)
    expect(judged.tokens).toBeGreaterThan(0)

    const stalePick = run('propose', ref, '--pick', 'p1', '--expect', seen)
    expect(stalePick.exit).toBe(3)
    const body = run('update', ref, '--expect', judged.rev, '--file', file('v2.md', '方案正文 v6\n'))
    expect(body.ok).toBe(true)
    // After a content change the old revisions no longer apply.
    const stale = run('update', ref, '--expect', seen, '--judgment', '过期')
    expect(stale.exit).toBe(3)
    expect(stale.error).toContain('--expect ' + body.rev)
  })

  it('reports plan drift only when the plan text changed', () => {
    const { dir, run, file } = vault()
    const { p, idea, e1 } = project(run, file)
    const ref = `${p}/${idea.id}`
    const task = run('handoff', `${p}/${e1.id}`, '--out', join(dir, 'task1.md'))
    run('propose', ref, '--author', 'A', '--action', 'adopt', '--reason', '建议采纳')
    const token = readFileSync(join(dir, 'task1.md'), 'utf8').split('\n')[0]
    const first = run('record', `${p}/${e1.id}`, '--file', file('r1.md', token + '\n关键结果：崩塌\n'))
    expect(first.ideas[0].changed).toBe(false)
    expect(run('brief', ref).brief).not.toContain('下发后方案已改')

    const task2 = run('handoff', `${p}/${e1.id}`, '--out', join(dir, 'task2.md'))
    expect(task2.ok && task.ok).toBe(true)
    const current = run('read', ref)
    run('update', ref, '--expect', current.rev, '--file', file('v3.md', '方案正文 v7\n'))
    const token2 = readFileSync(join(dir, 'task2.md'), 'utf8').split('\n')[0]
    const second = run('record', `${p}/${e1.id}`, '--file', file('r2.md', token2 + '\n第二轮结果\n'))
    expect(second.ideas[0].changed).toBe(true)

    const brief = run('brief', ref).brief as string
    expect(brief.match(/下发后方案已改/g)).toHaveLength(2)
    expect(run('read', ref).pending).toHaveLength(2)
  })
})

describe('canvas placement', () => {
  it('stacks linked papers below the Idea and puts its discussion above', () => {
    const { dir, run, file } = vault()
    const { p, idea } = project(run, file)
    for (let i = 1; i <= 6; i++) run('create', 'paper', '--id', 'p' + i, '--title', 'P' + i, '--link', `${p}/n1`)
    const d = run('create', 'discussion', '--under', `${p}/n1`, '--title', '争议')
    const pos = JSON.parse(readFileSync(join(dir, 'projects', p, 'canvas.json'), 'utf8')).positions
    const top = pos[idea.id].y
    const papers = Object.entries(pos).filter(([k]) => k.startsWith('paper:')).map(([, v]) => (v as { y: number }).y)
    expect(Math.min(...papers)).toBeGreaterThanOrEqual(top)
    expect(pos[d.id].y).toBeLessThan(top)
  })
})

describe('decision log', () => {
  it('keeps one entry when a judgment is reworded right away', () => {
    const { run, file } = vault()
    const { p, idea } = project(run, file)
    const ref = `${p}/${idea.id}`
    const a = run('update', ref, '--expect', idea.rev, '--judgment', '初判')
    const b = run('update', ref, '--expect', a.rev, '--judgment', '当前判断：初判（措辞修正）')
    const log = run('read', ref).decisions
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ action: '更新判断', judgment: '初判（措辞修正）' })
    expect(log[0].previousJudgment).toBeUndefined()
    run('update', ref, '--expect', b.rev, '--freeze')
    expect(run('read', ref).decisions).toHaveLength(2)
  })
})

describe('handoff', () => {
  it('keeps the task compact and free of local paths unless --full is asked for', () => {
    const { dir, run, file } = vault()
    const { p, idea, e1 } = project(run, file)
    const sibling = run('create', 'work', '--under', `${p}/${e1.id}`, '--title', 'E2 Can 在线', '--file', file('e2.md', '# E2\n\n' + '很长的计划。'.repeat(400)))
    run('update', `${p}/${sibling.id}`, '--expect', sibling.rev, '--result', 'Can 参照线偏低', '--metric', 'AUC=0.171')
    const e3 = run('create', 'work', '--under', `${p}/${e1.id}`, '--title', 'E3 Lift')
    const task = run('handoff', `${p}/${e3.id}`, '--out', join(dir, 'task.md'))
    const text = readFileSync(task.out, 'utf8')
    expect(text).toContain('## 下发原稿')
    expect(text).toContain('Can 参照线偏低')
    expect(text).not.toContain('很长的计划。很长的计划。')
    expect(text).not.toContain(dir)
    expect(text).not.toContain('ideas read')
    const full = readFileSync(run('handoff', `${p}/${e3.id}`, '--out', join(dir, 'full.md'), '--full').out, 'utf8')
    expect(full).toContain('很长的计划。很长的计划。')
    expect(full.length).toBeGreaterThan(text.length * 2)
    expect(idea.id).toBeTruthy()
  })
})

describe('graph editing', () => {
  it('adds extra Work dependencies, derives versions with a new text, and edits metrics by key', () => {
    const { run, file } = vault()
    const { p, idea, e1 } = project(run, file)
    const e2 = run('create', 'work', '--under', `${p}/${e1.id}`, '--title', 'E2')
    const e3 = run('create', 'work', '--under', `${p}/${e1.id}`, '--title', 'E3')
    const e4 = run('create', 'work', '--under', `${p}/${e3.id}`, '--title', 'E4 联合')
    const linked = run('link', `${p}/${e4.id}`, '--parent', 'n03')
    expect(linked.parents).toEqual([e3.id, e2.id])
    expect(run('brief', `${p}/${idea.id}`).brief).toContain('另依赖 n03')
    expect(run('link', `${p}/${e4.id}`, '--parent', e2.id, '--parent', e3.id, '--remove').error).toContain('至少保留')

    const v2 = run('create', 'idea', '--from', `${p}/${idea.id}`, '--title', 'v5.1', '--file', file('v51.md', '# v5.1\n\n新正文\n'),
      '--trigger', e2.id, '--trigger', `${p}/${e3.id}`)
    expect(v2.ok).toBe(true)
    expect(v2.triggeredBy).toEqual([e2.id, e3.id])
    expect(run('read', `${p}/${v2.id}`).body).toBe('# v5.1\n\n新正文\n')

    const m1 = run('update', `${p}/${e2.id}`, '--expect', e2.rev, '--metric', 'AUC=0.17|5 seeds', '--metric', 'T75=312k')
    const m2 = run('update', `${p}/${e2.id}`, '--expect', m1.rev, '--metric-set', 'AUC=0.59|v5.1', '--metric-set', 'Final=86.9%', '--metric-drop', 'T75')
    expect(m2.metrics).toEqual([{ key: 'AUC', value: '0.59', delta: 'v5.1' }, { key: 'Final', value: '86.9%' }])
    expect(run('update', `${p}/${e2.id}`, '--expect', m2.rev, '--metric-drop', 'Nope').error).toContain('Nope')
  })

  it('filters reviews by project and groups keep with the route decision', () => {
    const { run, file } = vault()
    const a = project(run, file)
    const other = run('create', 'project', '--title', 'Other', '--empty').id
    const o = run('create', 'idea', '--project', other, '--title', 'X')
    run('propose', `${other}/${o.id}`, '--action', 'review', '--reason', '看一下')
    run('propose', `${a.p}/${a.e1.id}`, '--author', 'Gemini-Main', '--action', 'freeze', '--reason', '冻结')
    const keep = run('propose', `${a.p}/${a.e1.id}`, '--author', 'DeepSeek-Flash', '--action', 'keep', '--reason', '未占用算力，维持')
    expect(keep.topic).toBe('route')
    const scoped = run('list', '--reviews', '--project', a.p)
    expect(scoped.proposals).toHaveLength(1)
    expect(scoped.proposals[0].proposals.map((x: { topic: string }) => x.topic)).toEqual(['route', 'route'])
    expect(run('list', '--reviews').proposals).toHaveLength(2)
    const picked = run('propose', `${a.p}/${a.e1.id}`, '--pick', keep.proposalId, '--expect', keep.rev)
    expect(picked.ok).toBe(true)
    expect(picked.proposals).toBeUndefined()
    expect(picked.frozen).toBeUndefined()
  })

  it('creates discussions with a stable role and shows the tree in text output', () => {
    const { dir, run, file } = vault()
    const { p } = project(run, file)
    expect(run('create', 'discussion', '--under', `${p}/n1`, '--title', '争议').role).toBe('Discussion')
    const r = spawnSync(process.execPath, [cli, '--vault', dir, 'list', '--project', p], { encoding: 'utf8' })
    expect(r.stdout).toMatch(/^n01-\S+ {2}少示范/m)
    expect(r.stdout).toMatch(/^ {2}n02-\S+ {2}E1/m)
    expect(readdirSync(join(dir, 'projects', p, 'nodes'))).toHaveLength(3)
  })
})
