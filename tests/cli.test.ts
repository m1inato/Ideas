import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { expect, it } from 'vitest'
import { tempDir } from './helpers'

it('persists discussion summaries and only reuses reasons for an uninterrupted abandonment', () => {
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
    const root = run('create', 'idea', '--project', p, '--title', 'Base')
    const ref = p + '/' + root.id
    const d = run('create', 'discussion', '--under', ref, '--title', 'Question', '--summary', 'Unresolved')
    expect(run('context', p + '/' + d.id)).toMatchObject({ role: '讨论', summary: 'Unresolved', parents: [root.id] })
    const update = (rev: string, ...args: string[]) => run('update', ref, '--expect', rev, '--status', 'abandoned', ...args)
    expect(update(root.rev).error).toContain('--failure')
    const first = update(root.rev, '--failure', 'Evidence')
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
