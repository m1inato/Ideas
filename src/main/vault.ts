import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import matter from 'gray-matter'
import yaml from 'js-yaml'
import type {
  CanvasState,
  CreateNodeInput,
  MediaAttachment,
  MetricEntry,
  NodeStatus,
  NodeType,
  PaperIdeaFields,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  ResearchNode,
  SavePaperIdeaInput
} from '../shared/types'
import { loadShioriPapers } from './shiori'

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return base || `item-${Date.now().toString(36)}`
}

function safeFileId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function emptyIdea(): PaperIdeaFields {
  return {
    coreProblem: '',
    keyMechanism: '',
    limitations: '',
    reusableComponents: ''
  }
}

function defaultCanvas(): CanvasState {
  return {
    positions: {},
    pinnedPapers: [],
    collapsedNodes: [],
    sections: [],
    direction: 'LR'
  }
}

export function ensureVault(vaultPath: string): void {
  const papersDir = join(vaultPath, 'papers')
  const projectsDir = join(vaultPath, 'projects')
  mkdirSync(papersDir, { recursive: true })
  mkdirSync(projectsDir, { recursive: true })

  // Seed one starter research project on first launch so the user immediately sees the branching workflow
  const existingProjects = readdirSync(projectsDir).filter((d) => !d.startsWith('.'))
  if (existingProjects.length === 0) {
    seedStarterProject(vaultPath)
  }
}

function seedStarterProject(vaultPath: string): void {
  const projectId = 'vla-action-head'
  const projDir = join(vaultPath, 'projects', projectId)
  const nodesDir = join(projDir, 'nodes')
  mkdirSync(nodesDir, { recursive: true })

  const now = new Date().toISOString()
  const projectMeta = {
    id: projectId,
    title: 'VLA Action Head 探索（示例课题）',
    description: '对比不同动作生成头在高频桌面操作任务中的平滑性与泛化表现，可直接修改或删除此示例。',
    coreIdea: '在 Action Chunking 中引入腕部触觉特征与指数加权时序集成，解决高频接触操作中的抖动与滞后问题。',
    status: 'experimenting',
    papers: [],
    tags: ['VLA', 'Embodied AI', 'Action Head'],
    gitRepoPath: '',
    createdAt: now,
    updatedAt: now
  }
  writeFileSync(join(projDir, 'project.yaml'), yaml.dump(projectMeta), 'utf-8')

  const starterNodes: Omit<ResearchNode, 'filePath'>[] = [
    {
      id: 'n01-baseline',
      projectId,
      title: 'Baseline: Diffusion Policy Action Head',
      type: 'milestone',
      status: 'active',
      parents: [],
      papers: [],
      metrics: [
        { key: 'Success Rate', value: '68.0%' },
        { key: 'Infer Hz', value: '12 Hz' }
      ],
      media: [],
      body: `## 基线设定
采用标准 DDIM 16-step Diffusion Action Head，输入为多视角 RGB + 本体感知状态。

## 观察到的瓶颈
- 推理频率偏低，高频接触任务（插拔/叠衣）出现相位滞后。
- 长时域 Chunk 边界处存在动作跳变。

## 下一步分叉方向
1. 分支 A：改用 Flow Matching 降低采样步数。
2. 分支 B：保留 Chunking，引入触觉状态条件与时序平滑约束。`,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'n02-flow-matching',
      projectId,
      title: '分支 A: 4-step Flow Matching Action Head',
      type: 'experiment',
      status: 'abandoned',
      parents: ['n01-baseline'],
      papers: [],
      failureReason: '4 步欧拉积分在高频接触段产生末端抖动，增大平滑项后成功率反降',
      metrics: [
        { key: 'Success Rate', value: '61.5%', delta: '-6.5%' },
        { key: 'Infer Hz', value: '35 Hz', delta: '+23 Hz' }
      ],
      media: [],
      body: `## 假设
用线性插值路径的 Flow Matching 替换 DDIM，将采样步数从 16 降至 4。

## 与 LLM Agent 讨论摘要
- Q: 步数降到 4 后是否需要改用 midpoint solver 或增加速度损失？
- A: 建议先在 Sim 中测 4/8/16 步敏感度，并观察末端加速度曲线。

## 实验结论（Dead-end 记录）
推理速度提升明显，但接触切换瞬间加速度尖峰增大；加入二阶差分惩罚后抓取精度下降。暂放弃纯 4-step 方案，留作论文 Ablation 对照。`,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'n03-chunk-tactile',
      projectId,
      title: '分支 B: Action Chunking + 触觉条件编码',
      type: 'hypothesis',
      status: 'promising',
      parents: ['n01-baseline'],
      papers: [],
      metrics: [
        { key: 'Success Rate', value: '76.5%', delta: '+8.5%' },
        { key: 'Infer Hz', value: '18 Hz' }
      ],
      media: [],
      body: `## 核心设计
在 Cross-Attention 条件中显式注入历史 4 帧的腕部力/触觉特征，并对重叠 Chunk 采用指数加权 Temporal Ensembling。

## 阶段结果
- 接触类任务成功率提升至 76.5%。
- 物体滑移恢复能力明显改善。`,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'n04-sim2real',
      projectId,
      title: 'Sim2Real 域随机化与延迟补偿验证',
      type: 'discussion',
      status: 'active',
      parents: ['n03-chunk-tactile'],
      papers: [],
      metrics: [{ key: 'Target', value: 'Real Robot 20 trials' }],
      media: [],
      body: `## 当前讨论问题
真机控制链路存在约 35ms 观测延迟，计划在训练期加入随机观测滞后（1–2 control steps）并测试动作预测偏移。

## 待执行实验清单
- [ ] 在仿真器中注入 20–50ms 随机延迟测试鲁棒性
- [ ] 绑定实验代码仓分支并记录对应 Commit Diff
- [ ] 录制真机 rollout 视频挂载到本节点`,
      createdAt: now,
      updatedAt: now
    }
  ]

  for (const node of starterNodes) {
    const filePath = join(nodesDir, `${node.id}.md`)
    writeNodeFile(filePath, { ...node, filePath })
  }

  const canvas: CanvasState = {
    positions: {
      'n01-baseline': { x: 60, y: 180 },
      'n02-flow-matching': { x: 430, y: 40 },
      'n03-chunk-tactile': { x: 430, y: 310 },
      'n04-sim2real': { x: 800, y: 310 }
    },
    pinnedPapers: [],
    collapsedNodes: [],
    direction: 'LR'
  }
  writeFileSync(join(projDir, 'canvas.json'), JSON.stringify(canvas, null, 2), 'utf-8')
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v)
    }
    return out as T
  }
  return value
}

