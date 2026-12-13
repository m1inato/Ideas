import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deletePrompt, listPrompts, savePrompt, type PromptCtx } from '../src/main/prompts'

const dirs: string[] = []
async function makeCtx(): Promise<{ ctx: PromptCtx; trashed: string[]; vaultPath: string }> {
  const vaultPath = await mkdtemp(join(tmpdir(), 'ideas-prompts-'))
  dirs.push(vaultPath)
  const trashed: string[] = []
  const ctx: PromptCtx = {
    vaultPath,
    trash: async (p) => {
      trashed.push(p)
      await rm(p, { force: true })
    }
  }
  return { ctx, trashed, vaultPath }
}

afterEach(async () => {
  while (dirs.length) {
    await rm(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('prompts vault storage', () => {
  it('returns empty list before prompts folder exists and round-trips prompts and skills with pin sorting', async () => {
    const { ctx } = await makeCtx()
    expect(await listPrompts(ctx)).toEqual([])

    const p1 = await savePrompt(ctx, {
      title: '审稿意见反驳',
      kind: 'prompt',
      tags: ['writing', 'rebuttal'],
      body: '请逐条检查审稿意见中的事实误差并给出克制回应。'
    })
    const p2 = await savePrompt(ctx, {
      title: '文献精读 Skill',
      kind: 'skill',
      tags: ['paper'],
      pinned: true,
      sourcePath: '/Users/demo/skills/paper/SKILL.md',
      body: '先读方法与实验限制，再对比当前方案。'
    })

    const list = await listPrompts(ctx)
    expect(list.map((x) => x.id)).toEqual([p2.id, p1.id])
    expect(list[0].pinned).toBe(true)
    expect(list[0].kind).toBe('skill')
    expect(list[0].sourcePath).toBe('/Users/demo/skills/paper/SKILL.md')
    expect(list[1].tags).toEqual(['writing', 'rebuttal'])
  })

  it('preserves unknown frontmatter keys on update and moves deleted prompt to trash', async () => {
    const { ctx, trashed } = await makeCtx()
    const created = await savePrompt(ctx, {
      title: '实验复盘',
      kind: 'prompt',
      tags: ['exp'],
      body: '第一版正文'
    })

    const raw = await readFile(created.filePath, 'utf-8')
    await writeFile(created.filePath, raw.replace('kind: prompt\n', 'kind: prompt\ncustomField: keep-me\n'), 'utf-8')

    const updated = await savePrompt(ctx, {
      id: created.id,
      title: '实验复盘 v2',
      kind: 'prompt',
      tags: ['exp', 'rl'],
      body: '第二版正文'
    })
    expect(updated.title).toBe('实验复盘 v2')
    const afterRaw = await readFile(updated.filePath, 'utf-8')
    expect(afterRaw).toContain('customField: keep-me')

    const removed = await deletePrompt(ctx, created.id)
    expect(removed).toBe(true)
    expect(trashed).toEqual([created.filePath])
    expect(await listPrompts(ctx)).toEqual([])
  })

  it('rejects path traversal ids', async () => {
    const { ctx } = await makeCtx()
    await expect(deletePrompt(ctx, '../outside')).rejects.toThrow()
  })
})
