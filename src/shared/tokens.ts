const CJK = /[぀-ヿ㐀-鿿豈-﫿가-힯＀-￯]/g

/**
 * Rough token estimate for pasting into an LLM.
 * CJK characters cost roughly one token each; other text ~3.6 characters per token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = text.match(CJK)?.length ?? 0
  const rest = text.length - cjk
  return Math.round(cjk * 0.9 + rest / 3.6)
}

export function formatTokens(n: number): string {
  if (n < 1000) return `${n}`
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`
}