function serializePaperMarkdown(input: SavePaperIdeaInput): string {
  const frontmatter: Record<string, unknown> = stripUndefined({
    id: input.id,
    title: input.title,
    ...(input.titleZh ? { titleZh: input.titleZh } : {}),
    ...(input.authors && input.authors.length > 0 ? { authors: input.authors } : {}),
    ...(input.venue ? { venue: input.venue } : {}),
    ...(input.year ? { year: input.year } : {}),
    ...(input.arxiv ? { arxiv: input.arxiv } : {}),
    tags: input.tags,
    coreProblem: input.idea.coreProblem,
    keyMechanism: input.idea.keyMechanism,
    limitations: input.idea.limitations,
    reusableComponents: input.idea.reusableComponents,
    updatedAt: new Date().toISOString()
  })
  return matter.stringify(input.notesBody || '', frontmatter)
}

export function loadPapers(vaultPath: string, shioriPath: string): PaperRecord[] {
  ensureVault(vaultPath)
  const papersDir = join(vaultPath, 'papers')

  // Load vault paper notes first into map
  const vaultMap = new Map<
    string,
    {
      data: Record<string, unknown>
      body: string
      filePath: string
    }
  >()

  for (const file of readdirSync(papersDir)) {
    if (!file.endsWith('.md')) continue
    const filePath = join(papersDir, file)
    try {
      const parsed = matter(readFileSync(filePath, 'utf-8'))
      const data = parsed.data as Record<string, unknown>
      const id = String(data.id || file.replace(/\.md$/, ''))
      vaultMap.set(id, { data, body: parsed.content.trim(), filePath })
    } catch {
      // skip invalid file
    }
  }

  const merged = new Map<string, PaperRecord>()

  // 1. Shiori papers (read-only metadata + overlaid vault Idea notes)
  const shioriPapers = loadShioriPapers(shioriPath)
  for (const sp of shioriPapers) {
    const v = vaultMap.get(sp.id) || (sp.arxiv ? vaultMap.get(sp.arxiv) : undefined)
    const vData = v?.data || {}
    const tags = Array.isArray(vData.tags)
      ? (vData.tags as unknown[]).map(String)
      : sp.tags

    merged.set(sp.id, {
      id: sp.id,
      source: 'shiori',
      title: String(vData.title || sp.title),
      titleZh: (vData.titleZh ? String(vData.titleZh) : sp.titleZh) || undefined,
      authors: sp.authors,
      venue: (vData.venue ? String(vData.venue) : sp.venue) || undefined,
      year: (vData.year ? String(vData.year) : sp.year) || undefined,
      arxiv: (vData.arxiv ? String(vData.arxiv) : sp.arxiv) || undefined,
      abstract: sp.abstract,
      tags,
      progress: sp.progress,
      shioriDir: sp.shioriDir,
      thumbPath: sp.thumbPath,
      pdfPath: sp.pdfPath,
      shioriSummary: sp.summaryMd,
      idea: {
        coreProblem: String(vData.coreProblem || ''),
        keyMechanism: String(vData.keyMechanism || ''),
        limitations: String(vData.limitations || ''),
        reusableComponents: String(vData.reusableComponents || '')
      },
      notesBody: v?.body || '',
      hasVaultNote: Boolean(v),
      vaultFilePath: v?.filePath,
      updatedAt: vData.updatedAt ? String(vData.updatedAt) : undefined
    })
  }

  // 2. Standalone Vault papers not present in Shiori
  for (const [id, v] of vaultMap.entries()) {
    if (merged.has(id)) continue
    // Also skip if matched via arxiv on a Shiori entry
    const matchedByArxiv = Array.from(merged.values()).some((p) => p.arxiv && p.arxiv === id)
    if (matchedByArxiv) continue

    const d = v.data
    merged.set(id, {
      id,
      source: 'vault',
      title: String(d.title || id),
      titleZh: d.titleZh ? String(d.titleZh) : undefined,
      authors: Array.isArray(d.authors) ? d.authors.map(String) : [],
      venue: d.venue ? String(d.venue) : undefined,
      year: d.year ? String(d.year) : undefined,
      arxiv: d.arxiv ? String(d.arxiv) : undefined,
      abstract: d.abstract ? String(d.abstract) : undefined,
      tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
      idea: {
        coreProblem: String(d.coreProblem || ''),
        keyMechanism: String(d.keyMechanism || ''),
        limitations: String(d.limitations || ''),
        reusableComponents: String(d.reusableComponents || '')
      },
      notesBody: v.body,
      hasVaultNote: true,
      vaultFilePath: v.filePath,
      updatedAt: d.updatedAt ? String(d.updatedAt) : undefined
    })
  }

  return Array.from(merged.values()).sort((a, b) => {
    // Papers with Idea notes first, then by year/title
    if (a.hasVaultNote !== b.hasVaultNote) return a.hasVaultNote ? -1 : 1
    return (b.updatedAt || b.year || '').localeCompare(a.updatedAt || a.year || '')
  })
}

