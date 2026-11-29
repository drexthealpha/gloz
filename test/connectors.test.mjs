// Connector tests with no keys: fetch is replaced by replies shaped like each
// service's documented API, and the requests Gloz makes are checked.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const calls = []
let replies = []
beforeEach(() => {
  calls.length = 0
  for (const k of Object.keys(process.env)) if (k.startsWith('GLOZ_')) delete process.env[k]
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts })
    const r = replies.find(x => String(url).includes(x.match))
    return { ok: true, status: 200, json: async () => (typeof r?.body === 'function' ? r.body(url, opts) : r?.body ?? {}) }
  }
})
const load = async () => import(`../server/connectors.mjs?${Math.random()}`)

test('Telegram: reads only picked chats, replies in the thread of the message', async () => {
  process.env.GLOZ_TELEGRAM_BOT_TOKEN = 't'
  process.env.GLOZ_TELEGRAM_CHATS = '-100'
  replies = [{ match: 'getUpdates', body: { ok: true, result: [
    { update_id: 5, message: { message_id: 9, date: 1700000000, chat: { id: -100, title: 'Board' }, from: { first_name: 'Layla' }, text: 'هل يمكننا؟' } },
    { update_id: 6, message: { message_id: 3, date: 1700000001, chat: { id: 77 }, from: { first_name: 'Other' }, text: 'not picked' } },
  ] } }]
  const { telegram } = await load()
  const c = telegram()
  const msgs = await c.poll()
  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].from, 'Layla')
  assert.equal(msgs[0].chat, 'Board')
  await c.poll()
  assert.match(calls.at(-1).url, /offset=7/)
  await c.send(msgs[0], 'نعم')
  const body = JSON.parse(calls.at(-1).opts.body)
  assert.deepEqual(body, { chat_id: -100, text: 'نعم', reply_parameters: { message_id: 9 } })
})

test('Slack: the first read sets the starting point, then new messages come with names; replies go in the thread', async () => {
  process.env.GLOZ_SLACK_TOKEN = 'x'
  process.env.GLOZ_SLACK_CHANNELS = 'C1'
  let round = 0
  replies = [
    { match: 'conversations.history', body: () => (round++ === 0 ? { ok: true, messages: [{ ts: '100.1', text: 'old', user: 'U1' }] } : { ok: true, messages: [{ ts: '101.1', text: 'new one', user: 'U1' }] }) },
    { match: 'users.info', body: { ok: true, user: { real_name: 'Sam Lee' } } },
    { match: 'chat.postMessage', body: { ok: true } },
  ]
  const { slack } = await load()
  const c = slack()
  assert.equal((await c.poll()).length, 0)
  const msgs = await c.poll()
  assert.match(calls.find(x => x.url.includes('history') && x.url.includes('oldest')).url, /oldest=100\.1/)
  assert.equal(msgs[0].from, 'Sam Lee')
  await c.send(msgs[0], 'On it.')
  const body = JSON.parse(calls.at(-1).opts.body)
  assert.equal(body.thread_ts, '101.1')
  assert.equal(body.channel, 'C1')
  // Who wrote the reply goes in Slack's own message metadata, readable by other apps.
  await c.send(msgs[0], 'On it.', { by: 'ai' })
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body).metadata, { event_type: 'gloz_reply', event_payload: { written_by: 'ai' } })
})

test('Slack: the wearer\'s own messages, and the replies Gloz sends with their token, never come back as new ones', async () => {
  process.env.GLOZ_SLACK_TOKEN = 'x'
  process.env.GLOZ_SLACK_CHANNELS = 'C1'
  let round = 0
  replies = [
    { match: 'auth.test', body: { ok: true, user_id: 'UME' } },
    { match: 'conversations.history', body: () => (round++ === 0 ? { ok: true, messages: [{ ts: '100.1', text: 'old', user: 'U1' }] } : { ok: true, messages: [{ ts: '102.1', text: 'On it.', user: 'UME' }, { ts: '101.1', text: 'new one', user: 'U1' }] }) },
    { match: 'users.info', body: { ok: true, user: { real_name: 'Sam Lee' } } },
  ]
  const { slack } = await load()
  const c = slack()
  await c.poll()
  const msgs = await c.poll()
  assert.deepEqual(msgs.map(m => m.text), ['new one'])
})

