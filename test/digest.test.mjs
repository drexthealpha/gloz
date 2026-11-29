import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digestLines, digestMsgs, digestDue } from '../server/digest.mjs'
import { countWords } from '../app/src/core/fit.ts'
import { start, step, card } from '../app/src/core/flow.ts'

// Track 01: "Get a short digest of the Telegram channels and crypto communities you follow".
const groups = [
  { name: 'Crypto Desk', posts: ['Bitcoin ETF inflows hit a record as funds add exposure before the Fed meeting next week', 'older'] },
  { name: 'Builders DAO', posts: ['Grant round two opens Monday'] },
  { name: 'Quiet', posts: [] },
]

test('digest: one line per followed channel or community with new posts, each at most 12 words, no AI', () => {
  const lines = digestLines(groups)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^Crypto Desk: 2 new · Bitcoin ETF inflows/)
  assert.equal(lines[1], 'Builders DAO: 1 new · Grant round two opens Monday')
  for (const l of lines) assert.ok(countWords(l) <= 12, l)
  // One card per channel: one thing on the lens at a time.
  const ms = digestMsgs(groups, '2026-11-29', 5)
  assert.deepEqual(ms.map(m => [m.id, m.from, m.noReply]), [['digest:2026-11-29:0', 'Telegram digest 1/2', true], ['digest:2026-11-29:1', 'Telegram digest 2/2', true]])
  assert.deepEqual(digestMsgs([{ name: 'Quiet', posts: [] }], 'd'), [])
})

test('digest: due once a day from the digest hour', () => {
  const nine = new Date(2026, 10, 29, 9, 0).getTime(), seven = new Date(2026, 10, 29, 7, 0).getTime()
  assert.equal(digestDue(nine, undefined), '2026-11-29')
  assert.equal(digestDue(nine, '2026-11-29'), null)
  assert.equal(digestDue(seven, undefined), null)
})

test('digest: the server puts the card in the inbox once a day, with no reply drafted', async () => {
  const { createApp } = await import('../server/app.mjs')
  let asked = 0
  const tg = { name: 'telegram-account', async poll() { return [] }, async send() {}, async read() {}, async digest() { asked++; return groups } }
  let drafts = 0
  const t = new Date(2026, 10, 29, 9, 0).getTime()
  const app = createApp({ connectors: [tg], ai: { ready: () => true, draft: async () => { drafts++; return { text: 'x', by: 'ai' } }, translate: async () => undefined }, stt: { ready: async () => false }, dataDir: mkdtempSync(join(tmpdir(), 'gloz-')), now: () => t })
  await new Promise(r => app.server.listen(0, r))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const call = async (p, body, token) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers: token ? { authorization: `Bearer ${token}` } : {}, body: body ? JSON.stringify(body) : undefined })).json()
  const { token } = await call('/pair', { code: app.pairCode() })
  await app.pollOnce(); await app.pollOnce()
  const r = await call('/inbox?after=0&lang=en', null, token)
  app.server.close()
  const d = r.msgs.filter(m => m.id.startsWith('digest:2026-11-29'))
  assert.equal(d.length, 2)
  assert.equal(d[0].noReply, true)
  assert.equal(asked, 1)
  assert.equal(drafts, 0)
})

test('digest: on the glasses it is read, not answered; a tap moves on, and no draft is asked for', () => {
  const m = { ...digestMsgs(groups, 'd', 1)[0], source: 'telegram' }
  let r = step(start(true), { t: 'inbox', msgs: [m, { id: 'b', source: 'telegram', chat: 'c', from: 'Sam', text: 'hi', at: 0 }] })
  assert.ok(!r.fx.some(f => f.e === 'draft'))
  assert.match(card(r.s).hint, /^Telegram digest 1\/2 · tap: done/)
  r = step(r.s, { t: 'tap' })
  assert.equal(r.s.queue[r.s.at].id, 'b')
  assert.ok(!r.fx.some(f => f.e === 'send'))
})

test('digest: holding on a card meant to be read does not start a reply', () => {
  const m = { ...digestMsgs(groups, 'd', 1)[0], source: 'telegram' }
  const r0 = step(start(true), { t: 'inbox', msgs: [m] })
  const r = step(r0.s, { t: 'hold' })
  assert.ok(!r.fx.some(f => f.e === 'mic' || f.e === 'draft'))
  assert.equal(r.s.view, 'message')
})