export function savePaperIdea(vaultPath: string, shioriPath: string, input: SavePaperIdeaInput): PaperRecord {
  ensureVault(vaultPath)
  const filePath = join(vaultPath, 'papers', `${safeFileId(input.id)}.md`)
  writeFileSync(filePath, serializePaperMarkdown(input), 'utf-8')
  const all = loadPapers(vaultPath, shioriPath)
  const found = all.find((p) => p.id === input.id)
  if (!found) {
    return {
      id: input.id,
      source: 'vault',
      title: input.title,
      titleZh: input.titleZh,
      authors: input.authors || [],
      venue: input.venue,
      year: input.year,
      arxiv: input.arxiv,
      tags: input.tags,
      idea: input.idea,
      notesBody: input.notesBody,
      hasVaultNote: true,
      vaultFilePath: filePath,
      updatedAt: new Date().toISOString()
    }
  }
  return found
}

export async function fetchArxivMetadata(rawInput: string): Promise<{
  id: string
  title: string
  authors: string[]
  year: string
  arxiv: string
  abstract: string
}> {
  const cleaned = rawInput.trim()
  const match = cleaned.match(/(\d{4}\.\d{4,5}(?:v\d+)?)/)
  const arxivId = match ? match[1] : cleaned
  if (!arxivId) throw new Error('请输入有效的 arXiv 编号或链接（例如 2310.06825）')

  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`arXiv 请求失败 (${res.status})`)
  const xml = await res.text()

  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/)
  if (!entryMatch) throw new Error(`未找到 arXiv 论文: ${arxivId}`)
  const entry = entryMatch[1]

  const getTag = (tag: string): string => {
    const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`))
    return m ? m[1].replace(/\s+/g, ' ').trim() : ''
  }

  const title = getTag('title')
  const summary = getTag('summary')
  const published = getTag('published')
  const year = published ? published.slice(0, 4) : ''
  const authors = Array.from(entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)).map((m) =>
    m[1].replace(/\s+/g, ' ').trim()
  )

  return {
    id: arxivId.replace(/v\d+$/, ''),
    title: title || arxivId,
    authors,
    year,
    arxiv: arxivId.replace(/v\d+$/, ''),
    abstract: summary
  }
}

function writeNodeFile(filePath: string, node: ResearchNode): void {
  const cleanMetrics = node.metrics.map((m) => ({
    key: m.key,
    value: m.value,
    ...(m.delta ? { delta: m.delta } : {})
  }))
  const frontmatter: Record<string, unknown> = stripUndefined({
    id: node.id,
    title: node.title,
    type: node.type,
    status: node.status,
    parents: node.parents,
    papers: node.papers,
    ...(node.gitBranch ? { gitBranch: node.gitBranch } : {}),
    ...(node.gitCommit ? { gitCommit: node.gitCommit } : {}),
    ...(node.wandbUrl ? { wandbUrl: node.wandbUrl } : {}),
    ...(node.failureReason ? { failureReason: node.failureReason } : {}),
    ...(cleanMetrics.length > 0 ? { metrics: cleanMetrics } : {}),
    ...(node.media.length > 0 ? { media: node.media } : {}),
    createdAt: node.createdAt,
    updatedAt: node.updatedAt
  })
  const content = matter.stringify(node.body || '', frontmatter)
  writeFileSync(filePath, content, 'utf-8')
}

function parseNodeFile(filePath: string, projectId: string): ResearchNode | null {
  try {
    const raw = readFileSync(filePath, 'utf-8')
    const parsed = matter(raw)
    const d = parsed.data as Record<string, unknown>
    const id = String(d.id || filePath.split('/').pop()?.replace(/\.md$/, '') || '')
    const parents = Array.isArray(d.parents)
      ? d.parents.map(String)
      : d.parent
        ? [String(d.parent)]
        : []
    const papers = Array.isArray(d.papers) ? d.papers.map(String) : []
    const metrics: MetricEntry[] = Array.isArray(d.metrics)
      ? (d.metrics as Record<string, unknown>[]).map((m) => ({
          key: String(m.key || ''),
          value: String(m.value || ''),
          ...(m.delta ? { delta: String(m.delta) } : {})
        }))
      : []
    const media: MediaAttachment[] = Array.isArray(d.media)
      ? (d.media as Record<string, unknown>[]).map((m) => ({
          label: String(m.label || ''),
          path: String(m.path || ''),
          kind: (m.kind === 'video' || m.kind === 'link' ? m.kind : 'image') as 'image' | 'video' | 'link'
        }))
      : []

    return {
      id,
      projectId,
      title: String(d.title || id),
      type: (['hypothesis', 'discussion', 'experiment', 'milestone'].includes(String(d.type))
        ? String(d.type)
        : 'hypothesis') as NodeType,
      status: (['active', 'promising', 'paused', 'abandoned', 'merged'].includes(String(d.status))
        ? String(d.status)
        : 'active') as NodeStatus,
      parents,
      papers,
      gitBranch: d.gitBranch ? String(d.gitBranch) : undefined,
      gitCommit: d.gitCommit ? String(d.gitCommit) : undefined,
      wandbUrl: d.wandbUrl ? String(d.wandbUrl) : undefined,
      failureReason: d.failureReason ? String(d.failureReason) : undefined,
      metrics,
      media,
      body: parsed.content.trim(),
      filePath,
      createdAt: d.createdAt ? String(d.createdAt) : new Date().toISOString(),
      updatedAt: d.updatedAt ? String(d.updatedAt) : new Date().toISOString()
    }
  } catch {
    return null
  }
}

export function loadProjects(vaultPath: string): ProjectRecord[] {
  ensureVault(vaultPath)
  const projectsDir = join(vaultPath, 'projects')
  const projects: ProjectRecord[] = []

  for (const folder of readdirSync(projectsDir)) {
    if (folder.startsWith('.')) continue
    const dirPath = join(projectsDir, folder)
    const metaFile = join(dirPath, 'project.yaml')
    if (!existsSync(metaFile)) continue

    try {
      const meta = (yaml.load(readFileSync(metaFile, 'utf-8')) || {}) as Record<string, unknown>
      const id = String(meta.id || folder)
      const nodesDir = join(dirPath, 'nodes')
      mkdirSync(nodesDir, { recursive: true })

      const nodes: ResearchNode[] = []
      for (const file of readdirSync(nodesDir)) {
        if (!file.endsWith('.md')) continue
        const node = parseNodeFile(join(nodesDir, file), id)
        if (node) nodes.push(node)
      }
      nodes.sort((a, b) => a.createdAt.localeCompare(b.createdAt))

      let canvas = defaultCanvas()
      const canvasFile = join(dirPath, 'canvas.json')
      if (existsSync(canvasFile)) {
        try {
          const parsedCanvas = JSON.parse(readFileSync(canvasFile, 'utf-8')) as Partial<CanvasState>
          canvas = {
            positions: parsedCanvas.positions || {},
            pinnedPapers: parsedCanvas.pinnedPapers || [],
            collapsedNodes: parsedCanvas.collapsedNodes || [],
            sections: parsedCanvas.sections || [],
            direction: parsedCanvas.direction || 'LR',
            viewport: parsedCanvas.viewport
          }
        } catch {
          canvas = defaultCanvas()
        }
      }

      const validStatuses: ProjectStatus[] = ['idea', 'exploring', 'experimenting', 'writing', 'paused', 'done']
      const rawStatus = String(meta.status || 'exploring')
      const status: ProjectStatus = validStatuses.includes(rawStatus as ProjectStatus)
        ? (rawStatus as ProjectStatus)
        : 'exploring'

      const kind: ProjectKind = meta.kind === 'mindmap' ? 'mindmap' : 'research'

      projects.push({
        id,
        kind,
        title: String(meta.title || id),
        description: String(meta.description || ''),
        coreIdea: String(meta.coreIdea || meta.description || ''),
        status,
        papers: Array.isArray(meta.papers) ? meta.papers.map(String) : [],
        tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
        gitRepoPath: meta.gitRepoPath ? String(meta.gitRepoPath) : undefined,
        createdAt: meta.createdAt ? String(meta.createdAt) : new Date().toISOString(),
        updatedAt: meta.updatedAt ? String(meta.updatedAt) : new Date().toISOString(),
        dirPath,
        nodes,
        canvas
      })
    } catch {
      // skip invalid project folder
    }
  }

  return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function createProject(
  vaultPath: string,
  input: {
    title: string
    kind?: ProjectKind
    description?: string
    coreIdea?: string
    status?: ProjectStatus
    papers?: string[]
    tags?: string[]
    gitRepoPath?: string
  }
): ProjectRecord {
  ensureVault(vaultPath)
  let id = slugify(input.title)
  const projectsDir = join(vaultPath, 'projects')
  while (existsSync(join(projectsDir, id))) {
    id = `${slugify(input.title)}-${Math.random().toString(36).slice(2, 5)}`
  }

  const dirPath = join(projectsDir, id)
  const nodesDir = join(dirPath, 'nodes')
  mkdirSync(nodesDir, { recursive: true })

  const now = new Date().toISOString()
  const initPapers = input.papers || []
  const kind: ProjectKind = input.kind === 'mindmap' ? 'mindmap' : 'research'
  const meta = {
    id,
    kind,
    title: input.title.trim() || (kind === 'mindmap' ? '未命名学习导图' : '未命名课题'),
    description: (input.description || '').trim(),
    coreIdea: (input.coreIdea || input.description || '').trim(),
    status: input.status || (kind === 'mindmap' ? 'exploring' : 'idea'),
    papers: initPapers,
    tags: input.tags || [],
    gitRepoPath: (input.gitRepoPath || '').trim(),
    createdAt: now,
    updatedAt: now
  }
  writeFileSync(join(dirPath, 'project.yaml'), yaml.dump(meta), 'utf-8')

  // Create an initial root node
  const rootId = 'n01-root'
  const rootNode: ResearchNode = {
    id: rootId,
    projectId: id,
    title: kind === 'mindmap' ? meta.title : '研究起点 / 核心假设',
    type: 'milestone',
    status: 'active',
    parents: [],
    papers: [...initPapers],
    metrics: [],
    media: [],
    body:
      kind === 'mindmap'
        ? `按 Tab 快速向外发散子节点，按 Enter 新增同级节点，双击任意节点写详细笔记与公式。`
        : `## 核心 Idea\n${meta.coreIdea || ''}\n\n## 当前 Baseline\n\n## 待验证假设\n`,
    filePath: join(nodesDir, `${rootId}.md`),
    createdAt: now,
    updatedAt: now
  }
  writeNodeFile(rootNode.filePath, rootNode)

  const positions: CanvasState['positions'] = { [rootId]: { x: 340, y: 180 } }
  initPapers.forEach((pid, idx) => {
    positions[`paper:${pid}`] = { x: 40, y: 120 + idx * 140 }
  })

  const canvas: CanvasState = {
    positions,
    pinnedPapers: [...initPapers],
    collapsedNodes: [],
    sections: [],
    direction: 'LR'
  }
  writeFileSync(join(dirPath, 'canvas.json'), JSON.stringify(canvas, null, 2), 'utf-8')

  return loadProjects(vaultPath).find((p) => p.id === id)!
}

