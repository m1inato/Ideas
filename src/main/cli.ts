import { parseArgs } from 'node:util'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'
import { estimateTokens } from '../shared/tokens'
import { compileBranchContext, compileBriefContext } from './context'
import { handoff, record } from './handoff'
import { importIdea, readMarkdown } from './imports'
import { isSafeSegment, slugify } from './fsutil'
import { getPaperSummary, listPapers, upsertPaper } from './papers'
import { sameContentSince } from './revs'
import {
  decisionsFor, proposalsFor, progressAt, workResult,
  isDiscussion,
  isIdea,
  isWork,
  owners,
  pendingFor,
  PROPOSAL_ACTIONS,
  proposalActionLabel,
  proposalTopic,
  receipts,
  roleKey,
  shortId,
  sourceOf,
  topicLabel,
  unresolvedLinks,
  workState
} from '../shared/research'
import type { MetricEntry, NodePatch, NodeStatus, PaperRecord, ProjectRecord, ProjectStatus, ProposalAction, ResearchNode } from '../shared/types'
import {
  createNode,
  createProject,
  listProjects,
  loadProject,
  PartialWrite,
  patchNode,
  projectsDir,
  updateCanvas,
  updateNodeSafe,
  withVaultLock,
  type VaultCtx
} from './vault'

/** One entry per command: [help key, synopsis, what it is for]. `ideas <command> --help` prints its own entry. */
const COMMANDS: [string, string, string][] = [
  ['list', 'ideas list [--project P | --papers | --reviews [--project P]]',
    '列出课题；--project 按依赖树列出节点；--papers 列出论文库；--reviews 列出待研究者拍板的提案（proposals）和待 Agent 分析的回传（unreviewedReceipts），可按课题过滤。'],
  ['brief', 'ideas brief P/N',
    '接手首选：当前判断、工作结论（按依赖树）、历史取舍、未决分歧、待复核事项与按需深读清单。'],
  ['read', 'ideas read P/N | ideas read --paper ID',
    '单卡正文、决定记录与待复核回传键（pending）。--paper 读论文卡：结构化笔记、正文、Shiori 摘要与引用它的节点。'],
  ['context', 'ideas context P/N',
    '整条分支、相关工作全文与关联论文，仅在需要全文背景时使用。'],
  ['create project', 'ideas create project --title 标题 [--idea 核心思路] [--status 状态] [--empty]',
    '新建课题；--empty 不建起始卡。课题 ID 由标题生成（英文转小写），以返回的 id 为准。'],
  ['create paper', 'ideas create paper (--arxiv 编号或链接 | --id ID --title 标题) [--title 标题] [--title-zh 中文] [--venue 会议] [--year 年份] [--problem 问题] [--mechanism 做法] [--limitations 局限] [--reusable 可复用] [--file 笔记.md] [--link P/IDEA]',
    '先 list --papers 查重；已有同 ID 则更新。--link 只能是 Idea（Work 用到的论文关联到它所属的 Idea，并在 Work 正文说明关系）。'],
  ['create idea', 'ideas create idea --project P (--file report.md | --title 标题) [--title 标题] [--summary 核心主张]\nideas create idea --from P/N --title 新方案 [--summary 核心主张] [--file 新正文.md] [--trigger W ...]',
    '--project 导入长文或新建主 Idea（同一来源只导入一次，看返回的 existed 与 unresolved）。--from 从 Idea 留新版本：不带 --file 时复制原正文，带 --file 时用新正文；--trigger 可重复，标注催生新版的 Work。'],
  ['create work', 'ideas create work --under P/N --title 目标 [--summary 摘要] [--result 已有结论] [--status 状态] [--failure 原因与依据] [--metric "键=值|变化" ...] [--file plan.md]',
    '挂在 Idea 或前序 Work 下。并行工作挂同一父节点；还依赖其他 Work 时创建后用 link --parent 补边。'],
  ['create discussion', 'ideas create discussion --under P/N --title 争议点 [--summary 摘要] [--file discussion.md]',
    '侧挂在 Idea 或 Work 旁的未决分歧卡，同题复用已有讨论卡。'],
  ['link', 'ideas link P/N (--paper ID | --trigger W ... | --parent N ...) [--remove]',
    '--paper 关联论文（仅 Idea）；--trigger 标注催生该版 Idea 的 Work（虚线）；--parent 为 Work 或讨论补充上游依赖（实线，可多个）。--remove 只断开对应关系。'],
  ['update', 'ideas update P/N --expect REV [--file body.md] [--title 标题] [--summary 核心主张] [--result 结论] [--judgment 当前判断 | --clear-judgment] [--status 状态] [--failure 原因与依据] [--freeze | --unfreeze] [--decision-note 说明] [--metric "键=值|变化" ... | --metric-set "键=值|变化" ... --metric-drop 键 ... | --clear-metrics] [--review KEY ...]',
    '--expect 用最近一次 read/brief/写入返回的 rev；只有提案或复核记录变化时旧 rev 仍可写入。--metric 整表替换；--metric-set 按键新增或覆盖、--metric-drop 按键删除，其余指标保留。--judgment 直接写判断本身，不加“当前判断：”前缀。'],
  ['propose', 'ideas propose P/N --action freeze|unfreeze|adopt|abandon|keep|branch|revisit|review --reason 依据与建议 [--title 分支标题] [--topic 主题] [--basis W ...] [--author 来源] [--replace ID]\nideas propose P/N (--pick ID | --drop ID|all | --clear [--topic 主题]) [--expect REV] [--decision-note 说明]',
    'freeze/unfreeze/adopt/abandon/keep 默认同属路线决定（topic=route），keep 表示建议维持原状；branch/revisit/review 各自独立。同一 --author 在同一主题再次提交会替换旧建议。--pick/--clear 执行研究者已明确的决定，--drop 安静清理过期建议。'],
  ['collapse', 'ideas collapse P/N [--expand]', '在画布折叠或展开子树。'],
  ['handoff', 'ideas handoff P/W --out task.md [--full]',
    '导出交接任务（不启动）：本 Work 与所属 Idea 原文 + 精简背景。--full 附带完整分支上下文。'],
  ['record', 'ideas record P/W --file result.md', '把服务器回传归入原 Work；result.md 首行保留 task.md 的 ideas-run 注释。']
]
const GENERAL = `通用选项  --json  --vault PATH  --shiori PATH  --help
P/N 可写完整 ID，也可写节点编号简写（如 课题/n07）；课题 ID 大小写不敏感。输出中的 id 为规范 ID。
接手研究时先运行 brief，再按需 read 单卡，context 读全分支。采纳、放弃与冻结由研究者决定；Agent 的路线建议用 propose 写入待复核队列。
子命令帮助：ideas <命令> --help，例如 ideas create work --help`
const usage = COMMANDS.map(([, synopsis]) => synopsis).join('\n') + '\n' + GENERAL

