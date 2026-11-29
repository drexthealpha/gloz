// A few words on the lens: every line Gloz writes, and every draft, is at most 12 words. Words are counted the way each
// language divides them (Intl.Segmenter), so Chinese, Japanese or Thai, written without spaces, are counted too; the
// "·" and "↩" marks between parts are not words.
export const MAX_WORDS = 12
const SEG = typeof Intl !== 'undefined' && (Intl as any).Segmenter ? new (Intl as any).Segmenter(undefined, { granularity: 'word' }) : null
const MARK = (w: string) => w === '·' || w === '↩'

// The words of a text, each with where it ends, in reading order.
function words(s: string): { w: string; end: number }[] {
  const t = String(s ?? '')
  if (SEG) return [...SEG.segment(t)].filter((x: any) => x.isWordLike && !MARK(x.segment)).map((x: any) => ({ w: x.segment, end: x.index + x.segment.length }))
  const out: { w: string; end: number }[] = []
  for (const m of t.matchAll(/\S+/g)) if (!MARK(m[0])) out.push({ w: m[0], end: (m.index ?? 0) + m[0].length })
  return out
}

export const countWords = (s: string) => words(s).length

// Longer text keeps its first sentence when that fits; otherwise its first 12 words, ending in "…".
export function fit(s: string, n = MAX_WORDS): string {
  const t = String(s ?? '').trim()
  if (countWords(t) <= n) return t
  const first = t.match(/^.*?[.!?。！？](?=\s|$)/)?.[0]
  if (first && countWords(first) <= n) return first
  const cut = words(t)[n - 1]
  return t.slice(0, cut ? cut.end : t.length).replace(/[,;:]$/, '') + '…'
}
