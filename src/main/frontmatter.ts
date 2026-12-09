import matter from 'gray-matter'

export interface ParsedDoc {
  data: Record<string, unknown>
  body: string
}

/**
 * Parse a Markdown file with YAML frontmatter.
 * Passing an options object keeps gray-matter from caching every file content it ever saw.
 */
export function parseDoc(raw: string): ParsedDoc {
  const parsed = matter(raw, { excerpt: false })
  return { data: { ...(parsed.data as Record<string, unknown>) }, body: parsed.content.trim() }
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
  const text = body.trim()
  // lineWidth -1: long values (failure reasons, paths) stay on one line instead of being folded
  return matter.stringify(text ? `${text}\n` : '', stripUndefined(data) as Record<string, unknown>, { lineWidth: -1 } as never)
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
