import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decodeXmlEntities,
  fetchArxivMetadata,
  importArxiv,
  importPdf,
  listPapers,
  parseArxivId,
  patchPaper,
  savePaper,
  type PaperCtx
} from '../src/main/papers'
import { tempDir } from './helpers'

const FEED = `<?xml version="1.0"?><feed><entry>
<id>http://arxiv.org/abs/2310.06825v1</id><published>2023-10-10T17:54:58Z</published>
<title>Mistral 7B &amp; Friends</title>
<summary>We introduce Mistral 7B, a 7-billion-parameter language model &lt;fast&gt;.</summary>
<author><name>Albert Q. Jiang</name></author><author><name>Alexandre Sablayrolles</name></author>
</entry></feed>`

const okFetch = vi.fn(async () => new Response(FEED, { status: 200 }))

let vault: string
let shiori: string
let ctx: PaperCtx

beforeEach(() => {
  const root = tempDir()
  vault = join(root, 'vault')
  shiori = join(root, 'shiori')
  mkdirSync(join(vault, 'papers'), { recursive: true })
  ctx = { vaultPath: vault, shioriPath: shiori, fetch: okFetch }
  okFetch.mockClear()
})

describe('arXiv ids', () => {
  it.each([
    ['2310.06825', '2310.06825'],
    ['2310.06825v3', '2310.06825'],
    ['https://arxiv.org/abs/2310.06825v2', '2310.06825'],
    ['https://arxiv.org/pdf/2310.06825.pdf', '2310.06825'],
    ['hep-th/9901001', 'hep-th/9901001'],
    ['https://arxiv.org/abs/math.GT/0309136v1', 'math.GT/0309136'],
    ['hello', null]
  ])('%s → %s', (input, expected) => {
    expect(parseArxivId(input)).toBe(expected)
  })

  it('decodes XML entities in metadata', () => {
    expect(decodeXmlEntities('A &amp; B &lt;x&gt; &#233; &#x4e2d;')).toBe('A & B <x> é 中')
  })

  it('turns API errors into readable messages', async () => {
    const bad = async (): Promise<Response> => new Response('<feed><entry><id>https://arxiv.org/api/errors#x</id></entry></feed>', { status: 400 })
    await expect(fetchArxivMetadata('hello', bad)).rejects.toThrow('无法识别')
    const timeout = async (): Promise<Response> => {
      throw Object.assign(new Error('t'), { name: 'TimeoutError' })
    }
    await expect(fetchArxivMetadata('2310.06825', timeout)).rejects.toThrow('超时')
  })
})

describe('importing never overwrites notes', () => {
  it('re-importing an existing arXiv paper keeps the notes', async () => {
    const first = await importArxiv(ctx, 'https://arxiv.org/abs/2310.06825')
    expect(first.existed).toBe(false)
    expect(first.paper.title).toBe('Mistral 7B & Friends')
    expect(first.paper.notesBody).toContain('<fast>')
    await patchPaper(ctx, '2310.06825', { idea: { keyMechanism: 'sliding window attention' } })
    const again = await importArxiv(ctx, '2310.06825v2')
    expect(again.existed).toBe(true)
    expect(again.paper.idea.keyMechanism).toBe('sliding window attention')
    expect(okFetch).toHaveBeenCalledTimes(1)
  })

  it('imports a dropped PDF (arXiv metadata from the file name)', async () => {
    const pdf = new Uint8Array(Buffer.from('%PDF-1.7\n...'))
    const res = await importPdf(ctx, pdf, '2310.06825v2.pdf')
    expect(res.paper.title).toBe('Mistral 7B & Friends')
    expect(res.paper.pdfPath).toBe(join(vault, 'papers', 'files', '2310.06825.pdf'))
    const plain = await importPdf(ctx, pdf, 'My Survey.pdf')
    expect(plain.paper.title).toBe('My Survey')
    await expect(importPdf(ctx, new Uint8Array(Buffer.from('hello')), 'x.pdf')).rejects.toThrow('不是 PDF')
  })
})

describe('saving paper notes', () => {
  it('keeps unknown frontmatter and detects concurrent edits', async () => {
    const f = join(vault, 'papers', 'p1.md')
    writeFileSync(f, '---\nid: p1\ntitle: P1\naliases: [pone]\n---\nbody\n')
    const [p] = await listPapers(ctx)
    const res = await savePaper(ctx, { ...p, tags: ['x'], idea: { ...p.idea, limitations: 'gap' }, notesBody: 'new body' }, p.rev)
    expect(res.ok).toBe(true)
    const text = readFileSync(f, 'utf-8')
    expect(text).toMatch(/aliases:\n {2}- pone/)
    expect(text).toContain('limitations: gap')
    // someone edits the file, then a stale save is attempted
    writeFileSync(f, `${text}\nexternal\n`)
    const stale = await savePaper(ctx, { ...p, tags: [], idea: p.idea, notesBody: 'stale' }, p.rev)
    expect(stale.ok).toBe(false)
    expect(readFileSync(f, 'utf-8')).toContain('external')
  })

  it('a duplicated note file gets its own id — saving it never writes into the original', async () => {
    writeFileSync(join(vault, 'papers', 'p1.md'), '---\nid: p1\ntitle: Original\n---\norig\n')
    writeFileSync(join(vault, 'papers', 'p1 copy.md'), '---\nid: p1\ntitle: Copy\n---\ncopy\n')
    const papers = await listPapers(ctx)
    expect(papers.map((p) => p.id).sort()).toEqual(['p1', 'p1 copy'])
    await patchPaper(ctx, 'p1 copy', { notesBody: 'edited copy' })
    expect(readFileSync(join(vault, 'papers', 'p1.md'), 'utf-8')).toContain('orig')
    expect(readFileSync(join(vault, 'papers', 'p1 copy.md'), 'utf-8')).toContain('edited copy')
  })

  it('edits a Shiori paper through its existing arXiv-keyed note', async () => {
    const dir = join(shiori, 'papers', 'mistral')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id: 'mistral', title: 'Mistral', arxiv: '2310.06825' }))
    writeFileSync(join(dir, 'summary.md'), '# guide')
    writeFileSync(join(vault, 'papers', '2310.06825.md'), '---\nid: 2310.06825\ntitle: Mistral\n---\nmy old notes\n')
    const [p] = await listPapers(ctx)
    expect(p.id).toBe('mistral')
    expect(p.notesBody.trim()).toBe('my old notes')
    expect(p.hasShioriSummary).toBe(true)
    await patchPaper(ctx, 'mistral', { idea: { limitations: 'long context' } })
    const text = readFileSync(join(vault, 'papers', '2310.06825.md'), 'utf-8')
    expect(text).toContain('limitations: long context')
    expect(text).toMatch(/^id: ['"]?2310\.06825['"]?$/m)
  })
})
