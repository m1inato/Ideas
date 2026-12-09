import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createNode,
  deleteCanvasItems,
  deleteProject,
  ensureVault,
  listProjects,
  loadProject,
  patchNode,
  revertChange,
  revertCanvasChange,
  saveNode,
  setProjectRepo,
  setViewport,
  updateCanvas
} from '../src/main/vault'
import type { CanvasState } from '../src/shared/types'
import { makeCtx, tempDir } from './helpers'

let root: string
let vault: string
let ctx: ReturnType<typeof makeCtx>
const P = 'vla-action-head'
const nodeFile = (id: string): string => join(vault, 'projects', P, 'nodes', `${id}.md`)

beforeEach(async () => {
  root = tempDir()
  vault = join(root, 'vault')
  ctx = makeCtx(vault)
  await ensureVault(ctx)
})

describe('starter project', () => {
  it('is not recreated after the user deletes it', async () => {
    expect((await listProjects(ctx)).map((p) => p.id)).toEqual([P])
    await deleteProject(ctx, P)
    expect(await listProjects(ctx)).toEqual([])
    await ensureVault(ctx)
    expect(await listProjects(ctx)).toEqual([])
  })

  it('is not seeded into an existing, non-empty folder', async () => {
    const other = join(root, 'my-obsidian')
    mkdirSync(other)
    writeFileSync(join(other, 'note.md'), '# mine')
    const c = makeCtx(other)
    await ensureVault(c)
    expect(await listProjects(c)).toEqual([])
  })

  it('deletes into the trash instead of removing files for good', async () => {
    await deleteProject(ctx, P)
    expect(readdirSync(ctx.trashDir).some((n) => n.endsWith(P))).toBe(true)
  })
})

