import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings } from '../shared/types'

const SETTINGS_FILE = () => join(app.getPath('userData'), 'settings.json')

export function defaultSettings(): AppSettings {
  return {
    vaultPath: join(homedir(), 'Documents', 'ResearchVault'),
    shioriPath: join(homedir(), 'Documents', 'Shiori'),
    theme: 'dark'
  }
}

export function loadSettings(): AppSettings {
  const defaults = defaultSettings()
  const file = SETTINGS_FILE()
  if (!existsSync(file)) return defaults
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<AppSettings>
    return {
      vaultPath: raw.vaultPath || defaults.vaultPath,
      shioriPath: raw.shioriPath || defaults.shioriPath,
      theme: raw.theme || defaults.theme
    }
  } catch {
    return defaults
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next: AppSettings = { ...loadSettings(), ...patch }
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(SETTINGS_FILE(), JSON.stringify(next, null, 2), 'utf-8')
  return next
}