function helpFor(command?: string, target?: string): string {
  const key = command === 'create' && target ? 'create ' + target : command
  const hits = COMMANDS.filter(([k]) => k === key || (command === 'create' && !target && k.startsWith('create ')))
  if (!hits.length) return usage
  return hits.map(([, synopsis, notes]) => synopsis + '\n  ' + notes).join('\n\n') + '\n\n' + GENERAL
}

const NODE_STATUSES: NodeStatus[] = ['active', 'merged', 'abandoned']
const PROJECT_STATUSES: ProjectStatus[] = ['idea', 'exploring', 'experimenting', 'writing', 'paused', 'done']

class Failure extends Error {
  constructor(message: string, readonly details: Record<string, unknown> = {}) { super(message) }
}
/** "ideas create work --help" once the command is known: points at the one relevant synopsis. */
let helpHint = 'ideas --help'
const WHERE: Record<string, string> = {
  '--expect': '：用最近一次 read、brief 或写入返回的 rev（ideas read P/N --json）'
}
function requireValue(s: string | undefined, flag: string): string {
  if (!s?.trim()) throw new Failure('缺少 ' + flag + (WHERE[flag] ?? '') + '。用法见 ' + helpHint)
  return s
}

function parseMetric(item: string): MetricEntry {
  const eq = item.indexOf('=')
  if (eq <= 0) throw new Failure('指标格式应为 "键=值" 或 "键=值|变化"：' + item)
  const key = item.slice(0, eq).trim()
  const rest = item.slice(eq + 1)
  const pipe = rest.indexOf('|')
  const value = (pipe >= 0 ? rest.slice(0, pipe) : rest).trim()
  const delta = pipe >= 0 ? rest.slice(pipe + 1).trim() : undefined
  if (!key || !value) throw new Failure('指标键和值不能为空：' + item)
  return delta ? { key, value, delta } : { key, value }
}

function parseMetrics(raw: string[] | undefined): MetricEntry[] | undefined {
  return raw?.length ? raw.map(parseMetric) : undefined
}

/** Upsert by key, keeping the order of existing metrics and appending new keys. */
function mergeMetrics(current: MetricEntry[], set: MetricEntry[], drop: string[]): MetricEntry[] {
  const missing = drop.filter((k) => !current.some((m) => m.key === k) && !set.some((m) => m.key === k))
  if (missing.length) throw new Failure('没有这些指标：' + missing.join('、') + '，现有键：' + current.map((m) => m.key).join('、'))
  const next = current.filter((m) => !drop.includes(m.key)).map((m) => set.find((s) => s.key === m.key) ?? m)
  for (const m of set) if (!next.some((x) => x.key === m.key)) next.push(m)
  return next
}

function parseNodeStatus(raw: string | undefined): NodeStatus | undefined {
  if (raw === undefined) return undefined
  if (!NODE_STATUSES.includes(raw as NodeStatus)) {
    throw new Failure(`状态必须是 ${NODE_STATUSES.join(' / ')} 之一`)
  }
  return raw as NodeStatus
}

function checkFailure(status?: NodeStatus, reason?: string, current?: ResearchNode) {
  if (status === undefined && reason === undefined) return
  if ((status ?? current?.status) !== 'abandoned') return
  const prior = current?.status === 'abandoned' ? current.failureReason : undefined
  if (!(reason ?? prior)?.trim()) {
    throw new Failure('放弃须用 --failure 写明原因与依据，仍放弃时不能清空原因')
  }
}

function parseProjectStatus(raw: string | undefined): ProjectStatus | undefined {
  if (raw === undefined) return undefined
  if (!PROJECT_STATUSES.includes(raw as ProjectStatus)) {
    throw new Failure(`课题状态必须是 ${PROJECT_STATUSES.join(' / ')} 之一`)
  }
  return raw as ProjectStatus
}

/** "P/N" → raw parts, validated only for shape; names are resolved against the vault later. */
function splitRef(raw: string): [string, string] {
  const parts = raw.trim().split('/')
  if (parts.length !== 2 || !parts.every(isSafeSegment)) throw new Failure('请按 课题/节点 指定，例如 my-project/n03：' + raw)
  return [parts[0], parts[1]]
}

const fold = (s: string) => s.normalize('NFC').toLowerCase()

/** Canonical project folder for an ID typed by an agent: exact, then case-insensitive or slugified, then by title. */
async function resolveProject(ctx: VaultCtx, raw: string): Promise<string> {
  const id = raw.trim()
  let names: string[] = []
  try {
    names = (await readdir(projectsDir(ctx.vaultPath), { withFileTypes: true }))
      .filter((d) => d.isDirectory() && isSafeSegment(d.name))
      .map((d) => d.name)
  } catch { /* reported below */ }
  if (names.includes(id)) return id
  const loose = names.filter((n) => fold(n) === fold(id) || n === slugify(id))
  if (loose.length === 1) return loose[0]
  const all = await listProjects(ctx)
  const titled = all.filter((p) => fold(p.title.trim()) === fold(id))
  if (titled.length === 1) return titled[0].id
  const near = all.filter((p) => fold(p.id).includes(fold(id)) || fold(p.title).includes(fold(id))).map((p) => p.id)
  throw new Failure('课题不存在：' + id + (near.length ? '。相近课题：' + near.slice(0, 5).join('、') : '，请用 ideas list 核对'), { candidates: near })
}