test('Discord: skips bots, replies with a reference to the message', async () => {
  process.env.GLOZ_DISCORD_BOT_TOKEN = 'x'
  process.env.GLOZ_DISCORD_CHANNELS = '42'
  let round = 0
  replies = [{ match: '/channels/42/messages', body: (url, opts) => opts.method === 'POST' ? {} : round++ === 0 ? [{ id: '1', content: 'old', author: {}, timestamp: '2026-11-23T10:00:00Z' }] : [{ id: '3', content: 'bot', author: { bot: true }, timestamp: '2026-11-23T10:02:00Z' }, { id: '2', content: 'Ship it today?', author: { global_name: 'Noa' }, timestamp: '2026-11-23T10:01:00Z' }] }]
  const { discord } = await load()
  const c = discord()
  assert.equal((await c.poll()).length, 0)
  const msgs = await c.poll()
  assert.deepEqual(msgs.map(m => m.text), ['Ship it today?'])
  await c.send(msgs[0], 'Yes.')
  // The bot posts under its own name, so the reply says whose it is.
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { content: 'Yes.\n(from the wearer via G2)', message_reference: { message_id: '2' } })
  process.env.GLOZ_OWNER_NAME = 'Sam'
  await c.send(msgs[0], 'On my way.')
  assert.equal(JSON.parse(calls.at(-1).opts.body).content, 'On my way.\n(from Sam via G2)')
})

test('Gmail: reads the new part of an unread mail, replies in the same thread, marks it read', async () => {
  process.env.GLOZ_GOOGLE_CLIENT_ID = 'a'
  process.env.GLOZ_GOOGLE_CLIENT_SECRET = 'b'
  process.env.GLOZ_GOOGLE_REFRESH_TOKEN = 'c'
  process.env.GLOZ_GMAIL = '1'
  const body = Buffer.from('Can we sign Friday?\r\n\r\nOn Mon, Ana wrote:\r\n> earlier text').toString('base64url')
  replies = [
    { match: 'oauth2.googleapis.com/token', body: { access_token: 'tok', expires_in: 3600 } },
    { match: '/messages?q=', body: { messages: [{ id: 'm1' }] } },
    { match: '/messages/m1?format=full', body: { threadId: 'th1', internalDate: '1700000000000', snippet: 's', payload: { mimeType: 'multipart/alternative', headers: [{ name: 'Subject', value: 'Contract' }, { name: 'From', value: '"Priya N" <p@example.com>' }, { name: 'Message-ID', value: '<id1@x>' }], parts: [{ mimeType: 'text/plain', body: { data: body } }] } } },
    { match: '/messages/send', body: {} },
    { match: '/modify', body: {} },
  ]
  const { gmail } = await load()
  const c = gmail()
  const msgs = await c.poll()
  assert.equal(msgs[0].text, 'Can we sign Friday?')
  assert.equal(msgs[0].from, 'Priya N')
  await c.send(msgs[0], 'Yes, Friday.')
  const sent = JSON.parse(calls.find(x => x.url.endsWith('/messages/send')).opts.body)
  assert.equal(sent.threadId, 'th1')
  const raw = Buffer.from(sent.raw, 'base64url').toString('utf8')
  assert.match(raw, /In-Reply-To: <id1@x>/)
  assert.match(raw, /\r\n\r\nYes, Friday\.$/)
  assert.doesNotMatch(raw, /X-Gloz/)
  // With who wrote it: a mail header, so the other side's mail filters can see an AI draft.
  calls.length = 0
  await c.send(msgs[0], 'Yes, Friday.', { by: 'ai' })
  const raw2 = Buffer.from(JSON.parse(calls.find(x => x.url.endsWith('/messages/send')).opts.body).raw, 'base64url').toString('utf8')
  assert.match(raw2, /\r\nX-Gloz-Written-By: ai\r\n\r\nYes, Friday\.$/)
  await c.read(msgs[0])
  assert.ok(calls.some(x => x.url.includes('/m1/modify')))
})

test('no keys, no connectors', async () => {
  const { connectors } = await load()
  assert.equal(connectors().length, 0)
})

test('AI drafts: when the first provider fails, the next one writes the draft', async () => {
  process.env.GLOZ_OPENROUTER_KEY = 'a'
  process.env.GLOZ_ANTHROPIC_KEY = 'b'
  globalThis.fetch = async (url) => {
    calls.push({ url: String(url) })
    if (String(url).includes('openrouter')) return { ok: false, status: 500, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ content: [{ text: '{"reply":"نعم، الثالثة مناسبة.","gloss":"Yes, three works."}' }] }) }
  }
  const ai = await import(`../server/ai.mjs?${Math.random()}`)
  const d = await ai.draft({ chat: 'Board', from: 'Layla', text: 'هل يمكننا نقل الاجتماع إلى الثالثة؟' }, [], '', 'en')
  assert.deepEqual(calls.map(c => new URL(c.url).host), ['openrouter.ai', 'api.anthropic.com'])
  assert.equal(d.by, 'ai')
  assert.equal(d.lang, 'ar')
  assert.equal(d.gloss, 'Yes, three works.')
})

