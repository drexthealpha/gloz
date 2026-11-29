import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextMeeting, lastChatOf, meetingMsg, clock, LEAD_MS } from '../server/meeting.mjs'

test('the meeting card: the next meeting within 10 minutes, who and when, and the chat where that person last wrote', async () => {
  const now = Date.parse('2026-11-28T14:50:00Z')
  let asked = ''
  const get = async url => { asked = url; return { items: [
    { id: 'all', start: { date: '2026-11-28' }, attendees: [{ displayName: 'Team' }] },
    { id: 'e1', summary: 'Pricing call', start: { dateTime: '2026-11-28T15:00:00Z' }, attendees: [{ email: 'me@x.com', self: true }, { displayName: 'Sam Lee', email: 'sam@x.com' }, { email: 'room@x.com', resource: true }] },
  ] } }
  const ev = await nextMeeting(get, now)
  assert.match(asked, /calendars\/primary\/events\?timeMin=2026-11-28T14%3A50/)
  assert.deepEqual({ id: ev.id, who: ev.who, title: ev.title }, { id: 'e1', who: 'Sam Lee', title: 'Pricing call' })
  assert.equal(LEAD_MS, 600000)
  // Sam wrote last on Slack, earlier on Telegram: the card goes to Slack.
  const seen = new Map([['Sam', { source: 'telegram', chat: 'Board', ref: { chat: 1, mid: 2 }, at: 1 }], ['Sam Lee', { source: 'slack', chat: '#deals', ref: { ch: 'C1', ts: '9.1' }, at: 5 }], ['Ana', { source: 'discord', chat: 'g', ref: {}, at: 9 }]])
  const chat = lastChatOf(ev.who, seen)
  assert.equal(chat.source, 'slack')
  const m = meetingMsg(ev, chat)
  assert.equal(m.from, 'Sam Lee · Slack')
  assert.equal(m.text, `Pricing call, ${clock(ev.at)}`)
  assert.deepEqual(m.ref, { ch: 'C1', ts: '9.1' })
  assert.equal(m.pre.text, 'On my way.')
  // Nobody to write to, or no meeting: no card.
  assert.equal(lastChatOf('Priya', seen), null)
  assert.equal(await nextMeeting(async () => ({ items: [] }), now), null)
})

test('the server puts the meeting card first, once, with "On my way." to send in the chat where that person last wrote', async () => {
  const { createApp } = await import('../server/app.mjs')
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  let t = Date.parse('2026-11-28T14:50:00Z')
  const sent = []
  let queue = [{ id: 'slack:C1:9.1', source: 'slack', chat: '#deals', from: 'Sam Lee', text: 'see you soon', at: t - 60000, ref: { ch: 'C1', ts: '9.1' } }]
  const conn = { name: 'slack', async poll() { const q = queue; queue = []; return q }, async send(m, text) { sent.push({ ref: m.ref, text }) }, async read() {} }
  const calendar = async () => ({ items: [{ id: 'e1', summary: 'Pricing call', start: { dateTime: '2026-11-28T15:00:00Z' }, attendees: [{ self: true }, { displayName: 'Sam Lee' }] }] })
  const app = createApp({ connectors: [conn], ai: { ready: () => false, draft: async () => ({ text: 'x', by: 'default' }), translate: async () => undefined }, stt: { ready: async () => false }, dataDir: mkdtempSync(join(tmpdir(), 'gloz-')), now: () => t, calendar })
  await new Promise(r => app.server.listen(0, r))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const call = async (p, body, token) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: token ? { authorization: `Bearer ${token}` } : {}, body: body ? JSON.stringify(body) : undefined }); return r.json() }
  const { token } = await call('/pair', { code: app.pairCode() })
  await app.pollOnce()
  t += 61000
  await app.pollOnce()
  const r = await call('/inbox?after=0&lang=en', null, token)
  app.server.close()
  assert.equal(r.msgs[0].id, 'meet:e1')
  assert.equal(r.msgs[0].from, 'Sam Lee · Slack')
  assert.equal(r.msgs[0].draft.text, 'On my way.')
  assert.equal(r.msgs.filter(m => m.id === 'meet:e1').length, 1)
})

test('the meeting card carries a short brief: the first line of the event description, a few words at most', async () => {
  const now = Date.parse('2026-11-28T14:50:00Z')
  const long = 'Go through the Q4 pricing deck and agree the discount for the three biggest accounts before Friday'
  const get = async () => ({ items: [{ id: 'e2', summary: 'Pricing call', description: `<b>${long}</b>\nDial-in below`, start: { dateTime: '2026-11-28T15:00:00Z' }, attendees: [{ displayName: 'Sam Lee' }] }] })
  const ev = await nextMeeting(get, now)
  assert.ok([...ev.brief].length <= 60 && ev.brief.endsWith('…') && ev.brief.startsWith('Go through the Q4 pricing deck'))
  const m = meetingMsg(ev, { source: 'slack', chat: '#deals', ref: {}, at: 1 })
  assert.equal(m.text, `Pricing call, ${clock(ev.at)} · ${ev.brief}`)
  // No description: just who and when.
  const plain = await nextMeeting(async () => ({ items: [{ id: 'e3', summary: 'Sync', start: { dateTime: '2026-11-28T15:00:00Z' }, attendees: [{ displayName: 'Ana' }] }] }), now)
  assert.equal(plain.brief, '')
})

