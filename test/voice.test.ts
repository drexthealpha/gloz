import { test } from 'node:test'
import assert from 'node:assert/strict'
import { start, step, card, word, type State, type Event } from '../app/src/core/flow.ts'
import { Outbox } from '../app/src/core/outbox.ts'
import type { Msg } from '../app/src/core/types.ts'

// Hands-free: every action a tap does on a reply, a short phrase does too (design: "say a short phrase ... and it is sent").
const m = (id: string): Msg => ({ id, source: 'telegram', chat: 'Board', from: 'Ana', text: 'Can we move the call to 3?', at: 1 })
const alts = [{ text: 'Yes, 3 works.' }, { text: 'Not today, tomorrow?' }, { text: 'Which 3, am or pm?' }]
function run(s: State, ...evs: Event[]) {
  const all: any[] = []
  for (const ev of evs) { const r = step(s, ev); s = r.s; all.push(...r.fx) }
  return { s, fx: all }
}
const onReply = () => run(start(true), { t: 'inbox', msgs: [m('a'), m('b')] }, { t: 'draft', id: 'a', draft: { text: alts[0].text, by: 'ai', alts } }).s
const speak = (s: State, words: string) => run(s, { t: 'hold' }, { t: 'release' }, { t: 'heard', text: words })

test('the reply on the lens says it can be sent by voice: "Tap or say send"', () => {
  assert.match(card(onReply()).hint!, /^Tap or say send/)
})

test('voice: "send" sends the reply on screen, like a tap', () => {
  const r = speak(onReply(), 'Send.')
  assert.deepEqual(r.fx.filter(f => f.e === 'send').map(f => f.text), ['Yes, 3 works.'])
  assert.equal(r.s.view, 'sent')
})

test('voice: "another" shows the next draft, like a double tap; nothing is sent', () => {
  const r = speak(onReply(), 'Another.')
  assert.equal(r.s.view, 'draft')
  assert.match(card(r.s).text, /Not today/)
  assert.ok(!r.fx.some(f => f.e === 'send'))
  assert.equal(word('another'), 'alt')
  // "next" means the next message, as on screen ("down: skip or next").
  assert.equal(word('Next.'), 'skip')
})

test('voice: "skip" skips the message, like a swipe; it stays unread at the source', () => {
  const r = speak(onReply(), 'Skip')
  // Skipped at once: the next message is on the lens, and the skipped one is marked seen here only.
  assert.equal(r.s.queue[r.s.at].id, 'b')
  assert.ok(r.fx.some(f => f.e === 'seen' && f.msg.id === 'a'))
  assert.ok(!r.fx.some(f => f.e === 'send' || f.e === 'read'))
})

test('voice: while a reply is going out, hold and say "undo": it waits for the words, then is taken back', () => {
  let r = run(onReply(), { t: 'tap' })
  assert.equal(r.s.view, 'sent')
  r = run(r.s, { t: 'hold' })
  assert.deepEqual(r.fx.map(f => f.e), ['pause', 'mic'])
  r = run(r.s, { t: 'release' }, { t: 'heard', text: 'Undo.' })
  assert.deepEqual(r.fx.filter(f => f.e === 'undo').length, 1)
  assert.equal(r.s.view, 'draft')
  // Anything else said over it lets it go.
  let k = run(onReply(), { t: 'tap' }, { t: 'hold' }, { t: 'release' }, { t: 'heard', text: 'hmm' })
  assert.deepEqual(k.fx.filter(f => f.e === 'resume').length, 1)
  assert.equal(k.s.view, 'sent')
  // So does a swipe up or a double tap while speaking.
  k = run(onReply(), { t: 'tap' }, { t: 'hold' }, { t: 'prev' })
  assert.deepEqual(k.fx.filter(f => f.e === 'resume').length, 1)
  k = run(onReply(), { t: 'tap' }, { t: 'hold' }, { t: 'cancel' })
  assert.deepEqual(k.fx.filter(f => f.e === 'resume').length, 1)
})

test('voice: "send" said over the message itself shows the reply first; nothing goes out unseen', () => {
  const s = run(onReply(), { t: 'prev' }).s
  assert.equal(s.view, 'message')
  const r = run(s, { t: 'hold' }, { t: 'release' }, { t: 'heard', text: 'Send' })
  assert.equal(r.s.view, 'draft')
  assert.ok(!r.fx.some(f => f.e === 'send'))
})

test('voice: "say yes, 3pm" writes the reply from those words and sends it: 1 input', () => {
  let r = speak(onReply(), 'Say yes, 3pm.')
  const ask = r.fx.find(f => f.e === 'draft')
  assert.equal(ask.ask, 'yes, 3pm.')
  assert.ok(!r.fx.some(f => f.e === 'send'))
  r = run(r.s, { t: 'draft', id: 'a', draft: { text: 'Yes, 3pm works.', by: 'ai' } })
  assert.deepEqual(r.fx.filter(f => f.e === 'send').map(f => f.text), ['Yes, 3pm works.'])
  // Other words rewrite the reply and wait for the tap.
  let w = speak(onReply(), 'tell her three is fine')
  w = run(w.s, { t: 'draft', id: 'a', draft: { text: 'Three is fine.', by: 'ai' } })
  assert.ok(!w.fx.some(f => f.e === 'send'))
  assert.equal(w.s.view, 'draft')
})

