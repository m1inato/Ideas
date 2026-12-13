import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { PromptKind, PromptRecord, SavePromptInput } from '../shared/types'
import { asString, asStringArray, mergeFrontmatter, parseDoc, stringifyDoc } from './frontmatter'
import { atomicWrite, hashContent, isInside, isSafeSegment, noteOwnDelete, type TrashFn } from './fsutil'

export interface PromptCtx {
  vaultPath: string
  trash: TrashFn
}

const PROMPT_KEYS = ['id', 'title', 'kind', 'tags', 'pinned', 'sourcePath', 'createdAt', 'updatedAt'] as const

function promptsDir(ctx: PromptCtx): string {
  return join(ctx.vaultPath, 'prompts')
}

function promptPath(ctx: PromptCtx, id: string): string {
  if (!isSafeSegment(id)) throw new Error('无效的 Prompt ID')
  const dir = resolve(promptsDir(ctx))
  const file = resolve(dir, `${id}.md`)
  if (!isInside(file, dir)) throw new Error('路径超出 prompts 目录')
  return file
}

function makeSlug(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'prompt'
}

function uniqueId(dir: string, title: string): string {
  const base = makeSlug(title)
  if (!existsSync(join(dir, `${base}.md`))) return base
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`
    if (!existsSync(join(dir, `${candidate}.md`))) return candidate
  }
  return `${base}-${Date.now().toString(36)}`
}

async function readPromptFile(filePath: string, id: string): Promise<PromptRecord | null> {
  try {
    const [raw, st] = await Promise.all([readFile(filePath, 'utf-8'), stat(filePath)])
    const { data, body } = parseDoc(raw)
    const fallbackIso = st.mtime.toISOString()
    const kind: PromptKind = data.kind === 'skill' ? 'skill' : 'prompt'
    return {
      id,
      title: asString(data.title) || id,
      kind,
      tags: asStringArray(data.tags),
      pinned: Boolean(data.pinned),
      sourcePath: asString(data.sourcePath),
      body: body.replace(/^\n/, ''),
      filePath,
      createdAt: asString(data.createdAt) || fallbackIso,
      updatedAt: asString(data.updatedAt) || fallbackIso,
      rev: hashContent(raw)
    }
  } catch {
    return null
  }
}

export async function listPrompts(ctx: PromptCtx): Promise<PromptRecord[]> {
  const dir = promptsDir(ctx)
  if (!existsSync(dir)) return []
  const entries = await readdir(dir, { withFileTypes: true })
  const items: PromptRecord[] = []
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md') || e.name.startsWith('.')) continue
    const id = e.name.slice(0, -3)
    if (!isSafeSegment(id)) continue
    const rec = await readPromptFile(join(dir, e.name), id)
    if (rec) items.push(rec)
  }
  items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, 'zh'))
  return items
}

export async function savePrompt(ctx: PromptCtx, input: SavePromptInput): Promise<PromptRecord> {
  const dir = promptsDir(ctx)
  await mkdir(dir, { recursive: true })
  const title = String(input.title ?? '').trim() || '未命名提示词'
  const id = input.id && isSafeSegment(input.id) ? input.id : uniqueId(dir, title)
  const file = promptPath(ctx, id)
  const now = new Date().toISOString()

  let existingData: Record<string, unknown> = {}
  let createdAt = now
  if (existsSync(file)) {
    try {
      const parsed = parseDoc(await readFile(file, 'utf-8'))
      existingData = parsed.data
      createdAt = asString(existingData.createdAt) || now
    } catch {
      existingData = {}
    }
  }

  const tags = Array.from(new Set((input.tags ?? []).map((t) => String(t).trim()).filter(Boolean)))
  const sourcePath = typeof input.sourcePath === 'string' && input.sourcePath.trim() ? input.sourcePath.trim() : undefined
  const kind: PromptKind = input.kind === 'skill' ? 'skill' : 'prompt'
  const pinned = Boolean(input.pinned)
  const body = String(input.body ?? '').replace(/\r\n/g, '\n')

  const fm = mergeFrontmatter(
    existingData,
    {
      id,
      title,
      kind,
      tags,
      pinned: pinned || undefined,
      sourcePath,
      createdAt,
      updatedAt: now
    },
    PROMPT_KEYS
  )

  const content = stringifyDoc(fm, body)
  const rev = await atomicWrite(file, content)
  return {
    id,
    title,
    kind,
    tags,
    pinned,
    sourcePath,
    body,
    filePath: file,
    createdAt,
    updatedAt: now,
    rev
  }
}

export async function deletePrompt(ctx: PromptCtx, id: string): Promise<boolean> {
  const file = promptPath(ctx, id)
  if (!existsSync(file)) return false
  noteOwnDelete(file)
  await ctx.trash(file)
  return true
}
