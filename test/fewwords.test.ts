import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fit, countWords, MAX_WORDS } from '../app/src/core/fit.ts'
import { DRAFT_SYSTEM } from '../app/src/core/prompt.ts'
import { words } from '../app/src/core/words.ts'
import { start, step, card, type State, type Event } from '../app/src/core/flow.ts'

// Design: "One item on screen and a few words". Every line Gloz writes on the lens, and every draft, is at most 12 words.
const json = (f: string) => JSON.parse(readFileSync(new URL(`../app/src/${f}`, import.meta.url), 'utf8'))

test('fit: 12 words or fewer stay as they are; longer keeps the first sentence, else the first 12 words', () => {
  assert.equal(MAX_WORDS, 12)
  assert.equal(fit('Yes, 3 works.'), 'Yes, 3 works.')
  assert.equal(fit('Thanks, I will check. Then I will tell you about Tuesday and the rest of the plan.'), 'Thanks, I will check.')
  const long = fit('one two three four five six seven eight nine ten eleven twelve thirteen fourteen')
  assert.equal(countWords(long), 12)
  assert.match(long, /…$/)
})

test('every draft the AI is asked for is at most 12 words, and the demo drafts and their meanings are too', () => {
  assert.match(DRAFT_SYSTEM, /at most 12 words/)
  const inbox = json('demo-inbox.json'), alts = json('demo-alts.json')
  for (const m of inbox) for (const s of [m.draft, m.gloss]) if (s) assert.ok(countWords(s) <= 12, `${m.id}: ${s}`)
  for (const [id, list] of Object.entries(alts) as [string, any[]][]) for (const a of list) for (const s of [a.text, a.gloss]) if (s) assert.ok(countWords(s) <= 12, `${id}: ${s}`)
})

test('every fixed line on the lens (English) is at most 12 words', () => {
  const w = words('en') as Record<string, unknown>
  for (const [k, v] of Object.entries(w)) {
    const s = typeof v === 'function' ? (v as (...a: unknown[]) => string)(3, 'Arabic') : String(v)
    assert.ok(countWords(s) <= 12, `${k}: ${s}`)
  }
})

test('every screen of a walk through the inbox shows at most 12 words a line, apart from the message itself', () => {
  const long = 'Could you please send me the full revised quarterly budget with all the regional breakdowns before our board call?'
  const msg = (id: string, text: string) => ({ id, source: 'telegram', chat: 'Board', from: 'Ana Maria', text, at: 1 })
  let s: State = start(true)
  const seen: string[] = []
  const look = () => { const c = card(s); for (const [part, line] of [['head', c.head], ['hint', c.hint], ['text', c.kind === 'message' ? '' : c.text]] as const) if (line) { seen.push(`${s.view} ${part}`); assert.ok(countWords(line) <= 12, `${s.view} ${part}: ${line}`) } }
  const evs: Event[] = [
    { t: 'inbox', msgs: [msg('a', long), msg('b', 'ok?')] },
    { t: 'draft', id: 'a', draft: { text: 'Thanks, I will send the revised budget with every regional breakdown before the board call today.', by: 'ai' } },
    { t: 'alt' }, { t: 'hold' }, { t: 'release' }, { t: 'heard', text: 'shorter please' }, { t: 'draft', id: 'a', draft: { text: 'Sending it soon.', by: 'ai' } },
    { t: 'tap' }, { t: 'sent', queued: 0 }, { t: 'done', id: 'a' }, { t: 'next' }, { t: 'done', id: 'b' },
  ]
  look()
  for (const ev of evs) { s = step(s, ev).s; look() }
  assert.ok(seen.includes('draft head') && seen.includes('draft text') && seen.includes('sent hint') && seen.includes('empty text'))
})

test('the reply is in the language of the message, even when the wearer speaks another', () => {
  assert.match(DRAFT_SYSTEM, /reply in the language of the last message, even when the wearer's instruction is in another language/)
})
