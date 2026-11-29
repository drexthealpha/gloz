import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { start, step, type State } from '../app/src/core/flow.ts'

// The recorded-audio run (eval/voice.mjs) sent each file in eval/voice to a Gloz server's POST /stt. Here the words that
// server heard go through today's flow again, so a change that breaks a voice command fails in CI, with no key.
const res = JSON.parse(readFileSync(new URL('../eval/results/voice.json', import.meta.url), 'utf8'))
const msg = { id: 'a', source: 'telegram', chat: 'Board', from: 'Ana', text: 'Can we move the call to 3?', at: 1 }
const alts = [{ text: 'Yes, 3 works.' }, { text: 'Not today, tomorrow?' }, { text: 'Which 3, am or pm?' }]
function act(words: string, overSent: boolean) {
  let s: State = start(true), fx: any[] = []
  const go = (ev: any) => { const r = step(s, ev); s = r.s; fx.push(...r.fx) }
  go({ t: 'inbox', msgs: [msg, { ...msg, id: 'b' }] }); go({ t: 'draft', id: 'a', draft: { text: alts[0].text, by: 'ai', alts } })
  if (overSent) go({ t: 'tap' })
  fx = []
  go({ t: 'hold' }); go({ t: 'release' }); go({ t: 'heard', text: words })
  if (fx.some(f => f.e === 'undo')) return 'undo'
  if (fx.some(f => f.e === 'send')) return 'send'
  if (fx.some(f => f.e === 'seen')) return 'skip'
  if (s.sayAndSend) return 'say-and-send'
  if (s.view === 'draft' && (s.drafts.a as any)?.pick === 1) return 'next draft'
  return 'other'
}

test('hands-free from recorded audio: send, next draft, skip, undo and "say ..." each work from a spoken file', () => {
  assert.equal(res.of, 6)
  assert.equal(res.passed, 6)
  assert.deepEqual(res.rows.map((r: any) => r.want), ['send', 'next draft', 'skip', 'skip', 'undo', 'say-and-send'])
  for (const r of res.rows) {
    assert.ok(existsSync(new URL(`../${r.file}`, import.meta.url)), r.file)
    assert.equal(act(r.heard, r.want === 'undo'), r.want, `${r.file}: "${r.heard}"`)
  }
})
