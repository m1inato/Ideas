import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, access } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { PaperRecord, ProjectRecord, ResearchNode } from '../shared/types'
import { localDay, isWork, nodeById, owners, pendingFor, receipts } from '../shared/research'
import { atomicWrite, isInside, verifyRevision } from './fsutil'
import { compileBranchContext, compileBriefContext } from './context'
import { planRev } from './revs'
import { PartialWrite, updateBody, type VaultCtx } from './vault'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const identity = (n: ResearchNode) => typeof n.extra?.identity === 'string' ? n.extra.identity : n.authoredAt ?? n.id
const binding = (node: ResearchNode) => ({ id: node.id, rev: node.rev, identity: identity(node), plan: planRev(node) })
/** `plan` is absent in manifests written before plan fingerprints existed. */
type Binding = Omit<ReturnType<typeof binding>, 'plan'> & { plan?: string }
interface Manifest {
  project: string
  work: Binding
  ideas: Binding[]
  run: string
  issued: string
}

function requireWork(p: ProjectRecord, id: string): ResearchNode {
  const work = nodeById(p, id)
  if (!isWork(work)) throw new Error('请用 list 选择 Work 的完整 ID')
  return work
}

/** The digest binds an exported receipt to the complete immutable local task,
 * including every parent version. Export is exclusive and never starts a job. */
export async function handoff(p: ProjectRecord, id: string, output: string, papers: PaperRecord[], options: { full?: boolean } = {}) {
  const work = requireWork(p, id)
  const ideas = owners(p, work)
  if (!ideas.length) throw new Error('工作缺少上游 Idea，请先在画布关联')
  if (!work.body.trim() && (!work.title.trim() || ['新工作', '同级节点'].includes(work.title)))
    throw new Error('请先把工作目标写在标题或正文')
  const out = resolve(output)
  const parent = await realpath(resolve(out, '..'))
  const root = dirname(dirname(await realpath(p.dirPath)))
  const parts = relative(root, parent).split(sep)
  if (isInside(parent, root) && (parts[0] === 'papers' ||
    (parts[0] === 'projects' && ['nodes', 'handoffs'].includes(parts[2])))) {
    throw new Error('请将任务导出到节点、论文和快照目录以外')
  }
  await access(out).then(() => { throw new Error('导出文件已存在，请更换 --out') }, (err) => {
    if (err.code !== 'ENOENT') throw err
  })
  const run = randomUUID()
  const meta: Manifest = {
    run, project: p.id, work: binding(work), ideas: ideas.map(binding), issued: new Date().toISOString()
  }
  // The executor gets the frozen texts plus a short map of what is already known. The full branch
  // (every sibling's plan and log, local paths) is opt-in: it grows with each round and means nothing on a server.
  const background = options.full
    ? compileBranchContext(p, id, papers, ideas.map((n) => n.id)).related
    : compileBriefContext(p, id, papers, { handoff: true }).markdown
  const task = [
    '# ' + work.title,
    '课题 ' + p.id + ' · Work ' + work.id + '@' + work.rev + ' · ' + meta.issued,
    '对应方案 ' + ideas.map((n) => n.id + '@' + n.rev).join('、'),
    '本文件只固定交接内容，导出不代表开始运行。仅在获准范围内执行。以本轮工作为准，历史观测和计划分开。',
    '## 回传方法',
    '新建 result.md，首行原样保留任务顶部的 ideas-run 注释。只返回本轮报告，首段写最影响判断的结果或异常。记录目标、实际做法、对照口径、数据来源、异常和下一步。未运行或失败请明确说明。按需列代码提交、运行 ID、配置、数字、图表和日志路径，大文件留在服务器。',
    '对照或判断依据缺失时先补足方案，保留事后改口径的理由。不要改写 Idea。带回本地后运行 ideas record ' + p.id + '/' + id + ' --file result.md。',
    '## 下发原稿',
    ...[work, ...ideas].flatMap((n) => ['### ' + n.id + ' · ' + n.title, n.body]),
    '## 补充背景',
    background
  ].join('\n\n')
  const payload = '<!-- ideas-binding ' + Buffer.from(JSON.stringify(meta)).toString('base64url') + ' -->\n' + task
  const token = '<!-- ideas-run ' + run + '.' + digest(payload) + ' -->'
  const snapshot = join(p.dirPath, 'handoffs', run + '.md')
  for (const node of [work, ...ideas]) await verifyRevision(node.filePath, node.rev)
  await atomicWrite(snapshot, payload, null)
  try {
    await atomicWrite(out, token + '\n' + task, null)
  } catch (err) {
    throw new PartialWrite([snapshot], new Error('未导出 ' + out + '，原稿未变：' + String(err)))
  }
  return { run, token, snapshot, out, ideas: meta.ideas, started: false }
}