test('an event with no guest list names its person in the title ("Call with Sam"), and that chat is read again from the service', async () => {
  const now = Date.parse('2026-11-28T14:50:00Z')
  const ev = await nextMeeting(async () => ({ items: [{ id: 'e3', summary: 'Call with Sam', start: { dateTime: '2026-11-28T15:00:00Z' } }] }), now)
  assert.equal(ev.who, 'Sam')
  assert.equal(await nextMeeting(async () => ({ items: [{ id: 'e4', summary: 'Focus time', start: { dateTime: '2026-11-28T15:00:00Z' } }] }), now), null)
  // Discord: the newest message by that person in the picked channels; bots and others are passed over.
  process.env.GLOZ_DISCORD_BOT_TOKEN = 'test-only'
  process.env.GLOZ_DISCORD_CHANNELS = 'c1'
  const realFetch = globalThis.fetch
  globalThis.fetch = async url => new Response(JSON.stringify(String(url).includes('/channels/c1/messages') ? [
    { id: 'm3', timestamp: '2026-11-28T14:40:00Z', author: { username: 'gloz', bot: true } },
    { id: 'm2', timestamp: '2026-11-28T14:30:00Z', author: { global_name: 'Sam Lee' } },
    { id: 'm1', timestamp: '2026-11-28T14:00:00Z', author: { global_name: 'Ana' } },
  ] : []), { status: 200 })
  try {
    const { discord } = await import('../server/connectors.mjs')
    const chat = await discord().lastChat('Sam')
    assert.deepEqual({ source: chat.source, ref: chat.ref }, { source: 'discord', ref: { ch: 'c1', mid: 'm2' } })
    assert.equal(await discord().lastChat('Priya'), null)
  } finally { globalThis.fetch = realFetch; delete process.env.GLOZ_DISCORD_BOT_TOKEN; delete process.env.GLOZ_DISCORD_CHANNELS }
})

test('the meeting brief has two sources, the event and what that person last wrote, within 12 words', async () => {
  const { countWords } = await import('../app/src/core/fit.ts')
  const ev = { id: 'e5', title: 'Call with Sam', at: Date.parse('2026-11-28T15:00:00Z'), who: 'Sam', brief: 'Q4 numbers' }
  const m = meetingMsg(ev, { source: 'discord', chat: 'c1', ref: { ch: 'c1', mid: 'm2' }, at: 1, last: 'Can you bring the signed pricing sheet and the draft contract for the three biggest accounts?' })
  assert.match(m.text, /^\d\d:\d\d · Q4 numbers · last: Can you/)
  assert.ok(countWords(m.text) <= 12, m.text)
  // No message to show: the card is the event alone.
  assert.equal(meetingMsg(ev, { source: 'slack', chat: 'c', ref: {}, at: 1 }).text, `${clock(ev.at)} · Q4 numbers`)
})

test('a title that only repeats the person is left out of the card line; any other title stays', () => {
  const at = Date.parse('2026-11-28T15:00:00Z')
  const chat = { source: 'discord', chat: 'c', ref: {}, at: 1, last: 'Hey' }
  assert.equal(meetingMsg({ id: 'a', title: 'Call with Drex', at, who: 'Drex', brief: 'Pricing deck' }, chat).text, `${clock(at)} · Pricing deck · last: Hey`)
  assert.equal(meetingMsg({ id: 'b', title: 'Pricing call', at, who: 'Sam Lee', brief: '' }, chat).text, `Pricing call, ${clock(at)} · last: Hey`)
})

test('the meeting brief takes a third source when Gmail is connected: the subject of their latest mail, within 12 words', async () => {
  const { countWords } = await import('../app/src/core/fit.ts')
  const at = Date.parse('2026-11-28T15:00:00Z')
  const m = meetingMsg({ id: 'm3', title: 'Call with Sam', at, who: 'Sam', brief: 'Pricing deck' }, { source: 'discord', chat: 'c', ref: {}, at: 1, last: 'Bring the signed contract please' }, { subject: 'Q4 contract draft v3 for review', at: 1 })
  assert.match(m.text, /^\d\d:\d\d · Pricing deck · mail: Q4 contract draft v3… · last: /)
  assert.ok(countWords(m.text) <= 12, m.text)
})
