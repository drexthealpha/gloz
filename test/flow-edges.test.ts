// The flow's rarer turns: a move answer with and without a draft, a late delivery, a hold after the send is settled,
// and the card for a draft still on its way, offline, or a digest card with no signal.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { start, step, card, type State, type Event } from '../app/src/core/flow.ts'
import type { Msg } from '../app/src/core/types.ts'

const m = (id: string, extra: Partial<Msg> = {}): Msg => ({ id, source: 'telegram', chat: 'Board', from: 'Ana', text: 'Can we move the call to 3?', at: 1, ...extra })
function run(s: State, ...evs: Event[]) {
  const all: any[] = []
  for (const ev of evs) { const r = step(s, ev); s = r.s; all.push(...r.fx) }
  return { s, fx: all }
}

test('a calendar move answer returns to the draft when there is one, else to the message, and shows what the calendar said', () => {
  const plain = run(start(true), { t: 'inbox', msgs: [m('a')] }, { t: 'moved', text: 'Moved to 16:00 ✓' })
  assert.equal(plain.s.view, 'message')
  assert.equal(plain.s.note, 'Moved to 16:00 ✓')
  const drafted = run(start(true), { t: 'inbox', msgs: [m('b')] }, { t: 'draft', id: 'b', draft: { text: 'On my way.', by: 'default' } }, { t: 'moved', text: 'Moved' })
  assert.equal(drafted.s.view, 'draft')
})

test('a delivery note changes nothing unless a saved reply was waiting; a hold after the send settled does nothing', () => {
  const s0 = run(start(true), { t: 'inbox', msgs: [m('a')] }).s
  assert.equal(step(s0, { t: 'delivered' }).s, s0)
  const settled: State = { ...s0, view: 'sent', sendResult: 'sent' }
  const r = step(settled, { t: 'hold' })
  assert.equal(r.s, settled)
  assert.deepEqual(r.fx, [])
  const skipped: State = { ...s0, view: 'skipped' }
  assert.equal(step(skipped, { t: 'hold' }).s, skipped)
})

test('a draft still on its way says so, online and offline; a digest card offline says there is no signal', () => {
  const s0 = run(start(true), { t: 'inbox', msgs: [m('a')] }).s
  const waiting: State = { ...s0, view: 'draft', drafts: { a: 'loading' } as any }
  const on = card({ ...waiting, online: true })
  const off = card({ ...waiting, online: false })
  assert.equal(on.kind, 'status')
  assert.equal(off.kind, 'status')
  assert.notEqual(on.text, off.text)
  const digest = run(start(true), { t: 'inbox', msgs: [m('d', { noReply: true, from: 'Telegram digest 1/2' })] }).s
  const c = card({ ...digest, online: false })
  assert.equal(c.kind, 'message')
  assert.ok(c.hint && !c.hint.includes('tap: done'), c.hint)
  assert.ok(card({ ...digest, online: true }).hint?.includes('tap: done'))
})

test('a reply saved offline turns to sent when it is delivered; each coded note shows its words in the wearer\'s language', async () => {
  const { words } = await import('../app/src/core/words.ts')
  const s0 = run(start(true), { t: 'inbox', msgs: [m('a')] }).s
  assert.equal(step({ ...s0, view: 'sent', sendResult: 'saved' }, { t: 'delivered' }).s.sendResult, 'sent')
  for (const k of ['noMore', 'laterOnline', 'firstPart', 'nothingEarlier', 'cancelled', 'notSent'] as const) {
    const c = card({ ...s0, note: `\u0000${k}` }, 'en')
    assert.ok(JSON.stringify(c).includes(words('en')[k] as string), k)
  }
  // A message view with nothing in the queue shows the empty screen.
  assert.equal(card({ ...s0, queue: [], at: 0, view: 'message' }).kind, 'status')
})