export function updateProject(
  vaultPath: string,
  projectId: string,
  patch: {
    title?: string
    description?: string
    coreIdea?: string
    status?: ProjectStatus
    papers?: string[]
    tags?: string[]
    gitRepoPath?: string
  }
): ProjectRecord {
  const dirPath = join(vaultPath, 'projects', projectId)
  const metaFile = join(dirPath, 'project.yaml')
  const current = (yaml.load(readFileSync(metaFile, 'utf-8')) || {}) as Record<string, unknown>
  const next = {
    ...current,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.coreIdea !== undefined ? { coreIdea: patch.coreIdea } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.papers !== undefined ? { papers: patch.papers } : {}),
    ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
    ...(patch.gitRepoPath !== undefined ? { gitRepoPath: patch.gitRepoPath } : {}),
    updatedAt: new Date().toISOString()
  }
  writeFileSync(metaFile, yaml.dump(next), 'utf-8')
  return loadProjects(vaultPath).find((p) => p.id === projectId)!
}

export function deleteProject(vaultPath: string, projectId: string): void {
  const dirPath = join(vaultPath, 'projects', projectId)
  if (existsSync(dirPath)) {
    rmSync(dirPath, { recursive: true, force: true })
  }
}

export function saveCanvasState(vaultPath: string, projectId: string, canvas: CanvasState): void {
  const dirPath = join(vaultPath, 'projects', projectId)
  if (!existsSync(dirPath)) return
  writeFileSync(join(dirPath, 'canvas.json'), JSON.stringify(canvas, null, 2), 'utf-8')
}