describe('ids come from file / folder names', () => {
  it('a duplicated project folder is a separate project — deleting the copy keeps the original', async () => {
    cpSync(join(vault, 'projects', P), join(vault, 'projects', `${P} copy`), { recursive: true })
    const ids = (await listProjects(ctx)).map((p) => p.id).sort()
    expect(ids).toEqual([P, `${P} copy`])
    await deleteProject(ctx, `${P} copy`)
    expect(existsSync(join(vault, 'projects', P, 'project.yaml'))).toBe(true)
    await expect(loadProject(ctx, P)).resolves.toBeTruthy()
  })

  it('editing a duplicated node file never overwrites the original', async () => {
    const orig = readFileSync(nodeFile('n03-chunk-tactile'), 'utf-8')
    writeFileSync(nodeFile('n05-variant'), orig.replace(/## 核心设计[\s\S]*$/, '## 副本：ViT 触觉编码器\n'))
    const project = await loadProject(ctx, P)
    const ids = project!.nodes.map((n) => n.id)
    expect(new Set(ids).size).toBe(ids.length)
    await patchNode(ctx, P, 'n05-variant', { set: { title: '变体：ViT 触觉编码器' } })
    expect(readFileSync(nodeFile('n03-chunk-tactile'), 'utf-8')).toBe(orig)
    expect(readFileSync(nodeFile('n05-variant'), 'utf-8')).toMatch(/^id: n05-variant$/m)
  })

  it('a node file renamed in Finder keeps its children and canvas position', async () => {
    renameSync(nodeFile('n03-chunk-tactile'), nodeFile('n03-tactile'))
    const project = await loadProject(ctx, P)
    const child = project!.nodes.find((n) => n.id === 'n04-sim2real')!
    expect(child.parents).toEqual(['n03-tactile'])
    expect(project!.canvas.positions['n03-tactile']).toEqual({ x: 480, y: 520 })
    // Writing the child heals the reference on disk
    await patchNode(ctx, P, 'n04-sim2real', { set: { status: 'promising' } })
    expect(readFileSync(nodeFile('n04-sim2real'), 'utf-8')).toMatch(/- n03-tactile/)
  })

  it('rejects path-like ids', async () => {
    await expect(patchNode(ctx, P, '../../x', { set: { title: 'x' } })).rejects.toThrow()
    await expect(deleteProject(ctx, '..')).rejects.toThrow()
    await expect(updateCanvas(ctx, '../projects', { direction: 'TB' })).rejects.toThrow()
  })
})

describe('writes preserve what Ideas does not own', () => {
  it('keeps unknown frontmatter keys and their order', async () => {
    const f = nodeFile('n01-baseline')
    writeFileSync(f, readFileSync(f, 'utf-8').replace(/^---\n/, '---\npriority: high\naliases:\n  - DP baseline\n'))
    await patchNode(ctx, P, 'n01-baseline', { set: { status: 'promising' } })
    const after = readFileSync(f, 'utf-8')
    expect(after).toMatch(/^---\npriority: high\naliases:\n {2}- DP baseline\nid: n01-baseline/)
    expect(after).toMatch(/status: promising/)
    expect(after).toContain('## 基线设定')
  })

  it('field patches apply to the file as it is now (no stale whole-node overwrite)', async () => {
    const f = nodeFile('n04-sim2real')
    writeFileSync(f, `${readFileSync(f, 'utf-8')}\n## Agent 追加\n真机 17/20\n`)
    await patchNode(ctx, P, 'n04-sim2real', { set: { status: 'promising' } })
    expect(readFileSync(f, 'utf-8')).toContain('Agent 追加')
  })

  it('never folds long values into multi-line YAML', async () => {
    const long = `/Users/someone/${'very-long-folder-name/'.repeat(6)}repo`
    await setProjectRepo(ctx, P, long)
    expect(readFileSync(join(vault, 'projects', P, 'project.yaml'), 'utf-8')).toContain(`gitRepoPath: ${long}\n`)
    const reason = '原因'.repeat(80)
    await patchNode(ctx, P, 'n02-flow-matching', { set: { failureReason: reason } })
    expect(readFileSync(nodeFile('n02-flow-matching'), 'utf-8')).toContain(`failureReason: ${reason}\n`)
  })

  it('creates increasing node ids without collisions after deletions', async () => {
    await deleteCanvasItems(ctx, P, { nodeIds: ['n02-flow-matching'] })
    const res = await createNode(ctx, { projectId: P, title: 'New idea', type: 'hypothesis' })
    expect(res.nodeId).toBe('n05-new-idea')
  })

  it('refuses cycles', async () => {
    await expect(patchNode(ctx, P, 'n01-baseline', { addParents: ['n04-sim2real'] })).rejects.toThrow('循环')
  })
})

describe('undo / redo only touches what the action changed', () => {
  it('undoing a node creation does not delete nodes an agent created meanwhile', async () => {
    const created = await createNode(ctx, { projectId: P, title: 'tmp', type: 'experiment', parents: ['n01-baseline'], position: { x: 1, y: 2 } })
    writeFileSync(nodeFile('n09-agent'), '---\nid: n09-agent\ntitle: Agent idea\nparents: [n04-sim2real]\n---\nlong analysis\n')
    const f4 = nodeFile('n04-sim2real')
    writeFileSync(f4, `${readFileSync(f4, 'utf-8')}\n## Agent 结论\n`)
    const res = await revertChange(ctx, P, created.record)
    expect(res.conflicts).toEqual([])
    expect(existsSync(nodeFile(created.nodeId))).toBe(false)
    expect(existsSync(nodeFile('n09-agent'))).toBe(true)
    expect(readFileSync(f4, 'utf-8')).toContain('Agent 结论')
    expect(res.project.canvas.positions[created.nodeId]).toBeUndefined()
    // redo
    const redo = await revertChange(ctx, P, res.record)
    expect(existsSync(nodeFile(created.nodeId))).toBe(true)
    expect(redo.project.canvas.positions[created.nodeId]).toEqual({ x: 1, y: 2 })
  })

  it('reports a conflict instead of reverting a node edited elsewhere afterwards', async () => {
    const res = await patchNode(ctx, P, 'n02-flow-matching', { set: { status: 'active' } })
    const f = nodeFile('n02-flow-matching')
    const edited = `${readFileSync(f, 'utf-8')}\nexternal edit\n`
    writeFileSync(f, edited)
    const undo = await revertChange(ctx, P, res.record)
    expect(undo.conflicts).toEqual(['分支 A: 4-step Flow Matching Action Head'])
    expect(readFileSync(f, 'utf-8')).toBe(edited)
  })

  it('round-trips a delete (node, child links, canvas position, unknown keys)', async () => {
    const f3 = nodeFile('n03-chunk-tactile')
    writeFileSync(f3, readFileSync(f3, 'utf-8').replace(/^---\n/, '---\nowner: me\n'))
    const del = await deleteCanvasItems(ctx, P, { nodeIds: ['n03-chunk-tactile'] })
    expect(existsSync(f3)).toBe(false)
    expect(del.project.nodes.find((n) => n.id === 'n04-sim2real')!.parents).toEqual([])
    const undo = await revertChange(ctx, P, del.record)
    expect(undo.conflicts).toEqual([])
    expect(readFileSync(f3, 'utf-8')).toMatch(/^owner: me$/m)
    expect(undo.project.nodes.find((n) => n.id === 'n04-sim2real')!.parents).toEqual(['n03-chunk-tactile'])
    expect(undo.project.canvas.positions['n03-chunk-tactile']).toEqual({ x: 480, y: 520 })
    await revertChange(ctx, P, undo.record)
    expect(existsSync(f3)).toBe(false)
  })
})

describe('editor save conflict detection', () => {
  it('refuses to overwrite a node changed on disk since it was opened, unless forced', async () => {
    const project = await loadProject(ctx, P)
    const node = project!.nodes.find((n) => n.id === 'n01-baseline')!
    const f = nodeFile('n01-baseline')
    writeFileSync(f, `${readFileSync(f, 'utf-8')}\nagent line\n`)
    const res = await saveNode(ctx, P, { ...node, body: 'mine' }, node.rev)
    expect(res.ok).toBe(false)
    expect(readFileSync(f, 'utf-8')).toContain('agent line')
    const forced = await saveNode(ctx, P, { ...node, body: 'mine' }, node.rev, true)
    expect(forced.ok).toBe(true)
    expect(readFileSync(f, 'utf-8')).toContain('mine')
  })
})

describe('canvas', () => {
  it('reverting one change keeps later unrelated changes', () => {
    const base: CanvasState = { positions: {}, pinnedPapers: [], collapsedNodes: [], sections: [], direction: 'LR' }
    const afterA: CanvasState = { ...base, pinnedPapers: ['A'] }
    const current: CanvasState = { ...base, pinnedPapers: ['A', 'B'], positions: { x: { x: 1, y: 1 } } }
    const out = revertCanvasChange(current, base, afterA)
    expect(out.pinnedPapers).toEqual(['B'])
    expect(out.positions).toEqual({ x: { x: 1, y: 1 } })
  })

  it('viewport saves never revert concurrent canvas edits', async () => {
    await Promise.all([
      updateCanvas(ctx, P, { positions: { 'n01-baseline': { x: 999, y: 999 } } }),
      setViewport(ctx, P, { x: 10, y: 20, zoom: 1.5 })
    ])
    const project = await loadProject(ctx, P)
    expect(project!.canvas.positions['n01-baseline']).toEqual({ x: 999, y: 999 })
    expect(project!.canvas.viewport).toEqual({ x: 10, y: 20, zoom: 1.5 })
  })
})