test('AI drafts: up to three replies to pick from; none when the wearer gave an instruction', async () => {
  process.env.GLOZ_OPENROUTER_KEY = 'a'
  delete process.env.GLOZ_ANTHROPIC_KEY
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"reply":"I will confirm shortly.","gloss":"","alts":[{"reply":"Yes, 3 works.","gloss":""},{"reply":"Can we do 4?","gloss":""},{"reply":"A fourth"}]}' } }] }) })
  const ai = await import(`../server/ai.mjs?${Math.random()}`)
  const d = await ai.draft({ chat: 'Board', from: 'Sam', text: 'Can we move the call to 3?' }, [], '', 'en')
  assert.deepEqual(d.alts.map(a => a.text), ['I will confirm shortly.', 'Yes, 3 works.', 'Can we do 4?'])
  const told = await ai.draft({ chat: 'Board', from: 'Sam', text: 'Can we move the call to 3?' }, [], 'say yes', 'en')
  assert.equal(told.alts, undefined)
})

test('Telegram: the listener asks Telegram to hold the request open and pushes each message as it comes', async () => {
  process.env.GLOZ_TELEGRAM_BOT_TOKEN = 't'
  let n = 0
  replies = [{ match: 'getUpdates', body: () => (++n === 1 ? { ok: true, result: [{ update_id: 1, message: { message_id: 2, date: 1700000000, chat: { id: 5 }, from: { first_name: 'Ana' }, text: 'now?' } }] } : { ok: true, result: [] }) }]
  const { telegram } = await load()
  const pushed = []
  await telegram().listen(ms => pushed.push(...ms), () => n >= 2)
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].text, 'now?')
  assert.match(calls[0].url, /timeout=25/)
})

test('Claude: one small model, thinking off, 400 tokens at most, the same question never paid twice, and every call stops at the spend limit', async () => {
  const saved = { ...process.env }
  for (const k of ['GLOZ_NEARAI_KEY', 'GLOZ_OPENROUTER_KEY', 'GLOZ_OPENAI_KEY']) delete process.env[k]
  process.env.GLOZ_ANTHROPIC_KEY = 'k'
  // The real limit is USD 150; a tiny one here so two answers reach it.
  process.env.GLOZ_ANTHROPIC_BUDGET_USD = '0.0004'
  const sent = []
  globalThis.fetch = async (url, opts) => {
    sent.push({ url: String(url), body: JSON.parse(opts.body) })
    // 1,000 tokens in and 300 out: USD 0.00025 at 0.10 and 0.50 a million.
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"reply":"Yes.","importance":4,"line":"lunch"}' }], usage: { input_tokens: 1000, output_tokens: 300 } }) }
  }
  const ai = await import(`../server/ai.mjs?${Math.random()}`)
  assert.equal(ai.aiProvider().name, 'Claude (Anthropic)')
  assert.equal(ai.aiProvider().policy, 'https://www.anthropic.com/legal/privacy')
  const m = { chat: 'Board', from: 'Sam', text: 'Lunch friday?' }
  const a = await ai.draft(m, [], '', 'en')
  assert.equal(a.text, 'Yes.')
  assert.equal(sent[0].url, 'https://api.anthropic.com/v1/messages')
  assert.equal(sent[0].body.model, 'claude-haiku-5-5')
  assert.equal(sent[0].body.max_tokens, 400)
  assert.deepEqual(sent[0].body.thinking, { type: 'disabled' })
  assert.ok(Math.abs(ai.claude.spent - 0.00025) < 1e-12)
  await ai.draft(m, [], '', 'en')
  assert.equal(sent.length, 1)
  await ai.draft({ ...m, text: 'Dinner then?' }, [], '', 'en')
  assert.equal(sent.length, 2)
  assert.equal(ai.claude.out, true)
  const after = await ai.draft({ ...m, text: 'Breakfast?' }, [], '', 'en')
  assert.equal(sent.length, 2)
  assert.equal(after.by, 'default')
  process.env = saved
})