export function saveProjectImageAsset(
  vaultPath: string,
  projectId: string,
  bytes: Uint8Array,
  ext = 'png'
): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png'
  const assetsDir = join(vaultPath, 'projects', projectId, 'assets')
  mkdirSync(assetsDir, { recursive: true })
  const filename = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}.${safeExt}`
  writeFileSync(join(assetsDir, filename), Buffer.from(bytes))
  return `assets/${filename}`
}

export function restoreProjectSnapshot(
  vaultPath: string,
  projectId: string,
  nodes: ResearchNode[],
  canvas: CanvasState
): ProjectRecord {
  const projDir = join(vaultPath, 'projects', projectId)
  const nodesDir = join(projDir, 'nodes')
  mkdirSync(nodesDir, { recursive: true })

  const keepFiles = new Set(nodes.map((n) => `${n.id}.md`))
  for (const file of readdirSync(nodesDir)) {
    if (file.endsWith('.md') && !keepFiles.has(file)) {
      rmSync(join(nodesDir, file), { force: true })
    }
  }

  for (const n of nodes) {
    const filePath = join(nodesDir, `${n.id}.md`)
    writeNodeFile(filePath, { ...n, filePath })
  }

  writeFileSync(join(projDir, 'canvas.json'), JSON.stringify(canvas, null, 2), 'utf-8')
  return loadProjects(vaultPath).find((p) => p.id === projectId)!
}

export function createNode(vaultPath: string, input: CreateNodeInput): ResearchNode {
  const projDir = join(vaultPath, 'projects', input.projectId)
  const nodesDir = join(projDir, 'nodes')
  mkdirSync(nodesDir, { recursive: true })

  const existing = readdirSync(nodesDir).filter((f) => f.endsWith('.md'))
  const num = String(existing.length + 1).padStart(2, '0')
  let id = `n${num}-${slugify(input.title).slice(0, 20)}`
  while (existsSync(join(nodesDir, `${id}.md`))) {
    id = `n${num}-${Math.random().toString(36).slice(2, 6)}`
  }

  const now = new Date().toISOString()
  const filePath = join(nodesDir, `${id}.md`)
  const node: ResearchNode = {
    id,
    projectId: input.projectId,
    title: input.title.trim() || '新探索节点',
    type: input.type || 'hypothesis',
    status: input.status || 'active',
    parents: input.parents || [],
    papers: input.papers || [],
    gitBranch: input.gitBranch,
    gitCommit: input.gitCommit,
    metrics: [],
    media: [],
    body:
      input.body ??
      `## 假设与思路\n\n## 与 Agent 讨论要点\n\n## 实验记录与结论\n`,
    filePath,
    createdAt: now,
    updatedAt: now
  }

  writeNodeFile(filePath, node)

  // Save initial position into canvas.json if provided
  if (input.position) {
    const canvasFile = join(projDir, 'canvas.json')
    let canvas = defaultCanvas()
    if (existsSync(canvasFile)) {
      try {
        canvas = { ...canvas, ...(JSON.parse(readFileSync(canvasFile, 'utf-8')) as Partial<CanvasState>) }
      } catch {
        // ignore
      }
    }
    canvas.positions[id] = input.position
    writeFileSync(canvasFile, JSON.stringify(canvas, null, 2), 'utf-8')
  }

  return node
}