/** Node by full ID, by its number ("n07"), or case-insensitively. */
function resolveNode(p: ProjectRecord, raw: string): ResearchNode {
  const id = raw.trim()
  const exact = p.nodes.find((n) => n.id === id)
  if (exact) return exact
  const num = /^n(\d+)$/i.exec(id)?.[1]
  const numbered = num === undefined ? [] : p.nodes.filter((n) => Number(/^n(\d+)(?:-|$)/i.exec(n.id)?.[1] ?? NaN) === Number(num))
  if (numbered.length === 1) return numbered[0]
  const loose = numbered.length ? numbered : p.nodes.filter((n) => fold(n.id) === fold(id))
  if (loose.length === 1) return loose[0]
  const near = loose.length ? loose : p.nodes.filter((n) => fold(n.id).includes(fold(id)) || fold(n.title).includes(fold(id))).slice(0, 6)
  throw new Failure(
    (loose.length > 1 ? `${p.id}/${id} 对应多个节点` : `找不到 ${p.id}/${id}`) +
      (near.length ? '，请用完整 ID：' + near.map((n) => n.id).join('、') : `，请用 ideas list --project ${p.id} 核对`),
    { candidates: near.map((n) => n.id) }
  )
}

/** Same-project node refs given as "N" or "P/N" (basis, triggers, parents). */
function resolveLocal(p: ProjectRecord, raw: string, what: string): ResearchNode {
  if (!raw.includes('/')) {
    if (!isSafeSegment(raw.trim())) throw new Failure('请指定有效的' + what + ' ID：' + raw)
    return resolveNode(p, raw)
  }
  const [owner, nodeId] = splitRef(raw)
  if (fold(owner) !== fold(p.id) && slugify(owner) !== p.id) throw new Failure(what + '必须属于当前课题 ' + p.id)
  return resolveNode(p, nodeId)
}

function info(n: ResearchNode) {
  const { projectId, id, rev, title, parents, triggeredBy, papers, status, frozen, judgment, judgmentAt, filePath, metrics } = n
  const proposals = proposalsFor(n)
  return {
    project: projectId,
    id,
    rev,
    title,
    role: roleKey(n),
    ...(isDiscussion(n) ? {} : { status, failureReason: n.failureReason }),
    ...(frozen ? { frozen: true } : {}),
    ...(judgment ? { judgment, judgmentAt } : {}),
    ...(proposals.length ? { proposals: proposals.map((p, i) => ({ ...p, topic: proposalTopic(p, i) })) } : {}),
    parents,
    ...(triggeredBy?.length ? { triggeredBy } : {}),
    papers,
    metrics,
    path: filePath,
    summary: typeof n.extra?.summary === 'string' ? n.extra.summary : undefined,
    result: workResult(n) || undefined,
    execution: workState(n) || undefined,
    tokens: estimateTokens(n.body)
  }
}

async function paperCard(cfg: { vaultPath: string; shioriPath: string }, ctx: VaultCtx, paper: PaperRecord) {
  const citedBy = (await listProjects(ctx)).flatMap((p) => p.nodes
    .filter((n) => n.papers.includes(paper.id))
    .map((n) => ({ project: p.id, id: n.id, title: n.title, role: roleKey(n) })))
  const shioriSummary = paper.hasShioriSummary ? await getPaperSummary(cfg, paper.id) : null
  const { id, title, titleZh, authors, venue, year, arxiv, abstract, tags, idea, notesBody, vaultFilePath, rev } = paper
  return {
    id, title, titleZh, authors, venue, year, arxiv, abstract, tags,
    problem: idea.coreProblem || undefined,
    mechanism: idea.keyMechanism || undefined,
    limitations: idea.limitations || undefined,
    reusable: idea.reusableComponents || undefined,
    notes: notesBody || undefined,
    shioriSummary: shioriSummary ?? undefined,
    path: vaultFilePath,
    rev,
    citedBy
  }
}

function paperText(card: Awaited<ReturnType<typeof paperCard>>): string {
  return [
    '# ' + card.title + (card.titleZh ? '（' + card.titleZh + '）' : ''),
    [card.id, card.venue, card.year, card.arxiv ? 'arXiv:' + card.arxiv : ''].filter(Boolean).join(' · '),
    card.problem && '- 问题：' + card.problem,
    card.mechanism && '- 做法：' + card.mechanism,
    card.limitations && '- 局限：' + card.limitations,
    card.reusable && '- 可复用：' + card.reusable,
    card.citedBy.length ? '- 引用节点：' + card.citedBy.map((c) => c.project + '/' + c.id).join('、') : '',
    card.abstract && '\n## 摘要\n\n' + card.abstract,
    card.notes && '\n## 笔记\n\n' + card.notes,
    card.shioriSummary && '\n## Shiori 摘要\n\n' + card.shioriSummary
  ].filter(Boolean).join('\n')
}

/** Indented dependency tree: Ideas at the root, Works under their first parent, extra parents noted. */
function treeText(p: ProjectRecord): string {
  const byId = new Map(p.nodes.map((n) => [n.id, n]))
  const children = new Map<string, ResearchNode[]>()
  const roots: ResearchNode[] = []
  for (const n of p.nodes) {
    const primary = n.parents.find((id) => byId.has(id))
    if (primary) children.set(primary, [...(children.get(primary) ?? []), n])
    else roots.push(n)
  }
  const lines: string[] = []
  const seen = new Set<string>()
  const walk = (n: ResearchNode, depth: number) => {
    if (seen.has(n.id)) return
    seen.add(n.id)
    const extra = n.parents.filter((id) => byId.has(id)).slice(1)
    const flags = [
      roleKey(n),
      isDiscussion(n) ? '' : n.status,
      n.frozen ? 'frozen' : '',
      proposalsFor(n).length ? proposalsFor(n).length + ' 条待复核' : '',
      workState(n),
      extra.length ? '另依赖 ' + extra.map(shortId).join('、') : '',
      n.triggeredBy?.length ? '催生自 ' + n.triggeredBy.map(shortId).join('、') : ''
    ].filter(Boolean)
    lines.push('  '.repeat(depth) + n.id + '  ' + n.title + '  [' + flags.join(' · ') + ']')
    for (const c of (children.get(n.id) ?? []).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))) walk(c, depth + 1)
  }
  roots.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })).forEach((r) => walk(r, 0))
  for (const n of p.nodes) walk(n, 0)
  return lines.join('\n')
}

