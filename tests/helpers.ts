import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { VaultCtx } from '../src/main/vault'

export function tempDir(prefix = 'ideas-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

/** Fake system Trash: moves items into <root>/.test-trash so tests can assert nothing is lost. */
export function makeCtx(vaultPath: string, trusted: string[] = []): VaultCtx & { trashDir: string } {
  const trashDir = join(vaultPath, '..', `${basename(vaultPath)}-trash`)
  mkdirSync(trashDir, { recursive: true })
  return {
    vaultPath,
    trashDir,
    trash: async (p: string) => {
      renameSync(p, join(trashDir, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${basename(p)}`))
    },
    isRepoTrusted: (p: string) => trusted.includes(p)
  }
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' })
}

export function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
}