export function updateNode(vaultPath: string, node: ResearchNode): ResearchNode {
  const next: ResearchNode = {
    ...node,
    updatedAt: new Date().toISOString()
  }
  const filePath = join(vaultPath, 'projects', node.projectId, 'nodes', `${node.id}.md`)
  writeNodeFile(filePath, { ...next, filePath })
  return { ...next, filePath }
}

export function deleteNode(vaultPath: string, projectId: string, nodeId: string): void {
  const projDir = join(vaultPath, 'projects', projectId)
  const filePath = join(projDir, 'nodes', `${nodeId}.md`)
  if (existsSync(filePath)) {
    rmSync(filePath, { force: true })
  }

  // Clean dangling parent references in sibling nodes
  const project = loadProjects(vaultPath).find((p) => p.id === projectId)
  if (project) {
    for (const n of project.nodes) {
      if (n.parents.includes(nodeId)) {
        updateNode(vaultPath, {
          ...n,
          parents: n.parents.filter((p) => p !== nodeId)
        })
      }
    }
    if (project.canvas.positions[nodeId]) {
      const nextPositions = { ...project.canvas.positions }
      delete nextPositions[nodeId]
      saveCanvasState(vaultPath, projectId, {
        ...project.canvas,
        positions: nextPositions,
        collapsedNodes: project.canvas.collapsedNodes.filter((id) => id !== nodeId)
      })
    }
  }
}

