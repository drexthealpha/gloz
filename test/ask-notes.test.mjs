import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handle } from '../server/modes/ask.mjs'

// Track 04: "Clear your inbox in 30 seconds or get an answer from your own notes".
test('ask: a question about the wearer\'s notes is answered from those notes, read only when asked', async () => {
  const sent = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: 'Send the deck to Sam on Friday.' } }] }), { status: 200 }) }
  let read = 0
  const notes = async () => { read++; return [{ title: 'Plan', text: 'Friday: send the deck to Sam.' }] }
  try {
    const env = { GLOZ_OPENROUTER_KEY: 'test-only' }
    const r = await handle({ q: 'What do my notes say about Friday?' }, { env, look: async () => null, notes })
    assert.equal(r.a, 'Send the deck to Sam on Friday.')
    const body = sent.at(-1)
    assert.match(body.messages.at(-1).content, /The wearer's notes, newest first:\n\[Plan\] Friday: send the deck to Sam\./)
    assert.match(body.messages[0].content, /Answer only from the notes given/)
    // A question that is not about notes never reads them.
    await handle({ q: 'How tall is Mount Everest?' }, { env, look: async () => null, notes })
    assert.equal(read, 1)
  } finally { globalThis.fetch = realFetch }
})
