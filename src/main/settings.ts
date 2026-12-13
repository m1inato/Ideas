import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AppSettings, StylePreset, ThemeMode } from '../shared/types'
import { atomicWrite } from './fsutil'

interface StoredSettings extends AppSettings {
  /**
   * Code folders the user picked (or explicitly authorised) on this machine. Only these can be
   * read / written through IPC — a path written into project.yaml is not enough.
   * `undefined` means "settings from a version before this list existed".
   */
  trustedRepos?: string[]
}

const THEMES: ThemeMode[] = ['system', 'light', 'dark', 'sepia']
const STYLES: StylePreset[] = ['classic', 'journal', 'archive1999']
const settingsFile = (): string => join(app.getPath('userData'), 'settings.json')

let cache: StoredSettings | null = null

export function defaultSettings(): AppSettings {
  return {
    vaultPath: join(homedir(), 'Documents', 'ResearchVault'),
    shioriPath: join(homedir(), 'Documents', 'Shiori'),
    theme: 'dark',
    style: 'classic',
    showCardMedia: true
  }
}

function load(): StoredSettings {
  if (cache) return cache
  const defaults = defaultSettings()
  let raw: Partial<StoredSettings> = {}
  try {
    if (existsSync(settingsFile())) raw = JSON.parse(readFileSync(settingsFile(), 'utf-8')) as Partial<StoredSettings>
  } catch {
    raw = {}
  }
  cache = {
    vaultPath: typeof raw.vaultPath === 'string' && raw.vaultPath ? raw.vaultPath : defaults.vaultPath,
    shioriPath: typeof raw.shioriPath === 'string' && raw.shioriPath ? raw.shioriPath : defaults.shioriPath,
    theme: THEMES.includes(raw.theme as ThemeMode) ? (raw.theme as ThemeMode) : defaults.theme,
    style: STYLES.includes(raw.style as StylePreset) ? (raw.style as StylePreset) : defaults.style,
    showCardMedia: typeof raw.showCardMedia === 'boolean' ? raw.showCardMedia : defaults.showCardMedia,
    trustedRepos: Array.isArray(raw.trustedRepos) ? raw.trustedRepos.filter((p) => typeof p === 'string') : undefined
  }
  return cache
}

async function persist(next: StoredSettings): Promise<void> {
  cache = next
  await atomicWrite(settingsFile(), JSON.stringify(next, null, 2))
}

export function loadSettings(): AppSettings {
  const { vaultPath, shioriPath, theme, style, showCardMedia } = load()
  return { vaultPath, shioriPath, theme, style, showCardMedia }
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const cur = load()
  const next: StoredSettings = { ...cur }
  if (typeof patch.vaultPath === 'string' && patch.vaultPath) next.vaultPath = patch.vaultPath
  if (typeof patch.shioriPath === 'string' && patch.shioriPath) next.shioriPath = patch.shioriPath
  if (patch.theme && THEMES.includes(patch.theme)) next.theme = patch.theme
  if (patch.style && STYLES.includes(patch.style)) next.style = patch.style
  if (typeof patch.showCardMedia === 'boolean') next.showCardMedia = patch.showCardMedia
  await persist(next)
  return loadSettings()
}

export function isRepoTrusted(repoPath: string): boolean {
  if (!repoPath) return false
  const target = resolve(repoPath)
  return (load().trustedRepos ?? []).some((p) => resolve(p) === target)
}

export function trustedRepos(): string[] {
  return [...(load().trustedRepos ?? [])]
}

export async function trustRepo(repoPath: string): Promise<void> {
  if (isRepoTrusted(repoPath)) return
  const cur = load()
  await persist({ ...cur, trustedRepos: [...(cur.trustedRepos ?? []), resolve(repoPath)] })
}

/**
 * One-time upgrade: folders bound with an older version were all chosen through the folder picker,
 * so they are trusted once. Afterwards only the picker / explicit authorisation adds entries.
 */
export async function migrateTrustedRepos(boundRepoPaths: string[]): Promise<void> {
  const cur = load()
  if (cur.trustedRepos !== undefined) return
  await persist({ ...cur, trustedRepos: Array.from(new Set(boundRepoPaths.map((p) => resolve(p)))) })
}
