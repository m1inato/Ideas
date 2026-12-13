import { parseArgs } from 'node:util'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { estimateTokens } from '../shared/tokens'
import { compileBranchContext, compileBriefContext } from './context'
import { handoff, record } from './handoff'
import { importIdea, readMarkdown } from './imports'
import { isSafeSegment } from './fsutil'
import { listPapers, upsertPaper } from './papers'
import {
  decisionsFor, proposalsFor, progressAt, workResult,
  isDiscussion,
  isIdea,
  isWork,
  nodeById,
  pendingFor,
  PROPOSAL_ACTIONS,
  proposalActionLabel,
  receipts,
  role,
  sourceOf,
  workState
} from '../shared/research'
import type { MetricEntry, NodePatch, NodeStatus, ProjectRecord, ProjectStatus, ProposalAction, ResearchNode } from '../shared/types'
import {
  createNode,
  createProject,
  listProjects,
  loadProject,
  PartialWrite,
  patchNode,
  updateCanvas,
  updateNodeSafe,
  withVaultLock,
  type VaultCtx
} from './vault'

const usage = `ideas list [--project P | --papers | --reviews]
ideas brief P/N
ideas read P/N
ideas context P/N
ideas create project --title 标题 [--idea 核心思路] [--status 状态] [--empty]
ideas create paper (--arxiv 编号或链接 | --id ID --title 标题) [--title 标题] [--title-zh 中文] [--venue 会议] [--year 年份] [--problem 问题] [--mechanism 做法] [--limitations 局限] [--reusable 可复用] [--link P/N]
ideas create idea --project P (--file report.md | --title 标题) [--title 标题] [--summary 核心主张]
ideas create idea --from P/N --title 新方案 [--summary 核心主张] [--trigger W]
ideas create work --under P/N --title 目标 [--summary 摘要] [--result 已有结论] [--status 状态] [--failure 原因与依据] [--metric "键=值|变化"] [--file plan.md]
ideas create discussion --under P/N --title 争议点 [--summary 摘要] [--file discussion.md]
ideas link P/N (--paper ID | --trigger W) [--remove]
ideas update P/N --expect REV [--file body.md] [--title 标题] [--summary 核心主张] [--result 结论] [--judgment 当前判断] [--clear-judgment] [--status 状态] [--failure 原因与依据] [--freeze | --unfreeze] [--decision-note 说明] [--metric "键=值|变化"] [--clear-metrics] [--review KEY ...]
ideas propose P/N (--action freeze|unfreeze|adopt|abandon|branch|revisit|review --reason 依据与建议 [--title 分支标题] [--topic 主题] [--basis W ...] [--author 来源] [--replace ID] | --pick 序号或ID | --drop ID或all | --clear [--topic 主题]) [--expect REV] [--decision-note 说明]
ideas collapse P/N [--expand]
ideas handoff P/W --out task.md
ideas record P/W --file result.md
通用选项  --json  --vault PATH  --shiori PATH  --help
接手研究时优先运行 brief 查看当前判断、工作结论、历史取舍与按需深读清单，再对具体节点调用 read 读取单卡，context 读取全分支。
Idea 与 Work 可写 active 进行中、merged 已采纳、abandoned 已放弃。采纳、放弃与冻结由研究者决定；Agent 提出路线建议时使用 propose 写入待复核队列，不直接篡改状态或冻结标记。`

const NODE_STATUSES: NodeStatus[] = ['active', 'merged', 'abandoned']
const PROJECT_STATUSES: ProjectStatus[] = ['idea', 'exploring', 'experimenting', 'writing', 'paused', 'done']

class Failure extends Error {
  constructor(message: string, readonly details: Record<string, unknown> = {}) { super(message) }
}
function requireValue(s: string | undefined, flag: string): string {
  if (!s?.trim()) throw new Failure('缺少 ' + flag + '，请参阅 ideas --help')
  return s
}

