import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { timeIn, moved } from '../server/move.mjs'
import { start, step, card } from '../app/src/core/flow.ts'

// Track 04: "Reply to an email, add a task or move a meeting by voice".

test('move: the time is read from the words; the date, zone and length are the event\'s own', () => {
  assert.deepEqual(timeIn('move it to 4pm'), { h: 16, min: 0 })
  assert.deepEqual(timeIn('Move it to 4:30 pm'), { h: 16, min: 30 })
  assert.deepEqual(timeIn('push to 16:00'), { h: 16, min: 0 })
  assert.deepEqual(timeIn('make it 10am'), { h: 10, min: 0 })
  assert.deepEqual(timeIn('move to 3'), { h: 15, min: 0 })   // no am or pm: 1 to 7 is the afternoon
  assert.equal(timeIn('see you at 4pm'), null)               // no move word: not a move
  assert.equal(timeIn('move it'), null)                      // no time
  assert.deepEqual(moved('move it to 4pm', '2026-11-29T10:39:00+01:00', '2026-11-29T11:09:00+01:00'), { start: '2026-11-29T16:00:00+01:00', end: '2026-11-29T16:30:00+01:00', label: '16:00' })
  assert.deepEqual(moved('move to 11pm', '2026-11-29T10:00:00-05:00', '2026-11-29T11:30:00-05:00').end, '2026-11-30T00:30:00-05:00')
})

async function boot(calendar) {
  const { createApp } = await import('../server/app.mjs')
  const app = createApp({ connectors: [], ai: { ready: () => false, draft: async () => ({ text: 'x', by: 'default' }), translate: async () => undefined }, stt: { ready: async () => false }, dataDir: mkdtempSync(join(tmpdir(), 'gloz-')), calendar })
  await new Promise(r => app.server.listen(0, r))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const post = async (p, b, token) => { const r = await fetch(base + p, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(b) }); return { status: r.status, json: await r.json() } }
  const { json: { token } } = await post('/pair', { code: app.pairCode() })
  return { app, post, token }
}

test('move: the server moves the Calendar event by voice; a read-only sign-in is told so and nothing changes', async () => {
  const patched = []
  const ev = { id: 'e9', start: { dateTime: '2026-11-29T10:39:00+01:00' }, end: { dateTime: '2026-11-29T11:09:00+01:00' } }
  const calendar = async (url, init) => { if (init?.method === 'PATCH') { patched.push({ url, body: JSON.parse(init.body) }); return {} } return ev }
  const { app, post, token } = await boot(calendar)
  const r = await post('/move', { id: 'meet:e9', words: 'move it to 4pm' }, token)
  assert.deepEqual(r.json, { ok: true, time: '16:00' })
  assert.match(patched[0].url, /\/calendars\/primary\/events\/e9$/)
  assert.deepEqual(patched[0].body, { start: { dateTime: '2026-11-29T16:00:00+01:00' }, end: { dateTime: '2026-11-29T16:30:00+01:00' } })
  assert.equal((await post('/move', { id: 'meet:e9', words: 'move it' }, token)).status, 400)
  app.server.close()
  const ro = await boot(async (url, init) => { if (init?.method === 'PATCH') throw new Error('calendar 403'); return ev })
  const x = await ro.post('/move', { id: 'meet:e9', words: 'move it to 4pm' }, ro.token)
  assert.equal(x.status, 403)
  assert.equal(x.json.error, 'calendar is read-only')
  ro.app.server.close()
})

test('move: on the glasses, "move it to 4pm" said on the meeting card asks the server, then says what happened', () => {
  const meet = { id: 'meet:e9', source: 'discord', chat: 'c', from: 'Sam · Discord', text: '10:39 · Pricing deck', at: 1, meeting: true, draft: undefined }
  let r = step(start(true), { t: 'inbox', msgs: [meet] })
  r = step(r.s, { t: 'draft', id: 'meet:e9', draft: { text: 'On my way.', by: 'default' } })
  r = step(r.s, { t: 'hold' }); r = step(r.s, { t: 'release' }); r = step(r.s, { t: 'heard', text: 'Move it to 4pm.' })
  assert.deepEqual(r.fx.filter(f => f.e === 'move').map(f => f.words), ['Move it to 4pm.'])
  assert.ok(!r.fx.some(f => f.e === 'send'))
  r = step(r.s, { t: 'moved', text: 'Moved to 16:00 ✓' })
  assert.equal(r.s.view, 'draft')
  assert.match(card(r.s).hint, /Moved to 16:00 ✓/)
  // On any other message, the same words are a reply to write, not a move.
  const other = { ...meet, id: 'm2', meeting: undefined }
  let o = step(start(true), { t: 'inbox', msgs: [other] })
  o = step(o.s, { t: 'draft', id: 'm2', draft: { text: 'Ok.', by: 'ai' } })
  o = step(o.s, { t: 'hold' }); o = step(o.s, { t: 'release' }); o = step(o.s, { t: 'heard', text: 'Move it to 4pm.' })
  assert.ok(!o.fx.some(f => f.e === 'move'))
})
