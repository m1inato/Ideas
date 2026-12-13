import { parseDocument, stringify, isMap } from 'yaml'
import { isDeepStrictEqual } from 'node:util'

export interface ParsedDoc {
  data: Record<string, unknown>
  body: string
}

// Only a delimited YAML mapping is metadata. A Markdown rule or an embedded
// language directive must never cause arbitrary evaluation or eat prose.
const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m
function split(raw: string) {
  const m = header.exec(raw)
  if (!m || m.index !== 0) return null
  const doc = parseDocument(m[1], { merge: true })
  if (doc.errors.length) throw doc.errors[0]
  if (doc.contents && !isMap(doc.contents)) return null
  return { doc, prefix: m[0], body: raw.slice(m[0].length) }
}

export function parseDoc(raw: string): ParsedDoc {
  const parsed = split(raw)
  return parsed ? { data: parsed.doc.toJS() ?? {}, body: parsed.body } : { data: {}, body: raw }
}

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((v) => v !== undefined).map(stripUndefined)
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v)
    }
    return out
  }
  return value
}

export function stringifyDoc(data: Record<string, unknown>, body: string): string {
  return '---\n' + stringify(stripUndefined(data), { lineWidth: 0 }) + '---\n' + body
}

// Preserve the original bytes for body edits, including plain Markdown. When
// fields change, edit only those keys in the YAML tree, retaining comments.
export function editDoc(raw: string, fields: Record<string, unknown>, body: string): string {
  const old = split(raw)
  if (!old) return Object.keys(fields).length || split(body) ? stringifyDoc(fields, body) : body
  const { doc, prefix } = old
  let changed = false
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) changed = doc.delete(k) || changed
    else if (!isDeepStrictEqual(doc.toJS()?.[k], v)) {
      doc.set(k, stripUndefined(v))
      changed = true
    }
  }
  const eol = prefix.includes('\r\n') ? '\r\n' : '\n'
  const head = changed ? (prefix.startsWith('\uFEFF') ? '\uFEFF' : '') +
    '---' + eol + doc.toString({ lineWidth: 0 }).replace(/\n/g, eol) + '---' + eol : prefix
  return head + (body && !head.endsWith('\n') ? eol : '') + body
}

/**
 * Frontmatter to write: unknown keys (Obsidian aliases, hand-written fields…) are kept with their
 * original order; known keys are replaced (or removed when the new value is undefined).
 */
export function mergeFrontmatter(
  original: Record<string, unknown>,
  known: Record<string, unknown>,
  order: readonly string[]
): Record<string, unknown> {
  const knownKeys = new Set(order)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(original)) {
    if (knownKeys.has(k)) {
      if (known[k] !== undefined) out[k] = known[k]
    } else if (v !== undefined) {
      out[k] = v
    }
  }
  for (const k of order) {
    if (!(k in out) && known[k] !== undefined) out[k] = known[k]
  }
  return out
}

export function pickUnknown(
  data: Record<string, unknown>,
  order: readonly string[]
): Record<string, unknown> | undefined {
  const knownKeys = new Set(order)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(data)) if (!knownKeys.has(k)) out[k] = v
  return Object.keys(out).length > 0 ? out : undefined
}

/** YAML timestamps come back as Date objects — keep them as ISO strings. */
export function asString(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString()
  return String(v)
}

export function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => asString(x)).filter((x): x is string => Boolean(x))
}
