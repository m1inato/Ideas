import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, resolve } from 'node:path'
import { isInside, resolveInside } from './fsutil'
import type { CanvasNodePosition, CreateNodeResult } from '../shared/types'
import { sourceOf } from '../shared/research'
import { proseMatches } from '../shared/mdLiterals'
import { createNode, loadProject, withVaultLock, saveProjectAsset, type VaultCtx } from './vault'

export async function readMarkdown(path: string) {
  const bytes = await readFile(path)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  if (text.includes('\0')) throw new Error('请提供 UTF-8 Markdown')
  return text
}

/** Preserve the source including any author frontmatter as opaque document
 * content. Never interpret imported parents, status, or a claimed node ID. */
async function importDocument(ctx: VaultCtx, project: string, sourcePath: string) {
  const body = await readMarkdown(sourcePath)
  const title = /^#\s+(.+)$/m.exec(body)?.[1].trim() || basename(sourcePath, extname(sourcePath))
  const unresolved = new Set<string>()
  const sourceAssets: Record<string, string> = Object.create(null)
  const root = dirname(sourcePath)
  const links = /(!?)\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))|^\s*\[[^\]]+\]:\s*(\S+)/gm
  for (const [, image, angled, inline, ref] of proseMatches(body, links)) {
    const href = angled || inline || ref
    if (/^(?:[a-z][\w+.-]*:|#|\/\/)/i.test(href)) continue
    try {
      const relative = decodeURIComponent(href.split(/[?#]/)[0])
      const path = await realpath(resolve(root, relative))
      const info = await stat(path)
      // Only embed light local images within the chosen report's directory.
      if (image && !sourceAssets[relative] && isInside(path, root) && info.isFile() &&
          info.size <= 20 * 1024 ** 2 && /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(path)) {
        await resolveInside(ctx.vaultPath, 'projects/' + project + '/assets')
        sourceAssets[relative] = await saveProjectAsset(ctx, project, await readFile(path), extname(path), basename(path))
      }
    } catch {
      unresolved.add(href)
    }
  }
  return { title, body, sourcePath, sourceAssets, unresolved: [...unresolved] }
}

export async function importIdea(ctx: VaultCtx, projectId: string, path: string,
  options: { title?: string; summary?: string; position?: CanvasNodePosition } = {}
): Promise<CreateNodeResult & { existed: boolean }> {
  return withVaultLock(ctx, async () => {
    const project = await loadProject(ctx, projectId)
    if (!project) throw new Error('课题不存在，请重新选择')
    const source = await realpath(path)
    const prior = project.nodes.find((n) => sourceOf(n) === source && !n.extra?.derivedFrom)
    if (prior) return {
      existed: true, project, nodeId: prior.id, record: { projectId, label: '已导入', nodes: [] }
    }
    const doc = await importDocument(ctx, projectId, source)
    const result = await createNode(ctx, { ...doc, type: 'hypothesis', projectId, title: options.title?.trim() || doc.title,
      summary: options.summary, position: options.position })
    return { ...result, existed: false }
  })
}