export async function record(ctx: VaultCtx, p: ProjectRecord, id: string, raw: string) {
  const work = requireWork(p, id)
  const matches = [...raw.matchAll(/^<!-- ideas-run ([0-9a-f-]{36})\.([0-9a-f]{64}) -->[ \t]*\r?$/gm)]
  if (matches.length !== 1 || /<!--\s*\/?ideas-(?:result|binding)/i.test(raw))
    throw new Error('需要唯一的原始 ideas-run 标识和本轮结果，请勿回传任务全文')
  const [token, run, sha] = matches[0]
  const report = raw.replace(token, '').replace(/^\n/, '')
  if (!report.trim() || report.includes('## 下发原稿')) throw new Error('请附实际结果或异常说明')
  const snapshot = join(p.dirPath, 'handoffs', run + '.md')
  const payload = await readFile(snapshot, 'utf8').catch(() => { throw new Error('轮次不存在，请核对原任务及所在课题') })
  const encoded = /^<!-- ideas-binding ([\w-]+) -->/.exec(payload)?.[1]
  if (!encoded || digest(payload) !== sha) throw new Error('快照与标识不符，请核对原始交接文件')
  const manifest: Manifest = JSON.parse(Buffer.from(encoded, 'base64url').toString())
  if (manifest.project !== p.id || manifest.work.id !== id || manifest.run !== run || manifest.work.identity !== identity(work))
    throw new Error('工作与任务不匹配，请核对项目、Work 和轮次')
  const ideas = manifest.ideas.map((old) => {
    const n = nodeById(p, old.id)
    if (isWork(n) || identity(n) !== old.identity) throw new Error('原方案已被替换，请核实原节点')
    // Only a change to the plan text matters for applicability; proposals and judgments are commentary.
    const changed = old.plan ? old.plan !== planRev(n) : old.rev !== n.rev
    return { id: n.id, rev: n.rev, snapshotRev: old.rev, changed, ...(old.plan ? { plan: old.plan } : {}) }
  })
  const key = run + '.' + digest(raw)
  const prior = receipts(work).filter((r) => r.work === id && r.key.startsWith(run + '.'))
  const duplicate = prior.some((r) => r.key === key)
  const variant = prior.some((r) => r.key !== key)
  let project = p
  if (!duplicate) {
    const versions = Object.fromEntries(ideas.map((i) => [i.id, i.plan ? i.snapshotRev + ':' + i.plan : i.snapshotRev]))
    const body = work.body + [
      '\n', '## ' + (variant ? '同轮差异稿' : '工作回传') + ' · ' + localDay(new Date().toISOString()),
      '[下发快照](handoffs/' + run + '.md) · ' + ideas.map((i) => i.id + '@' + i.snapshotRev).join('、'), '',
      '<!-- ideas-result ' + key + ' ' + encodeURIComponent(id) + ' ' + encodeURIComponent(JSON.stringify(versions)) + ' -->',
      report, '<!-- /ideas-result -->', ''
    ].join('\n')
    const saved = await updateBody(ctx, p.id, id, body, work.rev)
    if (!saved.ok) throw new Error('工作已变更，候选稿在 ' + saved.candidate + '，请重读后重新 record')
    project = saved.project
  }
  const pending = ideas.flatMap(({ id }) => pendingFor(project, nodeById(project, id)).map((r) => ({ idea: id, key: r.key })))
  return { run, key, snapshot, duplicate, variant, ideas: ideas.map(({ plan: _plan, ...rest }) => rest), pending, rev: nodeById(project, id).rev }
}
