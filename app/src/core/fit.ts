// A few words on the lens: every line Gloz writes, and every draft, is at most 12 words. Words are counted by spaces;
// the "·" and "↩" marks between parts are not words.
export const MAX_WORDS = 12
export const countWords = (s: string) => String(s ?? '').split(/\s+/).filter(w => w && w !== '·' && w !== '↩').length

// Longer text keeps its first sentence when that fits; otherwise its first 12 words, ending in "…".
export function fit(s: string, n = MAX_WORDS): string {
  const t = String(s ?? '').trim()
  if (countWords(t) <= n) return t
  const first = t.match(/^.*?[.!?。！？](?=\s|$)/)?.[0]
  if (first && countWords(first) <= n) return first
  const kept: string[] = []
  let seen = 0
  for (const w of t.split(/\s+/)) { kept.push(w); if (w !== '·' && w !== '↩' && ++seen === n) break }
  return kept.join(' ').replace(/[,;:]$/, '') + '…'
}