function parseMetrics(raw: string[] | undefined): MetricEntry[] | undefined {
  if (!raw?.length) return undefined
  return raw.map((item) => {
    const eq = item.indexOf('=')
    if (eq <= 0) throw new Failure('指标格式应为 "键=值" 或 "键=值|变化"：' + item)
    const key = item.slice(0, eq).trim()
    const rest = item.slice(eq + 1)
    const pipe = rest.indexOf('|')
    const value = (pipe >= 0 ? rest.slice(0, pipe) : rest).trim()
    const delta = pipe >= 0 ? rest.slice(pipe + 1).trim() : undefined
    if (!key || !value) throw new Failure('指标键和值不能为空：' + item)
    return delta ? { key, value, delta } : { key, value }
  })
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

function parseRef(raw: string): [string, string] {
  const parts = raw.split('/')
  if (parts.length !== 2 || !parts.every(isSafeSegment)) throw new Failure('请按完整 ID 指定 课题/节点：' + raw)
  return [parts[0], parts[1]]
}

function info(n: ResearchNode) {
  const { projectId, id, rev, title, parents, triggeredBy, papers, status, frozen, judgment, judgmentAt, proposal, filePath, metrics } = n
  return {
    project: projectId,
    id,
    rev,
    title,
    role: role(n),
    ...(isDiscussion(n) ? {} : { status, failureReason: n.failureReason }),
    ...(frozen ? { frozen: true } : {}),
    ...(judgment ? { judgment, judgmentAt } : {}),
    ...(proposal ? { proposal, proposals: proposalsFor(n) } : {}),
    parents,
    ...(triggeredBy?.length ? { triggeredBy } : {}),
    papers,
    metrics,
    path: filePath,
    summary: typeof n.extra?.summary === 'string' ? n.extra.summary : undefined,
    result: workResult(n) || undefined,
    execution: workState(n) || undefined
  }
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
      'clear-metrics': bool,
      failure: str,
      paper: str,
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
      out: str
    }
  })

  if (v.vault !== undefined) requireValue(v.vault, '--vault')
  if (v.shiori !== undefined) requireValue(v.shiori, '--shiori')
  if (v.file !== undefined) requireValue(v.file, '--file')
  if (v.help || !argv.length) return output({ usage }, usage)

  const [command, target] = positionals
  const allowed = new Map<string, string[]>([
    ['list', ['project', 'papers', 'reviews']],
    ['brief', []],
    ['read', []],
    ['context', []],
    [
      'create',
      [
        'project', 'from', 'under', 'file', 'title', 'title-zh', 'idea', 'summary', 'result',
        'status', 'metric', 'arxiv', 'id', 'venue', 'year', 'problem', 'mechanism', 'limitations',
        'reusable', 'link', 'empty', 'trigger'
      ]
    ],
    ['link', ['paper', 'trigger', 'remove']],
    [
      'update',
      [
        'file', 'expect', 'review', 'summary', 'result', 'judgment', 'clear-judgment',
        'decision-note', 'title', 'status', 'freeze', 'unfreeze', 'metric', 'clear-metrics', 'failure'
      ]
    ],
    ['propose', ['pick', 'expect', 'decision-note', 'author', 'action', 'reason', 'title', 'topic', 'replace', 'drop', 'basis', 'clear']],
    ['collapse', ['expand']],
    ['handoff', ['out']],
    ['record', ['file']]
  ])

  if (target === 'discussion') allowed.set('create', ['under', 'title', 'summary', 'file'])
  if (target === 'work' || target === 'idea') allowed.get('create')!.push('failure')
  if (!allowed.has(command) || positionals.length !== (command === 'list' ? 1 : 2)) throw new Failure(usage)
  const repeatable = new Set(['review', 'metric', 'trigger', 'basis'])
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (
      !['json', 'vault', 'shiori', ...allowed.get(command)!].includes(token.name) ||
      (seen.has(token.name) && !repeatable.has(token.name))
    ) {
      throw new Failure('多余或重复参数 --' + token.name)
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

  if (command === 'list' && v.project === undefined) {
    if (v.papers && v.reviews) throw new Failure('请分别使用 list --papers 或 list --reviews')
    if (v.papers) {
      const items = (await papers()).map(({ id, title, titleZh, venue, year, arxiv, vaultFilePath, rev }) => ({
        id, title, titleZh, venue, year, arxiv, path: vaultFilePath, rev
      }))
      return output({ papers: items }, items.map((p) => p.id + '\t' + (p.titleZh || p.title)).join('\n') || '没有论文')
    }
    if (v.reviews) {
      const allProjects = await listProjects(ctx)
      const proposals = allProjects.flatMap((p) =>
        p.nodes
          .filter((n) => Boolean(n.proposal))
          .map((n) => ({
            project: p.id,
            projectTitle: p.title,
            id: n.id,
            title: n.title,
            role: role(n),
            status: n.status,
            frozen: Boolean(n.frozen),
            rev: n.rev,
            proposals: proposalsFor(n),
            proposal: n.proposal!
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
        ...proposals.flatMap((item) => item.proposals.map((p, i) =>
          `${item.project}/${item.id}\t${p.id || i + 1}. ${p.author || 'Agent'} [${proposalActionLabel(p.action).badge}${p.title ? '·' + p.title : ''}]\t${item.title}\t${p.summary}`)),
        ...unreviewedReceipts.map((r) => `${r.project}/${r.idea}\t[待Agent分析回传]\t${r.work}\t${r.key}`)
      ].join('\n') || '当前无待复核事项'
      return output({ proposals, unreviewedReceipts }, text)
    }
    const projects = (await listProjects(ctx)).map(({ id, title, status, dirPath, nodes }) => ({
      id, title, status, path: dirPath, count: nodes.length
    }))
    return output({ vault: ctx.vaultPath, projects }, projects.map((p) => p.id + '\t' + p.title).join('\n') || '请先新建课题')
  }
  if (v.papers) throw new Failure('请单独使用 list --papers')
  if (v.reviews) throw new Failure('请单独使用 list --reviews')
  if (v.file) input = resolve(v.file)

  // create project / create paper do not require an existing project/node positional ref
  if (command === 'create' && target === 'project') {
    const title = requireValue(v.title, '--title').trim()
    const created = await createProject(ctx, {
      title,
      coreIdea: v.idea?.trim() || v.summary?.trim(),
      status: parseProjectStatus(v.status) ?? 'exploring',
      empty: Boolean(v.empty)
    })
    return output(
      { id: created.id, title: created.title, status: created.status, path: created.dirPath },
      '已创建课题 ' + created.id + '\t' + created.title + '\n' + created.dirPath
    )
  }

  if (command === 'create' && target === 'paper') {
    if (v.status !== undefined) throw new Failure('论文不设置节点状态')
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
    let linkedTo: string | undefined
    if (v.link) {
      const [projId, nodeId] = parseRef(v.link)
      await patchNode(ctx, projId, nodeId, { addPapers: [paper.id] })
      linkedTo = `${projId}/${nodeId}`
    }
    return output(
      {
        id: paper.id,
        title: paper.title,
        titleZh: paper.titleZh,
        existed,
        linkedTo,
        path: paper.vaultFilePath,
        rev: paper.rev
      },
      (existed ? '已更新论文 ' : '已创建论文 ') + paper.id + '\t' + (paper.titleZh || paper.title) + (linkedTo ? ` → 已关联 ${linkedTo}` : '')
    )
  }

  const create = command === 'create'
  if (
    create &&
    (!['idea', 'work', 'discussion'].includes(target) ||
      [v.from, v.project, v.under].filter((i) => i !== undefined).length !== 1 ||
      (target !== 'idea') !== (v.under !== undefined) ||
      (v.from !== undefined && v.file !== undefined))
  ) {
    throw new Failure(usage)
  }

  const path = v.project !== undefined ? [v.project] : (create ? v.from || v.under || '' : target).split('/')
  if (path.length !== (v.project !== undefined ? 1 : 2) || !path.every(isSafeSegment)) {
    throw new Failure('请按完整 ID 指定课题或 课题/节点')
  }
  const [projectId, id] = path

  const triggers = v.trigger?.map((raw) => {
    if (!raw.includes('/')) {
      if (!isSafeSegment(raw)) throw new Failure('请指定有效的工作 ID')
      return raw
    }
    const [owner, workId] = parseRef(raw)
    if (owner !== projectId) throw new Failure('触发工作必须属于当前课题 ' + projectId)
    return workId
  })
  if (create && triggers?.length && (target === 'work' || input)) {
    throw new Failure('请先创建节点，再用 link 为 Idea 关联触发工作')
  }

  async function execute() {
    const p = await loadProject(ctx, projectId)
    if (!p) throw new Failure('课题不存在或 project.yaml 无法解析，请核对 ideas list')
    if (command === 'list') {
      const nodes = p.nodes.map(info)
      return output({ project: p.id, nodes }, nodes.map((n) => [n.id, n.role, n.title, n.execution].filter(Boolean).join('\t')).join('\n'))
    }
    if (triggers?.length && !v.remove && triggers.some((tid) => !isWork(nodeById(p, tid)))) {
      throw new Failure('触发来源必须是 Work')
    }
    if (create) {
      if (target === 'idea' && input && (v.status !== undefined || v.failure !== undefined)) {
        throw new Failure('导入稿件后请用 update 设置状态与原因')
      }
      const status = parseNodeStatus(v.status)
      checkFailure(status, v.failure)
      return createCard(p, ctx, id, target, {
        file: input,
        title: v.title,
        summary: v.summary,
        result: v.result,
        status,
        failureReason: v.failure?.trim(),
        metrics: parseMetrics(v.metric),
        triggers
      })
    }

    const n = nodeById(p, id)
    const ref = p.id + '/' + id

    if (command === 'read') {
      return output({ ...info(n), body: n.body, media: n.media, createdAt: n.createdAt, updatedAt: n.updatedAt,
        progressAt: isWork(n) ? progressAt(n) : undefined, decisions: decisionsFor(n), tokens: estimateTokens(n.body) }, n.body)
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
      if (v.drop !== undefined) {
        if (v.clear || v.pick !== undefined || v.action || v.reason || v.basis?.length || v.author || v.replace || v.title || v.topic) {
          throw new Failure('请单独使用 --drop <ID|all> 清理过期建议')
        }
        const dropTarget = requireValue(v.drop, '--drop').trim()
        const change = await patchNode(ctx, p.id, id, { expect: v.expect ?? n.rev, dropProposal: dropTarget }, '清理过期建议')
        return output({ ...info(nodeById(change.project, id)), dropped: dropTarget }, ref + ' 已清理过期建议 ' + dropTarget)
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
        const updated = info(nodeById(change.project, id))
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
      const basisIds = (v.basis ?? []).map((raw) => {
        if (!raw.includes('/')) {
          if (!isSafeSegment(raw)) throw new Failure('请指定有效的依据节点 ID：' + raw)
          nodeById(p, raw)
          return raw
        }
        const [ownerProj, nodeId] = parseRef(raw)
        if (ownerProj !== p.id) throw new Failure('依据节点必须属于当前课题 ' + p.id)
        nodeById(p, nodeId)
        return nodeId
      })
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
      const saved = info(nodeById(change.project, id))
      return output(
        { ...saved },
        `${ref} 已提交待复核建议 [${proposalActionLabel(rawAction).badge}${proposal.title ? '·' + proposal.title : ''}]：${reason}`
      )
    }

    if (command === 'link') {
      if (v.paper && v.trigger?.length) throw new Failure('请分别使用 --paper 或 --trigger')
      if (triggers?.length) {
        const change = await patchNode(ctx, p.id, id, v.remove ? { removeTriggers: triggers } : { addTriggers: triggers })
        const changed = change.record.nodes.length > 0
        return output(
          { ...info(nodeById(change.project, id)), changed },
          ref + (changed ? (v.remove ? ' 已解除触发虚线 ' : ' 已关联触发工作 ') : ' 关系未变化 ') + triggers.join('、')
        )
      }
      const paper = requireValue(v.paper, '--paper')
      const change = await patchNode(ctx, p.id, id, v.remove ? { removePapers: [paper] } : { addPapers: [paper] })
      const changed = change.record.nodes.length > 0 || Boolean(change.record.canvas)
      return output({ ...info(nodeById(change.project, id)), changed }, ref + (changed ? (v.remove ? ' 已解除关联 ' : ' 已关联 ') : ' 关系未变化 ') + paper)
    }

    if (command === 'collapse') {
      const change = await updateCanvas(ctx, p.id, v.expand ? { expand: [id] } : { collapse: [id] }, v.expand ? '展开子树' : '折叠子树')
      return output({ ...info(nodeById(change.project, id)), collapsed: !v.expand }, ref + (v.expand ? ' 已展开子树' : ' 已折叠子树'))
    }

    if (command === 'handoff') {
      const data = await handoff(p, id, requireValue(v.out, '--out'), await papers())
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
    if (isDiscussion(n) && ['status', 'failure', 'review', 'metric', 'clear-metrics', 'result', 'judgment', 'clear-judgment'].some((key) => seen.has(key))) {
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
        n.rev === expect &&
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
    const nextMetrics = parseMetrics(v.metric)
    if (v['clear-metrics']) setFields.metrics = []
    else if (nextMetrics) setFields.metrics = nextMetrics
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
      throw new Failure('请至少提供 --file、--summary、--result、--judgment、--title、--status、--freeze/--unfreeze、--metric、--failure 或 --review 之一')
    }

    const result = await updateNodeSafe(ctx, p.id, id, patch, expect, input ? '修订正文' : '更新摘要与状态')
    if (!result.ok) {
      throw new Failure('版本冲突，请重新读取 context 合并。候选稿 ' + result.candidate + '，当前 REV ' + result.current.rev, {
        conflict: true,
        candidate: result.candidate,
        rev: result.current.rev,
        current: info(result.current)
      })
    }
    const saved = info(nodeById(result.project, id))
    output({ ...saved, reviewed: v.review }, '已保存 ' + saved.path + ' · ' + saved.rev)
  }

  if (['list', 'brief', 'read', 'context'].includes(command)) await execute()
  else await withVaultLock(ctx, execute)
}

async function createCard(
  p: ProjectRecord,
  ctx: VaultCtx,
  parent: string | undefined,
  kind: string,
  opts: { file?: string; title?: string; summary?: string; result?: string; status?: NodeStatus; failureReason?: string; metrics?: MetricEntry[]; triggers?: string[] }
) {
  const work = kind === 'work'
  const discussion = kind === 'discussion'
  const anchor = parent && nodeById(p, parent)
  if (discussion && p.kind !== 'research') throw new Failure('讨论只能挂在研究课题的 Idea 或 Work 下')
  if (anchor && isDiscussion(anchor)) throw new Failure('请指定 Idea 或 Work，不能从讨论派生节点')
  if (anchor && kind === 'idea' && !isIdea(anchor)) throw new Failure('请从 Idea 留版本（若要标注由某 Work 催生，请附加 --trigger W）')
  if (parent) requireValue(opts.title, '--title')
  if (!parent) {
    if (opts.file) {
      const result = await importIdea(ctx, p.id, opts.file, { title: opts.title, summary: opts.summary })
      const node = nodeById(result.project, result.nodeId)
      const unresolved = Array.isArray(node.extra?.unresolved) ? node.extra.unresolved : []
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
    const n = info(nodeById(saved.project, saved.nodeId))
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
    parents: [parent],
    deriveFrom: kind === 'idea' ? parent : undefined,
    triggeredBy: opts.triggers,
    body: opts.file ? await readMarkdown(opts.file) : undefined
  })
  const n = info(nodeById(saved.project, saved.nodeId))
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