async function settings(vault?: string, shiori?: string) {
  const home = homedir()
  const config = join(home, 'Library', 'Application Support', 'Ideas', 'settings.json')
  let saved: { vaultPath?: string; shioriPath?: string } = {}
  if (!vault) {
    try { saved = JSON.parse(await readFile(config, 'utf8')) }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Failure('请检查 ' + config + ' 或显式指定 --vault') }
  }
  const vaultPath = resolve(vault || saved.vaultPath || join(home, 'Documents', 'ResearchVault'))
  const shioriPath = resolve(shiori || saved.shioriPath || (vault ? join(vaultPath, 'Shiori') : join(home, 'Documents', 'Shiori')))
  if (!(await stat(join(vaultPath, 'projects')).catch(() => null))?.isDirectory())
    throw new Failure('未找到课题目录，请在 Ideas 选择 Vault 或指定 --vault：' + vaultPath)
  return { vaultPath, shioriPath }
}

const argv = process.argv.slice(2)
const json = argv.includes('--json')
const output = (data: object, text: string) => console.log(json ? JSON.stringify({ ok: true, ...data }) : text)
const str = { type: 'string' } as const
const bool = { type: 'boolean' } as const
const multiStr = { type: 'string', multiple: true } as const
let input: string | undefined

async function main() {
  const { positionals, values: v, tokens } = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
    options: {
      help: { ...bool, short: 'h' },
      json: bool,
      vault: str,
      shiori: str,
      project: str,
      papers: bool,
      reviews: bool,
      from: str,
      under: str,
      file: str,
      title: str,
      'title-zh': str,
      idea: str,
      summary: str,
      result: str,
      judgment: str,
      'clear-judgment': bool,
      status: str,
      freeze: bool,
      unfreeze: bool,
      author: str,
      pick: str,
      topic: str,
      replace: str,
      drop: str,
      'decision-note': str,
      action: str,
      reason: str,
      basis: multiStr,
      clear: bool,
      metric: multiStr,
      'metric-set': multiStr,
      'metric-drop': multiStr,
      'clear-metrics': bool,
      failure: str,
      paper: str,
      parent: multiStr,
      trigger: multiStr,
      arxiv: str,
      id: str,
      venue: str,
      year: str,
      problem: str,
      mechanism: str,
      limitations: str,
      reusable: str,
      link: str,
      empty: bool,
      expand: bool,
      remove: bool,
      expect: str,
      review: multiStr,
      out: str,
      full: bool
    }
  })

  if (v.vault !== undefined) requireValue(v.vault, '--vault')
  if (v.shiori !== undefined) requireValue(v.shiori, '--shiori')
  if (v.file !== undefined) requireValue(v.file, '--file')
  const [command, target] = positionals
  if (COMMANDS.some(([k]) => k === command || k === command + ' ' + target)) {
    helpHint = 'ideas ' + (command === 'create' && target ? command + ' ' + target : command) + ' --help'
  }
  if (v.help || !argv.length) {
    const text = helpFor(command, target)
    return output({ usage: text }, text)
  }

  const allowed = new Map<string, string[]>([
    ['list', ['project', 'papers', 'reviews']],
    ['brief', []],
    ['read', ['paper']],
    ['context', []],
    [
      'create',
      [
        'project', 'from', 'under', 'file', 'title', 'title-zh', 'idea', 'summary', 'result',
        'status', 'metric', 'arxiv', 'id', 'venue', 'year', 'problem', 'mechanism', 'limitations',
        'reusable', 'link', 'empty', 'trigger'
      ]
    ],
    ['link', ['paper', 'trigger', 'parent', 'remove']],
    [
      'update',
      [
        'file', 'expect', 'review', 'summary', 'result', 'judgment', 'clear-judgment',
        'decision-note', 'title', 'status', 'freeze', 'unfreeze', 'metric', 'metric-set', 'metric-drop',
        'clear-metrics', 'failure'
      ]
    ],
    ['propose', ['pick', 'expect', 'decision-note', 'author', 'action', 'reason', 'title', 'topic', 'replace', 'drop', 'basis', 'clear']],
    ['collapse', ['expand']],
    ['handoff', ['out', 'full']],
    ['record', ['file']]
  ])

  if (target === 'discussion') allowed.set('create', ['under', 'title', 'summary', 'file'])
  if (target === 'work' || target === 'idea') allowed.get('create')!.push('failure')
  const arity = command === 'list' || (command === 'read' && v.paper !== undefined) ? 1 : 2
  if (!allowed.has(command) || positionals.length !== arity) throw new Failure(helpFor(command, target))
  const repeatable = new Set(['review', 'metric', 'metric-set', 'metric-drop', 'trigger', 'basis', 'parent'])
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (
      !['json', 'vault', 'shiori', ...allowed.get(command)!].includes(token.name) ||
      (seen.has(token.name) && !repeatable.has(token.name))
    ) {
      throw new Failure('多余或重复参数 --' + token.name + '。用法：\n' + helpFor(command, target))
    }
    seen.add(token.name)
  }

  const cfg = await settings(v.vault || process.env.IDEAS_VAULT, v.shiori || process.env.IDEAS_SHIORI)
  const papers = () => listPapers(cfg)
  const ctx: VaultCtx = {
    ...cfg,
    isRepoTrusted: () => false,
    trash: async () => { throw new Failure('CLI 不支持删除') },
    paperExists: async (id) => (await papers()).some((p) => p.id === id)
  }

  const findPaper = async (id: string) => {
    const all = await papers()
    const paper = all.find((p) => p.id === id) ?? all.find((p) => p.arxiv && p.arxiv === id) ??
      all.find((p) => fold(p.id) === fold(id))
    if (!paper) throw new Failure('找不到论文 ' + id + '，请用 ideas list --papers 核对')
    return paper
  }
  const showPaper = async (paper: PaperRecord) => {
    const card = await paperCard(cfg, ctx, paper)
    return output({ paper: card, tokens: estimateTokens(paperText(card)) }, paperText(card))
  }

  if (command === 'read' && v.paper !== undefined) return showPaper(await findPaper(requireValue(v.paper, '--paper').trim()))
  if (command === 'read' && !target.includes('/')) {
    if (/^n\d+(?:-|$)/i.test(target.trim()) && !(await papers()).some((x) => x.id === target.trim()))
      throw new Failure('请按 课题/节点 指定节点，例如 ideas read my-project/' + target.trim() + '；论文用 ideas read --paper ID')
    return showPaper(await findPaper(target.trim()))
  }

  if (command === 'list' && v.papers && v.reviews) throw new Failure('请分别使用 list --papers 或 list --reviews')
  if (command === 'list' && !v.papers && (v.reviews || v.project === undefined)) {
    if (v.reviews) {
      const scope = v.project !== undefined ? await resolveProject(ctx, requireValue(v.project, '--project')) : undefined
      const allProjects = (await listProjects(ctx)).filter((p) => !scope || p.id === scope)
      const proposals = allProjects.flatMap((p) =>
        p.nodes
          .filter((n) => proposalsFor(n).length > 0)
          .map((n) => ({
            project: p.id,
            projectTitle: p.title,
            id: n.id,
            title: n.title,
            role: roleKey(n),
            status: n.status,
            frozen: Boolean(n.frozen),
            rev: n.rev,
            proposals: proposalsFor(n).map((item, i) => ({ ...item, topic: proposalTopic(item, i) }))
          }))
      )
      const unreviewedReceipts = allProjects.flatMap((p) =>
        p.nodes
          .filter(isIdea)
          .flatMap((idea) =>
            pendingFor(p, idea).map((r) => ({
              project: p.id,
              projectTitle: p.title,
              idea: idea.id,
              ideaTitle: idea.title,
              work: r.work,
              key: r.key
            }))
          )
      )
      const text = [
        ...proposals.flatMap((item) => item.proposals.map((p) =>
          `${item.project}/${item.id}\t${p.id} ${p.author || 'Agent'} [${topicLabel(p.topic)} · ${proposalActionLabel(p.action).badge}${p.title ? '·' + p.title : ''}]\t${item.title}\t${p.summary}`)),
        ...unreviewedReceipts.map((r) => `${r.project}/${r.idea}\t[待Agent分析回传]\t${r.work}\t${r.key}`)
      ].join('\n') || '当前无待复核事项'
      return output({ ...(scope ? { project: scope } : {}), proposals, unreviewedReceipts }, text)
    }
    const projects = (await listProjects(ctx)).map(({ id, title, status, dirPath, nodes }) => ({
      id, title, status, path: dirPath, count: nodes.length
    }))
    return output({ vault: ctx.vaultPath, projects }, projects.map((p) => p.id + '\t' + p.title).join('\n') || '请先新建课题')
  }
  if (command === 'list' && v.papers) {
    if (v.project !== undefined) throw new Failure('请单独使用 list --papers')
    const items = (await papers()).map(({ id, title, titleZh, venue, year, arxiv, vaultFilePath, rev }) => ({
      id, title, titleZh, venue, year, arxiv, path: vaultFilePath, rev
    }))
    return output({ papers: items }, items.map((p) => p.id + '\t' + (p.titleZh || p.title)).join('\n') || '没有论文')
  }
  if (v.file) input = resolve(v.file)

  if (command === 'create' && target === 'project') {
    const title = requireValue(v.title, '--title').trim()
    const created = await withVaultLock(ctx, () => createProject(ctx, {
      title,
      coreIdea: v.idea?.trim() || v.summary?.trim(),
      status: parseProjectStatus(v.status) ?? 'exploring',
      empty: Boolean(v.empty)
    }))
    return output(
      { id: created.id, title: created.title, status: created.status, path: created.dirPath },
      '已创建课题 ' + created.id + '\t' + created.title + '\n' + created.dirPath
    )
  }

  if (command === 'create' && target === 'paper') {
    if (v.status !== undefined) throw new Failure('论文不设置节点状态')
    return withVaultLock(ctx, async () => {
      // Validate the link target before anything is written, so a failed link leaves no orphan paper.
      let link: { project: string; node: string } | undefined
      if (v.link) {
        const [projRaw, nodeRaw] = splitRef(v.link)
        const proj = await loadProject(ctx, await resolveProject(ctx, projRaw))
        if (!proj) throw new Failure('课题不存在或 project.yaml 无法解析：' + projRaw)
        const node = resolveNode(proj, nodeRaw)
        if (isWork(node) || (proj.kind === 'research' && isDiscussion(node))) {
          const owner = owners(proj, node).map((o) => o.id)
          throw new Failure('论文只关联 Idea，未写入任何文件' + (owner.length ? `。${node.id} 属于 ${owner.join('、')}，可改用 --link ${proj.id}/${owner[0]}，并在 Work 正文说明论文与本工作的关系` : ''))
        }
        link = { project: proj.id, node: node.id }
      }
      const notesBody = input ? await readMarkdown(input) : undefined
      const idea =
        v.problem !== undefined || v.mechanism !== undefined || v.limitations !== undefined || v.reusable !== undefined
          ? {
              ...(v.problem !== undefined ? { coreProblem: v.problem.trim() } : {}),
              ...(v.mechanism !== undefined ? { keyMechanism: v.mechanism.trim() } : {}),
              ...(v.limitations !== undefined ? { limitations: v.limitations.trim() } : {}),
              ...(v.reusable !== undefined ? { reusableComponents: v.reusable.trim() } : {})
            }
          : undefined
      const { paper, existed } = await upsertPaper(cfg, {
        id: v.id,
        arxiv: v.arxiv,
        title: v.title,
        titleZh: v['title-zh'],
        venue: v.venue,
        year: v.year,
        idea,
        notesBody
      })
      if (link) await patchNode(ctx, link.project, link.node, { addPapers: [paper.id] })
      const linkedTo = link && link.project + '/' + link.node
      return output(
        { id: paper.id, title: paper.title, titleZh: paper.titleZh, existed, linkedTo, path: paper.vaultFilePath, rev: paper.rev },
        (existed ? '已更新论文 ' : '已创建论文 ') + paper.id + '\t' + (paper.titleZh || paper.title) + (linkedTo ? ` → 已关联 ${linkedTo}` : '')
      )
    })
  }

  const create = command === 'create'
  if (
    create &&
    (!['idea', 'work', 'discussion'].includes(target) ||
      [v.from, v.project, v.under].filter((i) => i !== undefined).length !== 1 ||
      (target !== 'idea') !== (v.under !== undefined))
  ) {
    throw new Failure(helpFor(command, target))
  }
  if (create && v.trigger?.length && (target !== 'idea' || v.from === undefined)) {
    throw new Failure('只有 create idea --from 能直接带 --trigger；其他情况请先创建节点，再用 link --trigger 关联')
  }

  let projRaw: string
  let nodeRaw: string | undefined
  if (create && v.project !== undefined) projRaw = requireValue(v.project, '--project')
  else if (command === 'list') projRaw = requireValue(v.project, '--project')
  else [projRaw, nodeRaw] = splitRef(create ? (v.from ?? v.under ?? '') : target)

  async function execute() {
    const projectId = await resolveProject(ctx, projRaw)
    const p = await loadProject(ctx, projectId)
    if (!p) throw new Failure('课题不存在或 project.yaml 无法解析，请核对 ideas list')
    if (command === 'list') {
      const nodes = p.nodes.map(info)
      return output({ project: p.id, nodes }, treeText(p) || '课题内还没有节点')
    }
    let n: ResearchNode | undefined
    try {
      n = nodeRaw === undefined ? undefined : resolveNode(p, nodeRaw)
    } catch (err) {
      // "read P/2512.16911": agents reach for papers through the project they cite them in.
      const paper = command === 'read' && nodeRaw ? (await papers()).find((x) => x.id === nodeRaw || x.arxiv === nodeRaw) : undefined
      if (paper) return showPaper(paper)
      throw err
    }
    const triggers = v.trigger?.map((raw) => resolveLocal(p, raw, '触发工作'))
    if (triggers?.length && !v.remove && triggers.some((t) => !isWork(t))) throw new Failure('触发来源必须是 Work')
    const triggerIds = triggers?.map((t) => t.id)

    if (create) {
      if (target === 'idea' && !n && input && (v.status !== undefined || v.failure !== undefined)) {
        throw new Failure('导入稿件后请用 update 设置状态与原因')
      }
      const status = parseNodeStatus(v.status)
      checkFailure(status, v.failure)
      return createCard(p, ctx, n, target, {
        file: input,
        title: v.title,
        summary: v.summary,
        result: v.result,
        status,
        failureReason: v.failure?.trim(),
        metrics: parseMetrics(v.metric),
        triggers: triggerIds
      })
    }

    if (!n) throw new Failure(usage)
    const id = n.id
    const ref = p.id + '/' + id

    if (command === 'read') {
      const pending = isIdea(n) ? pendingFor(p, n).map((r) => r.key) : undefined
      return output({ ...info(n), body: n.body, media: n.media, createdAt: n.createdAt, updatedAt: n.updatedAt,
        progressAt: isWork(n) ? progressAt(n) : undefined, decisions: decisionsFor(n),
        ...(pending ? { pending } : {}) }, n.body)
    }

    if (command === 'brief') {
      const compiled = compileBriefContext(p, id, await papers())
      return output(
        { ...info(n), brief: compiled.markdown, pending: compiled.pending, drillDown: compiled.drillDown, tokens: compiled.tokens },
        compiled.markdown
      )
    }

    if (command === 'context') {
      const compiled = compileBranchContext(p, id, await papers())
      return output({ ...info(n), body: n.body, context: compiled.related, pending: compiled.pending, tokens: compiled.tokens }, compiled.markdown)
    }

    if (command === 'propose') {
      // Picking or dropping refers to the list the caller saw; a stale view is a conflict, not a guess.
      if ((v.drop !== undefined || v.pick !== undefined || v.clear) && v.expect !== undefined && v.expect !== n.rev) {
        throw new Failure('版本冲突：' + id + ' 的待复核建议在你读取后已变化，本次未处理。请核对返回的 current.proposals，再用 --expect ' + n.rev + ' 重试。', {
          conflict: true, rev: n.rev, current: info(n)
        })
      }
      if (v.drop !== undefined) {
        if (v.clear || v.pick !== undefined || v.action || v.reason || v.basis?.length || v.author || v.replace || v.title || v.topic) {
          throw new Failure('请单独使用 --drop <ID|all> 清理过期建议')
        }
        const dropTarget = requireValue(v.drop, '--drop').trim()
        const change = await patchNode(ctx, p.id, id, { expect: v.expect ?? n.rev, dropProposal: dropTarget }, '清理过期建议')
        return output({ ...info(resolveNode(change.project, id)), dropped: dropTarget }, ref + ' 已清理过期建议 ' + dropTarget)
      }
      if (v.clear || v.pick !== undefined) {
        if ((v.clear && v.pick !== undefined) || v.action || v.reason || v.basis?.length || v.author || v.replace || v.title)
          throw new Failure('请单独使用 --pick 或 --clear 处理建议')
        const options = proposalsFor(n)
        let choice: number | 'dismiss' = 'dismiss'
        if (!v.clear) {
          const rawPick = requireValue(v.pick, '--pick').trim()
          const byId = options.findIndex((o) => o.id === rawPick)
          choice = byId >= 0 ? byId : Number(rawPick) - 1
          if (!Number.isInteger(choice) || !options[choice]) throw new Failure('请按 read / list --reviews 中的 ID 或从 1 开始的序号选择建议')
        }
        if (choice !== 'dismiss' || (options.length > 1 && !v.topic)) requireValue(v.expect, '--expect')
        const change = await patchNode(
          ctx,
          p.id,
          id,
          {
            expect: v.expect ?? n.rev,
            resolveProposal: choice,
            ...(v.topic ? { proposalTopic: v.topic.trim() } : {}),
            decisionNote: v['decision-note']
          },
          '复核建议'
        )
        const updated = info(resolveNode(change.project, id))
        const branchNote = change.createdNodeId ? `，已新建分支 ${p.id}/${change.createdNodeId}` : ''
        return output(
          { ...updated, cleared: true, ...(change.createdNodeId ? { createdNodeId: change.createdNodeId } : {}) },
          ref + ' 已处理对应建议' + branchNote
        )
      }
      if (v['decision-note']) throw new Failure('处理建议时才能附上决定说明')
      const rawAction = requireValue(v.action, '--action').trim() as ProposalAction
      if (!PROPOSAL_ACTIONS.includes(rawAction)) {
        throw new Failure(`--action 必须是 ${PROPOSAL_ACTIONS.join(' / ')} 之一`)
      }
      const reason = requireValue(v.reason, '--reason').trim()
      const basisIds = (v.basis ?? []).map((raw) => resolveLocal(p, raw, '依据节点').id)
      if (isDiscussion(n) && ['adopt', 'abandon'].includes(rawAction)) throw new Failure('讨论不设路线状态')
      const proposal = {
        ...(v.topic?.trim() ? { topic: v.topic.trim() } : {}),
        ...(v.title?.trim() ? { title: v.title.trim() } : {}),
        author: v.author?.trim() || 'Agent',
        action: rawAction,
        summary: reason,
        ...(basisIds.length > 0 ? { basis: basisIds } : {}),
        createdAt: new Date().toISOString()
      }
      const change = await patchNode(
        ctx,
        p.id,
        id,
        {
          expect: v.expect,
          ...(v.replace ? { replaceProposal: v.replace.trim() } : {}),
          set: { proposal }
        },
        '提交待复核建议'
      )
      const saved = info(resolveNode(change.project, id))
      const mine = saved.proposals?.find((x) => x.summary === reason && (x.author || 'Agent') === proposal.author)
      return output(
        { ...saved, ...(mine ? { proposalId: mine.id, topic: mine.topic } : {}) },
        `${ref} 已提交待复核建议 ${mine?.id ?? ''} [${mine ? topicLabel(mine.topic) + ' · ' : ''}${proposalActionLabel(rawAction).badge}${proposal.title ? '·' + proposal.title : ''}]：${reason}`
      )
    }

    if (command === 'link') {
      if ([v.paper !== undefined, Boolean(v.trigger?.length), Boolean(v.parent?.length)].filter(Boolean).length !== 1)
        throw new Failure('请在 --paper、--trigger、--parent 中选择一种关系')
      if (triggerIds?.length) {
        const change = await patchNode(ctx, p.id, id, v.remove ? { removeTriggers: triggerIds } : { addTriggers: triggerIds })
        const changed = change.record.nodes.length > 0
        return output(
          { ...info(resolveNode(change.project, id)), changed },
          ref + (changed ? (v.remove ? ' 已解除触发虚线 ' : ' 已关联触发工作 ') : ' 关系未变化 ') + triggerIds.join('、')
        )
      }
      if (v.parent?.length) {
        if (isIdea(n)) throw new Failure('Idea 的版本关系请用 create idea --from 与 link --trigger；--parent 只用于 Work 和讨论')
        const ups = v.parent.map((raw) => resolveLocal(p, raw, '上游节点'))
        if (ups.some(isDiscussion)) throw new Failure('讨论不能作为上游依赖')
        const ids = ups.map((u) => u.id)
        if (v.remove && ids.some((u) => !n.parents.includes(u))) throw new Failure(id + ' 没有这些上游：' + ids.filter((u) => !n.parents.includes(u)).join('、'))
        if (v.remove && n.parents.every((u) => ids.includes(u))) throw new Failure('不能移除全部上游，节点至少保留一个父节点')
        const change = await patchNode(ctx, p.id, id, v.remove ? { removeParents: ids } : { addParents: ids })
        const changed = change.record.nodes.length > 0
        return output(
          { ...info(resolveNode(change.project, id)), changed },
          ref + (changed ? (v.remove ? ' 已移除上游 ' : ' 已补充上游 ') : ' 关系未变化 ') + ids.join('、')
        )
      }
      const paper = (await findPaper(requireValue(v.paper, '--paper').trim())).id
      const change = await patchNode(ctx, p.id, id, v.remove ? { removePapers: [paper] } : { addPapers: [paper] })
      const changed = change.record.nodes.length > 0 || Boolean(change.record.canvas)
      return output({ ...info(resolveNode(change.project, id)), changed }, ref + (changed ? (v.remove ? ' 已解除关联 ' : ' 已关联 ') : ' 关系未变化 ') + paper)
    }

    if (command === 'collapse') {
      const change = await updateCanvas(ctx, p.id, v.expand ? { expand: [id] } : { collapse: [id] }, v.expand ? '展开子树' : '折叠子树')
      return output({ ...info(resolveNode(change.project, id)), collapsed: !v.expand }, ref + (v.expand ? ' 已展开子树' : ' 已折叠子树'))
    }

    if (command === 'handoff') {
      const data = await handoff(p, id, requireValue(v.out, '--out'), await papers(), { full: Boolean(v.full) })
      return output({ ...info(n), ...data }, '已导出，未启动：' + data.out + '\n下发快照 ' + data.snapshot + '\n' + data.token)
    }

    if (command === 'record') {
      const body = await readMarkdown(requireValue(input, '--file'))
      const data = await record(ctx, p, id, body)
      return output({ ...info(n), execution: undefined, ...data }, [
        ref + (data.duplicate ? ' 相同回传已存在' : data.variant ? ' 已另存同轮差异稿' : ' 已归入工作') + '，Idea 未改动',
        ...data.ideas.map((i) => i.id + '@' + i.snapshotRev + (i.changed ? ' 方案已变，请核对适用范围' : '')),
        ...data.pending.map((r) => '待复核 ' + r.idea + ' ' + r.key)
      ].join('\n'))
    }

    // update: supports body (--file) and/or lightweight metadata/summary/result/status/metrics/review updates
    const expect = requireValue(v.expect, '--expect')
    if (v.freeze && v.unfreeze) throw new Failure('--freeze 与 --unfreeze 不能同时使用')
    if (v.judgment !== undefined && v['clear-judgment']) throw new Failure('--judgment 与 --clear-judgment 不能同时使用')
    const metricModes = [Boolean(v.metric?.length), Boolean(v['metric-set']?.length || v['metric-drop']?.length), Boolean(v['clear-metrics'])]
    if (metricModes.filter(Boolean).length > 1) throw new Failure('--metric（整表替换）、--metric-set/--metric-drop（按键修改）与 --clear-metrics 只能选一种')
    if (isDiscussion(n) && ['status', 'failure', 'review', 'metric', 'metric-set', 'metric-drop', 'clear-metrics', 'result', 'judgment', 'clear-judgment'].some((key) => seen.has(key))) {
      throw new Failure('讨论只支持更新标题、正文、摘要或冻结标记')
    }
    const setFields: NonNullable<NodePatch['set']> = {}
    if (input) {
      const body = await readMarkdown(input)
      const wholeNode =
        /^---[ \t]*\r?\n/.test(body) &&
        body !== n.body &&
        (body === (await readFile(n.filePath, 'utf8')) ||
          (!n.body.startsWith('---') && /^id: .+$/m.test(body.split(/\r?\n---(?:\r?\n|$)/, 1)[0])))
      if (
        (n.rev === expect || sameContentSince(n, expect)) &&
        (wholeNode || body.startsWith('# 研究分支上下文：') || /^<!-- ideas-run /m.test(body) || receipts(n).some((r) => !body.includes(r.block)))
      ) {
        throw new Failure('仅提交修订后的 body，保留原有回传区块。新结果使用 record')
      }
      setFields.body = body
    }
    if (v.title !== undefined) setFields.title = requireValue(v.title, '--title').trim()
    const nextStatus = parseNodeStatus(v.status)
    checkFailure(nextStatus, v.failure, n)
    if (nextStatus !== undefined) setFields.status = nextStatus
    if (v['clear-metrics']) setFields.metrics = []
    else if (v.metric?.length) setFields.metrics = parseMetrics(v.metric)
    else if (v['metric-set']?.length || v['metric-drop']?.length) {
      setFields.metrics = mergeMetrics(n.metrics, (v['metric-set'] ?? []).map(parseMetric), (v['metric-drop'] ?? []).map((k) => k.trim()))
    }
    if (v.failure !== undefined) setFields.failureReason = v.failure.trim() || null
    if (v['clear-judgment']) setFields.judgment = null
    else if (v.judgment !== undefined) setFields.judgment = requireValue(v.judgment, '--judgment').trim()
    if (v.freeze) setFields.frozen = true
    else if (v.unfreeze) setFields.frozen = false

    const patch: NodePatch = {
      decisionNote: v['decision-note'],
      ...(Object.keys(setFields).length ? { set: setFields } : {}),
      ...(v.summary !== undefined ? { summary: v.summary } : {}),
      ...(v.result !== undefined ? { result: v.result.trim() || null } : {}),
      ...(v.review?.length ? { review: v.review } : {})
    }
    if (!patch.set && patch.summary === undefined && patch.result === undefined && !patch.review?.length) {
      throw new Failure('请至少提供 --file、--summary、--result、--judgment、--title、--status、--freeze/--unfreeze、--metric*、--failure 或 --review 之一')
    }

    const result = await updateNodeSafe(ctx, p.id, id, patch, expect, input ? '修订正文' : '更新摘要与状态')
    if (!result.ok) {
      throw new Failure(
        '版本冲突：' + id + ' 在你读取后已被修改，本次未写入，候选稿保存在 ' + result.candidate + '。' +
          (input
            ? '请以你上次读取的正文为原稿，与返回的 current.body（最新正文）和候选稿三方合并，保留双方新增内容，再用 --expect ' + result.current.rev + ' 写回。'
            : '请 ideas read 核对最新内容后，用 --expect ' + result.current.rev + ' 重新提交。'),
        {
          conflict: true,
          candidate: result.candidate,
          rev: result.current.rev,
          current: { ...info(result.current), ...(input ? { body: result.current.body } : {}) }
        }
      )
    }
    const saved = info(resolveNode(result.project, id))
    output({ ...saved, reviewed: v.review }, '已保存 ' + saved.path + ' · ' + saved.rev)
  }

  if (['list', 'brief', 'read', 'context'].includes(command)) await execute()
  else await withVaultLock(ctx, execute)
}

