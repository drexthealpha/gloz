// The send path's edge cases: every branch of the outbox, the press map, the holding reply, the word cap and the
// hearing limit, each checked on its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { OsEventTypeList } = await import('../app/node_modules/@evenrealities/even_hub_sdk/dist/index.js')
import { Outbox, type Pending } from '../app/src/core/outbox.ts'
import { pressOf } from '../app/src/core/press.ts'
import { guessLang, holdingReply } from '../app/src/core/holding.ts'
import { fit, countWords } from '../app/src/core/fit.ts'
import { hearing, within } from '../app/src/core/guard.ts'

const mem = (start: string | null = null) => { let v = start; return { get: () => v, set: (_k: string, s: string) => { v = s }, read: () => v } }

test('outbox: a broken or empty store starts empty, and nothing held means nothing to undo, pause or resume', async () => {
  assert.equal(new Outbox(mem('not json'), async () => 'ok').size, 0)
  assert.equal(new Outbox(mem(null), async () => 'ok').size, 0)
  let t = 1000
  const s = mem()
  const o = new Outbox(s, async () => 'ok', () => t)
  o.add('m1', 'Sent at once')                 // no hold: not undoable
  assert.equal(o.cancel('m1'), false)
  assert.equal(o.pause('m1'), false)
  o.resume('m1', 2000)                        // nothing held: nothing changes, still saved
  assert.equal(o.items[0].notBefore, undefined)
  assert.equal(await o.flush(), 1)
  assert.equal(o.size, 0)
  assert.deepEqual(JSON.parse(s.read()!), [])
})

test('outbox: pause holds a reply up to a minute, resume lets it go, a dropped reply is removed but not counted', async () => {
  let t = 0
  const sent: string[] = []
  const answers: Record<string, 'ok' | 'drop'> = { a: 'ok', b: 'drop' }
  const o = new Outbox(mem(), async p => { sent.push(p.msgId); return answers[p.msgId] }, () => t)
  o.add('a', 'Yes', 2000); o.add('b', 'No', 2000)
  assert.equal(o.pause('a'), true)
  t = 59000
  await o.flush()
  assert.deepEqual(sent, ['b'])                // b went (and was dropped by the server); a still paused
  assert.equal(o.size, 1)
  o.resume('a', 1000)
  t = 60000
  assert.equal(await o.flush(), 1)
  assert.deepEqual(sent, ['b', 'a'])
  assert.deepEqual(o.confirmed.map(p => p.msgId), ['a'])
})

test('outbox: a send that throws is retried with back-off; two flushes at once send a reply once', async () => {
  let t = 0, calls = 0
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const o = new Outbox(mem(), async (_p: Pending) => { calls++; if (calls === 1) throw new Error('offline'); await gate; return 'ok' }, () => t)
  o.add('m', 'Hi')
  assert.equal(await o.flush(), 0)
  assert.equal(o.items[0].tries, 1)
  assert.equal(o.items[0].nextAt, 2000)
  t = 1000
  assert.equal(await o.flush(), 0)             // not due yet: not tried
  assert.equal(calls, 1)
  o.retryNow()
  const a = o.flush(), b = o.flush()
  assert.equal(a, b)
  release()
  assert.equal(await a, 1)
  assert.equal(calls, 2)
})

test('press: a glasses or ring event with no type is a tap, text events count too, and unknown types mean nothing', () => {
  assert.equal(pressOf({ sysEvent: {} }), 'tap')
  assert.equal(pressOf({ textEvent: {} }), 'tap')
  assert.equal(pressOf({ textEvent: { eventType: OsEventTypeList.SCROLL_TOP_EVENT } }), 'up')
  assert.equal(pressOf({ sysEvent: { eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT } }), 'down')
  assert.equal(pressOf({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT } }), 'hold')
  assert.equal(pressOf({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT } }), 'release')
  assert.equal(pressOf({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } }), 'exit')
  assert.equal(pressOf({}), null)
  assert.equal(pressOf({ sysEvent: { eventType: 9999 } }), null)
})

test('holding reply: each script gets its own language, and the meaning is shown only when it differs from the wearer\'s', () => {
  const cases: [string, string][] = [['مرحبا', 'ar'], ['چطوری', 'fa'], ['שלום', 'he'], ['नमस्ते', 'hi'], ['สวัสดี', 'th'], ['안녕', 'ko'], ['こんにちは', 'ja'], ['你好', 'zh'], ['Привет', 'ru'], ['Hello', 'en']]
  for (const [t, l] of cases) assert.equal(guessLang(t), l, t)
  const same = holdingReply('Hello', 'en')
  assert.equal(same.gloss, undefined)
  const other = holdingReply('Привет', 'en')
  assert.equal(other.lang, 'ru')
  assert.ok(other.gloss)
  const unknownWearer = holdingReply('Hello', 'xx')
  assert.equal(unknownWearer.gloss, unknownWearer.text)  // no line for that language: English
})

test('fit: empty text stays empty; a long first sentence is cut at 12 words; a trailing comma is dropped before the …', () => {
  assert.equal(fit(undefined as unknown as string), '')
  assert.equal(countWords(null as unknown as string), 0)
  const long = 'one two three four five six seven eight nine ten eleven twelve thirteen. Short.'
  assert.equal(countWords(fit(long)), 12)
  assert.ok(fit(long).endsWith('…'))
  assert.equal(fit('Fine. And then a lot more words follow here after it ends today'), 'Fine.')
  assert.equal(fit('a b c, d e', 3), 'a b c…')
})

test('hearing: typed words wait for the wearer; spoken words give up after the limit', async () => {
  const never = new Promise<string>(() => {})
  assert.equal(await hearing(Promise.resolve('typed'), true, 'none'), 'typed')
  assert.equal(await hearing(never, false, 'none', 10), 'none')
  assert.equal(await within(Promise.resolve('fast'), 1000, 'none'), 'fast')
})
