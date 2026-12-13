import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentDocKey, AgentDocsState } from '../shared/types'
import { atomicWrite } from './fsutil'

export interface AgentFilesOpts {
  vaultPath: string
  shioriPath: string
  /** Directory containing the bundled `skills/ideas` template (process.resourcesPath or app.getAppPath()) */
  bundledRoot: string
  /** Executable CLI path of the running app (Resources/ideas or bin/ideas) */
  bundledCli: string
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Templates earlier versions of Ideas seeded (sha256 of the LF text, 16 hex). A vault copy equal to
 * one of them was never edited by the user, so it may follow the bundled template.
 */
export const SHIPPED: Record<'skill' | 'research', string[]> = {
  skill: ['76b15e86bd053ea7', 'bdd2cdb9f1dfb2cc', 'cd98e67d4d22c28f', 'f3edf884ce1114e7', '9093d3db807c0335'],
  research: ['55c853bb753f500a', 'eecbbb5e7937ae1e']
}
const lf = (s: string): string => s.replace(/\r\n/g, '\n')
export const templateDigest = (s: string): string => createHash('sha256').update(lf(s)).digest('hex').slice(0, 16)

function vaultPaths(vaultPath: string) {
  const base = join(vaultPath, '.ideas')
  const skillDir = join(base, 'skills', 'ideas')
  const refDir = join(skillDir, 'references')
  return {
    base,
    cliPath: join(base, 'ideas'),
    skillDir,
    refDir,
    skillPath: join(skillDir, 'SKILL.md'),
    researchPath: join(refDir, 'research.md'),
    cliDocPath: join(refDir, 'cli.md'),
    /** Hash of the template last written per doc: tells an untouched copy from a user edit. */
    statePath: join(base, 'templates.json')
  }
}

function bundledPaths(bundledRoot: string) {
  const skillDir = join(bundledRoot, 'skills', 'ideas')
  return {
    skillPath: join(skillDir, 'SKILL.md'),
    researchPath: join(skillDir, 'references', 'research.md'),
    cliDocPath: join(skillDir, 'references', 'cli.md')
  }
}

function renderWrapper(bundledCli: string, shioriPath: string): string {
  const shioriLine = shioriPath
    ? `if [ -z "\${IDEAS_SHIORI:-}" ] && [ -d ${shQuote(shioriPath)} ]; then\n  export IDEAS_SHIORI=${shQuote(shioriPath)}\nfi\n`
    : ''
  return [
    '#!/bin/sh',
    '# 由 Ideas 自动维护：转发到本机 Ideas.app 内置 CLI，并默认锁定当前 Vault。',
    'set -eu',
    'here=$(CDPATH= cd -P "$(dirname "$0")" && pwd)',
    'vault=$(CDPATH= cd -P "$here/.." && pwd)',
    'export IDEAS_VAULT="${IDEAS_VAULT:-$vault}"',
    shioriLine.trimEnd(),
    'for candidate in \\',
    `  ${shQuote(bundledCli)} \\`,
    '  "/Applications/Ideas.app/Contents/Resources/ideas" \\',
    '  "$HOME/Applications/Ideas.app/Contents/Resources/ideas" \\',
    '  "$HOME/Desktop/Ideas/Ideas.app/Contents/Resources/ideas"',
    'do',
    '  if [ -n "$candidate" ] && [ -x "$candidate" ]; then',
    '    exec "$candidate" "$@"',
    '  fi',
    'done',
    'echo "未找到可执行的 Ideas CLI，请确认 Ideas.app 已安装在 /Applications/Ideas.app。" >&2',
    'exit 1',
    ''
  ]
    .filter((line, idx, arr) => !(line === '' && idx > 0 && arr[idx - 1] === ''))
    .join('\n')
}

async function readIfExists(filePath: string): Promise<string | null> {
  if (!existsSync(filePath)) return null
  try {
    return await readFile(filePath, 'utf-8')
  } catch {
    return null
  }
}

async function writeIfDifferent(filePath: string, content: string, mode?: number): Promise<void> {
  const existing = await readIfExists(filePath)
  if (existing !== content) {
    await atomicWrite(filePath, content)
  }
  if (mode !== undefined) {
    await chmod(filePath, mode).catch(() => undefined)
  }
}

/**
 * Ensures `<vault>/.ideas/` contains:
 * - `skills/ideas/SKILL.md` & `references/research.md` (seeded once, user-editable, preserved across App upgrades)
 * - `skills/ideas/references/cli.md` (synced with the running App's CLI spec)
 * - `ideas` (lightweight shell wrapper forwarding to Ideas.app's bundled CLI with IDEAS_VAULT locked to this vault)
 */
export async function ensureAgentFiles(opts: AgentFilesOpts): Promise<{ cli: string; skill: string }> {
  const dst = vaultPaths(opts.vaultPath)
  const src = bundledPaths(opts.bundledRoot)
  await mkdir(dst.refDir, { recursive: true })

  const [tplSkill, tplResearch, tplCliDoc] = await Promise.all([
    readIfExists(src.skillPath),
    readIfExists(src.researchPath),
    readIfExists(src.cliDocPath)
  ])

  // Seed missing docs; upgrade copies the user never edited; never touch customized ones.
  let state: Record<string, string> = {}
  try { state = JSON.parse((await readIfExists(dst.statePath)) ?? '{}') } catch { state = {} }
  const before = JSON.stringify(state)
  for (const [key, tpl, path] of [['skill', tplSkill, dst.skillPath], ['research', tplResearch, dst.researchPath]] as const) {
    if (tpl === null) continue
    const current = await readIfExists(path)
    const untouched = current !== null && (state[key] ? templateDigest(current) === state[key] : SHIPPED[key].includes(templateDigest(current)))
    if (current === null || (untouched && lf(current) !== lf(tpl))) await atomicWrite(path, tpl)
    if (current === null || untouched || lf(current) === lf(tpl)) state[key] = templateDigest(tpl)
  }
  if (JSON.stringify(state) !== before) await atomicWrite(dst.statePath, JSON.stringify(state, null, 2) + '\n')
  if (tplCliDoc !== null) {
    await writeIfDifferent(dst.cliDocPath, tplCliDoc)
  }

  const wrapper = renderWrapper(opts.bundledCli, opts.shioriPath)
  await writeIfDifferent(dst.cliPath, wrapper, 0o755)

  return { cli: dst.cliPath, skill: dst.skillPath }
}

export async function readAgentDocs(opts: AgentFilesOpts): Promise<AgentDocsState> {
  await ensureAgentFiles(opts)
  const dst = vaultPaths(opts.vaultPath)
  const src = bundledPaths(opts.bundledRoot)

  const [skill, research, cliDoc, tplSkill, tplResearch] = await Promise.all([
    readIfExists(dst.skillPath),
    readIfExists(dst.researchPath),
    readIfExists(dst.cliDocPath),
    readIfExists(src.skillPath),
    readIfExists(src.researchPath)
  ])

  const norm = (s: string | null): string => (s ?? '').replace(/\r\n/g, '\n')
  return {
    cliPath: dst.cliPath,
    skillPath: dst.skillPath,
    researchPath: dst.researchPath,
    cliDocPath: dst.cliDocPath,
    skill: norm(skill),
    research: norm(research),
    cliDoc: norm(cliDoc),
    skillCustomized: tplSkill !== null && norm(skill) !== norm(tplSkill),
    researchCustomized: tplResearch !== null && norm(research) !== norm(tplResearch)
  }
}

export async function saveAgentDoc(opts: AgentFilesOpts, target: AgentDocKey, content: string): Promise<AgentDocsState> {
  await ensureAgentFiles(opts)
  const dst = vaultPaths(opts.vaultPath)
  const file = target === 'research' ? dst.researchPath : dst.skillPath
  await atomicWrite(file, content.replace(/\r\n/g, '\n'))
  return readAgentDocs(opts)
}

export async function resetAgentDoc(opts: AgentFilesOpts, target: AgentDocKey): Promise<AgentDocsState> {
  await ensureAgentFiles(opts)
  const dst = vaultPaths(opts.vaultPath)
  const src = bundledPaths(opts.bundledRoot)
  const tpl = await readIfExists(target === 'research' ? src.researchPath : src.skillPath)
  if (tpl === null) throw new Error('未找到内置默认模板')
  await atomicWrite(target === 'research' ? dst.researchPath : dst.skillPath, tpl)
  return readAgentDocs(opts)
}