test('tap to finish speaking keeps the words (they were dropped before)', () => {
  const r = run(onReply(), { t: 'hold' }, { t: 'tap' }, { t: 'heard', text: 'Send' })
  assert.equal(r.fx.filter(f => f.e === 'send').length, 1)
})

test('outbox: a paused reply is not sent while the wearer speaks; resumed, it goes; undone, it never goes', async () => {
  let t = 0
  const sent: string[] = []
  const store = new Map<string, string>()
  const box = new Outbox({ get: k => store.get(k) ?? null, set: (k, v) => { store.set(k, v) } }, async p => { sent.push(p.text); return 'ok' }, () => t)
  box.add('a', 'Yes', 2000)
  assert.equal(box.pause('a'), true)
  t = 30000
  await box.flush()
  assert.deepEqual(sent, [])
  box.resume('a')
  await box.flush()
  assert.deepEqual(sent, ['Yes'])
  box.add('b', 'No', 2000)
  box.pause('b')
  t = 40000
  assert.equal(box.cancel('b'), true)
  t = 200000
  await box.flush()
  assert.deepEqual(sent, ['Yes'])
})

test('hands-free (opt-in): a new reply opens the microphone once, by itself; "send" then sends with no touch at all', async () => {
  const { autoListenFor } = await import('../app/src/core/flow.ts')
  const s = onReply()
  assert.equal(autoListenFor(s, false, ''), null)
  assert.equal(autoListenFor(s, true, ''), 'a')
  assert.equal(autoListenFor(s, true, 'a'), null)
  const r = run(s, { t: 'hold', auto: true }, { t: 'release' }, { t: 'heard', text: 'Send' })
  assert.deepEqual(r.fx.filter(f => f.e === 'send').map(f => f.text), ['Yes, 3 works.'])
  // Nothing said: quietly back to the reply, no "didn't catch that".
  const q = run(s, { t: 'hold', auto: true }, { t: 'release' }, { t: 'heard', text: '' })
  assert.equal(q.s.view, 'draft')
  assert.equal(q.s.note, undefined)
  // A card to read only (the digest) never opens the microphone.
  const d = run(start(true), { t: 'inbox', msgs: [{ ...m('d'), noReply: true }] }).s
  assert.equal(autoListenFor(d, true, ''), null)
})

test('the glasses menu offers Hands-free on/off', async () => {
  const { menuItems } = await import('../app/src/core/menu.ts')
  assert.ok(menuItems('en').some(x => x.itemName === 'Hands-free on/off' && x.itemID === 9))
  assert.ok(menuItems('ar').some(x => x.itemID === 9))
})

test('outbox: two flushes at once send a reply once', async () => {
  let t = 10000
  const sent: string[] = []
  const store = new Map<string, string>()
  const box = new Outbox({ get: k => store.get(k) ?? null, set: (k, v) => { store.set(k, v) } }, async p => { sent.push(p.text); await new Promise(r => setTimeout(r, 30)); return 'ok' }, () => t)
  box.add('a', 'On my way.')
  await Promise.all([box.flush(), box.flush()])
  assert.deepEqual(sent, ['On my way.'])
})

test('a sound the speech engine names in near-silence ("*crickets*", "[BLANK_AUDIO]") counts as nothing said', () => {
  for (const heard of ['*crickets*', '*Sigh*', '[BLANK_AUDIO]', '(wind blowing)']) {
    const r = speak(onReply(), heard)
    assert.ok(!r.fx.some(f => f.e === 'draft' || f.e === 'send'), heard)
    assert.equal(r.s.view, 'draft')
  }
  // Words around a sound still count.
  const w = speak(onReply(), '*cough* send')
  assert.equal(w.fx.filter(f => f.e === 'send').length, 1)
})

test('hands-free: words from the room around the wearer change nothing; only a command or "say ..." acts', () => {
  const s = onReply()
  const room = run(s, { t: 'hold', auto: true }, { t: 'release' }, { t: 'heard', text: "it's not a truck" })
  assert.ok(!room.fx.some(f => f.e === 'draft' || f.e === 'send'))
  assert.equal(room.s.view, 'draft')
  const say = run(s, { t: 'hold', auto: true }, { t: 'release' }, { t: 'heard', text: 'Say yes, 3pm' })
  assert.equal(say.fx.find(f => f.e === 'draft')?.ask, 'yes, 3pm')
  const next = run(s, { t: 'hold', auto: true }, { t: 'release' }, { t: 'heard', text: 'Another' })
  assert.match(card(next.s).text, /Not today/)
  // Held by the wearer, any words rewrite the reply, as before.
  const held = run(s, { t: 'hold' }, { t: 'release' }, { t: 'heard', text: 'tell her three is fine' })
  assert.ok(held.fx.some(f => f.e === 'draft'))
})

test('hands-free: while Gloz listens by itself, the lens names the words that act, not "let go"', () => {
  const r = run(onReply(), { t: 'hold', auto: true })
  assert.equal(card(r.s).hint, 'say send, another, next or skip')
  assert.equal(card(run(onReply(), { t: 'hold' }).s).hint, 'let go: done · double tap: cancel')
})
