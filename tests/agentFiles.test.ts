import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureAgentFiles, readAgentDocs, resetAgentDoc, saveAgentDoc, type AgentFilesOpts } from '../src/main/agentFiles'

const dirs: string[] = []
async function makeEnv(): Promise<{ opts: AgentFilesOpts; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'ideas-agent-files-'))
  dirs.push(root)
  const vaultPath = join(root, 'vault')
  const shioriPath = join(root, 'Shiori')
  const bundledRoot = join(root, 'bundle')
  await mkdir(join(vaultPath, 'projects'), { recursive: true })
  await mkdir(shioriPath, { recursive: true })
  await mkdir(join(bundledRoot, 'skills', 'ideas', 'references'), { recursive: true })
  await writeFile(join(bundledRoot, 'skills', 'ideas', 'SKILL.md'), '# Default Skill\n', 'utf-8')
  await writeFile(join(bundledRoot, 'skills', 'ideas', 'references', 'research.md'), '# Default Research\n', 'utf-8')
  await writeFile(join(bundledRoot, 'skills', 'ideas', 'references', 'cli.md'), '# CLI v1\n', 'utf-8')
  const bundledCli = join(bundledRoot, 'ideas')
  await writeFile(bundledCli, '#!/bin/sh\necho ok\n', 'utf-8')
  return { root, opts: { vaultPath, shioriPath, bundledRoot, bundledCli } }
}

afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true })
})

describe('vault .ideas/ agent files', () => {
  it('seeds skill docs into vault, keeps user edits across re-sync, syncs cli.md, and resets cleanly', async () => {
    const { opts } = await makeEnv()
    const paths = await ensureAgentFiles(opts)
    expect(paths.cli).toBe(join(opts.vaultPath, '.ideas', 'ideas'))
    expect(paths.skill).toBe(join(opts.vaultPath, '.ideas', 'skills', 'ideas', 'SKILL.md'))

    const wrapper = await readFile(paths.cli, 'utf-8')
    expect(wrapper).toContain('IDEAS_VAULT')
    expect(wrapper).toContain(opts.shioriPath)
    const mode = (await stat(paths.cli)).mode & 0o111
    expect(mode).toBeGreaterThan(0)

    const initial = await readAgentDocs(opts)
    expect(initial.skill).toBe('# Default Skill\n')
    expect(initial.skillCustomized).toBe(false)

    // User customizes SKILL.md
    const afterEdit = await saveAgentDoc(opts, 'skill', '# Custom Skill\n')
    expect(afterEdit.skill).toBe('# Custom Skill\n')
    expect(afterEdit.skillCustomized).toBe(true)

    // Bundled cli.md updates (simulating an app upgrade) — user SKILL.md must be preserved while cli.md updates
    await writeFile(join(opts.bundledRoot, 'skills', 'ideas', 'references', 'cli.md'), '# CLI v2\n', 'utf-8')
    const afterUpgrade = await readAgentDocs(opts)
    expect(afterUpgrade.skill).toBe('# Custom Skill\n')
    expect(afterUpgrade.cliDoc).toBe('# CLI v2\n')

    // Reset restores bundled default
    const afterReset = await resetAgentDoc(opts, 'skill')
    expect(afterReset.skill).toBe('# Default Skill\n')
    expect(afterReset.skillCustomized).toBe(false)
  })
})