async function createCard(
  p: ProjectRecord,
  ctx: VaultCtx,
  anchor: ResearchNode | undefined,
  kind: string,
  opts: { file?: string; title?: string; summary?: string; result?: string; status?: NodeStatus; failureReason?: string; metrics?: MetricEntry[]; triggers?: string[] }
) {
  const work = kind === 'work'
  const discussion = kind === 'discussion'
  if (discussion && p.kind !== 'research') throw new Failure('讨论只能挂在研究课题的 Idea 或 Work 下')
  if (anchor && isDiscussion(anchor)) throw new Failure('请指定 Idea 或 Work，不能从讨论派生节点')
  if (anchor && kind === 'idea' && !isIdea(anchor)) throw new Failure('请从 Idea 留版本（若要标注由某 Work 催生，请附加 --trigger W）')
  if (anchor) requireValue(opts.title, '--title')
  if (!anchor) {
    if (opts.file) {
      const result = await importIdea(ctx, p.id, opts.file, { title: opts.title, summary: opts.summary })
      const node = resolveNode(result.project, result.nodeId)
      const unresolved = unresolvedLinks(node)
      return output(
        { ...info(node), existed: result.existed, source: sourceOf(node), unresolved },
        (result.existed ? '来源已导入，原稿未动：' : '已创建 ') +
          p.id +
          '/' +
          node.id +
          '\n' +
          node.filePath +
          (unresolved.length ? '\n待定位 ' + unresolved.join('、') : '')
      )
    }
    const saved = await createNode(ctx, {
      projectId: p.id,
      title: requireValue(opts.title, '--title').trim(),
      type: 'hypothesis',
      status: opts.status,
      failureReason: opts.failureReason,
      summary: opts.summary,
      metrics: opts.metrics,
      triggeredBy: opts.triggers,
      body: opts.summary ? `${opts.summary.trim()}\n` : ''
    })
    const n = info(resolveNode(saved.project, saved.nodeId))
    return output({ ...n, existed: false }, '已创建 ' + p.id + '/' + n.id + '\n' + n.path)
  }
  const saved = await createNode(ctx, {
    projectId: p.id,
    title: opts.title!.trim(),
    summary: opts.summary,
    result: opts.result,
    status: opts.status,
    metrics: opts.metrics,
    failureReason: opts.failureReason,
    type: discussion ? 'discussion' : work ? 'experiment' : 'hypothesis',
    parents: [anchor.id],
    deriveFrom: kind === 'idea' ? anchor.id : undefined,
    triggeredBy: opts.triggers,
    body: opts.file ? await readMarkdown(opts.file) : undefined
  })
  const n = info(resolveNode(saved.project, saved.nodeId))
  output({ ...n, existed: false }, '已创建 ' + p.id + '/' + n.id + '\n' + n.path)
}

main().catch((err) => {
  const message =
    (argv.includes('record') && !(err instanceof PartialWrite) ? '未归入工作。' : '') +
    (err instanceof Error ? err.message : String(err))
  const details = err instanceof Failure ? err.details : err instanceof PartialWrite ? { saved: err.saved } : {}
  const hint = (input ? '输入文件保留在 ' + input + '。' : '') + '请核对路径、ID 和最新内容后重试。'
  if (json) console.log(JSON.stringify({ ok: false, error: message, ...details, input, hint }))
  else console.error(message + '\n' + hint)
  process.exitCode = err instanceof Failure && err.details.conflict ? 3 : 1
})