export function compileBranchContextMarkdown(
  project: ProjectRecord,
  targetNodeId: string,
  papers: PaperRecord[]
): string {
  const nodeMap = new Map(project.nodes.map((n) => [n.id, n]))
  const paperMap = new Map(papers.map((p) => [p.id, p]))

  // Collect ancestors via DFS
  const visited = new Set<string>()
  const ordered: ResearchNode[] = []

  function visit(id: string): void {
    if (visited.has(id)) return
    const node = nodeMap.get(id)
    if (!node) return
    visited.add(id)
    for (const pid of node.parents) {
      visit(pid)
    }
    ordered.push(node)
  }

  visit(targetNodeId)

  const referencedPaperIds = new Set<string>()
  for (const n of ordered) {
    for (const pid of n.papers) referencedPaperIds.add(pid)
  }

  const lines: string[] = []
  lines.push(`# 研究分支上下文：${project.title}`)
  if (project.description) lines.push(`> ${project.description}`)
  if (project.gitRepoPath) lines.push(`- 绑定代码仓：\`${project.gitRepoPath}\``)
  lines.push(`- 当前聚焦节点：\`${targetNodeId}\`（共 ${ordered.length} 个演进节点）`)
  lines.push('')

  lines.push('## 一、分支演进脉络（Root → Current）')
  lines.push('')

  ordered.forEach((node, idx) => {
    lines.push(`### ${idx + 1}. [${node.type.toUpperCase()} / ${node.status}] ${node.title}`)
    const metaItems: string[] = [`ID: \`${node.id}\``]
    if (node.parents.length > 0) metaItems.push(`Parent: ${node.parents.map((p) => `\`${p}\``).join(', ')}`)
    if (node.gitBranch || node.gitCommit) {
      metaItems.push(`Git: \`${node.gitBranch || ''}${node.gitCommit ? `@${node.gitCommit.slice(0, 7)}` : ''}\``)
    }
    if (node.wandbUrl) metaItems.push(`Run: ${node.wandbUrl}`)
    lines.push(`- ${metaItems.join(' | ')}`)

    if (node.metrics.length > 0) {
      const mStr = node.metrics
        .map((m) => `${m.key}: **${m.value}**${m.delta ? ` (${m.delta})` : ''}`)
        .join(' · ')
      lines.push(`- 核心指标：${mStr}`)
    }
    if (node.failureReason) {
      lines.push(`- 放弃/失败原因：${node.failureReason}`)
    }
    if (node.body.trim()) {
      lines.push('')
      lines.push(node.body.trim())
    }
    lines.push('')
  })

  if (referencedPaperIds.size > 0) {
    lines.push('## 二、本分支关联论文与 Idea 摘要')
    lines.push('')
    for (const pid of referencedPaperIds) {
      const p = paperMap.get(pid)
      if (!p) continue
      lines.push(`### ${p.title}${p.titleZh ? `（${p.titleZh}）` : ''}`)
      const pMeta = [p.venue, p.year, p.arxiv ? `arXiv:${p.arxiv}` : ''].filter(Boolean).join(' · ')
      if (pMeta) lines.push(`- 来源：${pMeta}`)
      if (p.idea.coreProblem) lines.push(`- **Core Problem**：${p.idea.coreProblem}`)
      if (p.idea.keyMechanism) lines.push(`- **Key Mechanism**：${p.idea.keyMechanism}`)
      if (p.idea.limitations) lines.push(`- **Limitations / Gaps**：${p.idea.limitations}`)
      if (p.idea.reusableComponents) lines.push(`- **Reusable Components**：${p.idea.reusableComponents}`)
      if (p.notesBody) {
        lines.push('')
        lines.push(p.notesBody)
      }
      lines.push('')
    }
  }

  return lines.join('\n').trim() + '\n'
}