test('NEAR AI demo credit: one small model, 400 tokens at most, the same question never paid twice, and a hard stop at the budget', async () => {
  process.env.GLOZ_NEARAI_KEY = 'k'
  process.env.GLOZ_NEARAI_BUDGET_USD = '0.001'
  const sent = []
  globalThis.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body))
    // 1,000 tokens in and 500 out: $0.00072 at $0.17 and $1.10 a million; a thinking block before the answer is skipped.
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '<think>{maybe}</think>{"reply":"Yes.","importance":4,"line":"lunch"}' } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }) }
  }
  const ai = await import(`../server/ai.mjs?${Math.random()}`)
  const m = { chat: 'Board', from: 'Sam', text: 'Lunch friday?' }
  const a = await ai.draft(m, [], '', 'en')
  assert.equal(a.text, 'Yes.')
  assert.equal(a.score, 4)
  assert.equal(sent[0].model, 'Qwen/Qwen3.6-35B-A3B-FP8')
  assert.equal(sent[0].max_tokens, 400)
  // The same question: answered from the cache, no second call.
  await ai.draft(m, [], '', 'en')
  assert.equal(sent.length, 1)
  // A second paid call goes over the budget: after it, NEAR is never called again; drafts are the holding reply.
  await ai.draft({ ...m, text: 'Dinner then?' }, [], '', 'en')
  assert.equal(sent.length, 2)
  assert.equal(ai.near.out, true)
  const after = await ai.draft({ ...m, text: 'Breakfast?' }, [], '', 'en')
  assert.equal(sent.length, 2)
  assert.equal(after.by, 'default')
})

test('NEAR AI says the credit is gone (402): no more calls', async () => {
  process.env.GLOZ_NEARAI_KEY = 'k'
  let n = 0
  globalThis.fetch = async () => { n++; return { ok: false, status: 402, json: async () => ({}) } }
  const ai = await import(`../server/ai.mjs?${Math.random()}`)
  assert.equal((await ai.draft({ chat: 'c', from: 'a', text: 'hi' }, [], '', 'en')).by, 'default')
  assert.equal(ai.near.out, true)
  await ai.draft({ chat: 'c', from: 'a', text: 'again' }, [], '', 'en')
  assert.equal(n, 1)
})

test('speech on a 512 MB host: no local model, Whisper at NEAR AI on the demo credit, counted and stopped like the drafts', async () => {
  process.env.GLOZ_STT_LOCAL = '0'
  process.env.GLOZ_NEARAI_KEY = 'k'
  const sent = []
  globalThis.fetch = async (url, opts) => { sent.push({ url: String(url), model: opts.body.get('model') }); return { ok: true, status: 200, json: async () => ({ text: ' send it ' }) } }
  const q = Math.random()
  const stt = await import(`../server/stt.mjs?${q}`)
  const { near } = await import('../server/ai.mjs')
  const before = near.spent
  const r = await stt.transcribe(Buffer.alloc(32000 * 10), 'en')
  assert.equal(r.text, 'send it')
  assert.equal(r.engine, 'nearai')
  assert.equal(sent[0].url, 'https://cloud-api.near.ai/v1/audio/transcriptions')
  assert.equal(sent[0].model, 'openai/whisper-large-v3')
  assert.ok(Math.abs(near.spent - before - 0.001) < 1e-9)
  globalThis.fetch = async () => ({ ok: false, status: 402, json: async () => ({}) })
  await assert.rejects(stt.transcribe(Buffer.alloc(32000), 'en'))
  assert.equal(near.out, true)
  near.out = false; near.spent = 0
})

test('a Google sign-in for the calendar alone does not start the Gmail reader; GLOZ_GMAIL=1 asks for it', async () => {
  Object.assign(process.env, { GLOZ_GOOGLE_CLIENT_ID: 'a', GLOZ_GOOGLE_CLIENT_SECRET: 'b', GLOZ_GOOGLE_REFRESH_TOKEN: 'c' })
  delete process.env.GLOZ_GMAIL
  const { gmail } = await load()
  assert.equal(gmail(), null)
  process.env.GLOZ_GMAIL = '1'
  assert.equal((await load()).gmail().name, 'gmail')
  delete process.env.GLOZ_GMAIL
})

test('quiet speech is raised before it goes to the speech engine; loud speech is left as it is', async () => {
  const { level } = await import('../server/stt.mjs')
  const quiet = Buffer.alloc(8); [100, -200, 50, 0].forEach((x, i) => quiet.writeInt16LE(x, i * 2))
  const up = level(quiet)
  assert.deepEqual([0, 1, 2, 3].map(i => up.readInt16LE(i * 2)), [1600, -3200, 800, 0])   // at most 16 times
  const loudPcm = Buffer.alloc(4); loudPcm.writeInt16LE(30000, 0); loudPcm.writeInt16LE(-5, 2)
  assert.equal(level(loudPcm), loudPcm)
  assert.equal(level(Buffer.alloc(6)).length, 6)   // silence: nothing to raise
})
