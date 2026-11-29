import { test } from 'node:test'
import assert from 'node:assert/strict'

// What reaches the AI for one draft: by default the message being answered and nothing earlier in the chat;
// with GLOZ_CONTEXT=1, up to 8 earlier messages.
test('privacy: the AI gets only the message being answered, unless the wearer turns on earlier messages (up to 8)', async () => {
  const saved = { ...process.env }
  process.env.GLOZ_OPENROUTER_KEY = 'test-only'
  const bodies = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"On my way.","alts":[],"importance":3}' } }] }), { status: 200 }) }
  try {
    const { draft } = await import('../server/ai.mjs')
    const thread = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, from: 'Sam', text: `earlier ${i}` }))
    const msg = { id: 'm1', chat: 'Team', from: 'Sam', text: 'Are you coming at three?' }
    delete process.env.GLOZ_CONTEXT
    await draft(msg, thread, '', 'en')
    const off = bodies.at(-1).messages.at(-1).content
    assert.match(off, /Are you coming at three\?/)
    assert.doesNotMatch(off, /earlier/)
    process.env.GLOZ_CONTEXT = '1'
    await draft({ ...msg, id: 'm2', text: 'Still coming?' }, thread, '', 'en')
    const on = bodies.at(-1).messages.at(-1).content
    assert.equal((on.match(/earlier \d/g) || []).length, 8)
    assert.doesNotMatch(on, /earlier [01]\b/)
  } finally { globalThis.fetch = realFetch; for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) }
})

test('a draft the model writes too long is cut to 12 words before it reaches the lens', async () => {
  const saved = { ...process.env }
  process.env.GLOZ_OPENROUTER_KEY = 'test-only'
  const realFetch = globalThis.fetch
  const long = 'Thank you so much for letting me know, I will check my calendar and come back to you very soon today'
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: long, alts: [{ reply: long }, { reply: 'Yes.' }], importance: 3 }) } }] }), { status: 200 })
  try {
    const { draft } = await import('../server/ai.mjs')
    const d = await draft({ id: 'long1', chat: 'Team', from: 'Sam', text: 'Free at 3 for a long chat?' }, [], '', 'en')
    const n = s => s.split(/\s+/).filter(Boolean).length
    assert.ok(n(d.text) <= 12, d.text)
    for (const a of d.alts) assert.ok(n(a.text) <= 12, a.text)
  } finally { globalThis.fetch = realFetch; for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) }
})

test('a reply in a language the wearer does not read always comes with its meaning, even when the model left it out', async () => {
  const saved = { ...process.env }
  process.env.GLOZ_OPENROUTER_KEY = 'test-only'
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body); sent.push(body.messages.at(-1).content)
    const reply = /Translate/.test(body.messages[0].content) ? "I'll arrive at ten." : JSON.stringify({ reply: '我上午十点到。', alts: [], importance: 3 })
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), { status: 200 })
  }
  try {
    const { draft } = await import('../server/ai.mjs')
    const d = await draft({ id: 'zh1', chat: 'Team', from: 'Wei', text: '你几点到？' }, [], '', 'en')
    assert.equal(d.text, '我上午十点到。')
    assert.equal(d.gloss, "I'll arrive at ten.")
    // Only the reply itself was sent to be translated.
    assert.equal(sent.at(-1), '我上午十点到。')
  } finally { globalThis.fetch = realFetch; for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) }
})

test('a reply that came back in the wearer\'s language goes out in the message\'s language, with its meaning kept', async () => {
  const saved = { ...process.env }
  process.env.GLOZ_OPENROUTER_KEY = 'test-only'
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    const out = /Translate/.test(body.messages[0].content) ? 'כן, נדבר בחמש.' : JSON.stringify({ reply: "Yes, let's talk at five.", alts: [], importance: 3 })
    return new Response(JSON.stringify({ choices: [{ message: { content: out } }] }), { status: 200 })
  }
  try {
    const { draft } = await import('../server/ai.mjs')
    const d = await draft({ id: 'he1', chat: 'Team', from: 'Noa', text: 'מתי נדבר היום?' }, [], 'yes, five', 'en')
    assert.equal(d.text, 'כן, נדבר בחמש.')
    assert.equal(d.gloss, "Yes, let's talk at five.")
  } finally { globalThis.fetch = realFetch; for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) }
})
