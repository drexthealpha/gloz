// The rest of the glasses core, at its edges: quiet hours, the menu, the room captions, a line with no letters,
// a missing language name, and the plain word rules for what the wearer says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quietUntil } from '../app/src/core/quiet.ts'
import { menuItems } from '../app/src/core/menu.ts'
import { room, roomStep, roomCard, edgeNote } from '../app/src/core/room.ts'
import { direction, wrap } from '../app/src/core/layout.ts'
import { words, langName } from '../app/src/core/words.ts'
import { said } from '../app/src/core/say.ts'

test('quiet hours: a same-hour setting is off; a daytime window (9-17) is inside only between those hours', () => {
  assert.equal(quietUntil('7-7', new Date(2026, 10, 29, 7)), null)
  assert.equal(quietUntil('9-17', new Date(2026, 10, 29, 10)), 17)
  assert.equal(quietUntil('9-17', new Date(2026, 10, 29, 18)), null)
  assert.equal(quietUntil(undefined, new Date()), null)
})

test('menu: a language with no list uses English; the translate item names what a press does, or that it needs AI', () => {
  const en = (t?: boolean | null) => menuItems('xx', false, 'Stop listening', false, t).map(i => i.itemName)
  assert.ok(en(null).includes('Translate: needs AI'))
  assert.ok(en(true).includes('Translate: turn off'))
  assert.ok(en(false).includes('Translate: turn on'))
  // Not in English: the item keeps its own word.
  assert.ok(!menuItems('ja', false, 'x', false, true).some(i => i.itemName.startsWith('Translate')))
})

test('room captions: up and down at the edges, paused hearing nothing, and what a swipe past the end says', () => {
  let r = room()
  assert.equal(roomStep(r, { t: 'up' }), r)                 // nothing yet: up does nothing
  assert.equal(roomStep(r, { t: 'down' }), r)               // following the newest: down does nothing
  r = roomStep(r, { t: 'start' })
  assert.equal(roomStep(r, { t: 'heard', text: '   ', at: 1 }), r)
  assert.equal(edgeNote(r, 'next'), words('en').nothingHeardYet)
  for (const [i, t] of ['one', 'two', 'three'].entries()) r = roomStep(r, { t: 'heard', text: t, at: i })
  assert.equal(edgeNote(r, 'next'), words('en').latestLine)
  assert.equal(edgeNote(r, 'prev'), words('en').nothingEarlier)
  r = roomStep(r, { t: 'up' })                              // from the newest to "two"
  r = roomStep(r, { t: 'up' })                              // to "one"
  assert.equal(roomCard(r).text, 'one')
  r = roomStep(r, { t: 'down' })                            // "two"; next down is the newest again
  r = roomStep(r, { t: 'down' })
  assert.equal(r.at, -1)
  r = roomStep(r, { t: 'tap' })
  assert.equal(roomStep(r, { t: 'heard', text: 'four', at: 9 }), r)   // paused: not kept
  assert.equal(edgeNote(r, 'next'), words('en').roomPaused)
  assert.equal(roomCard(r).head, '❚❚')
  assert.equal(roomCard(roomStep(room(), { t: 'start' })).text, words('en').roomListening)
  assert.equal(roomStep(r, { t: 'stop' }).on, false)
})

test('layout: a line of digits only reads left to right; empty text wraps to one empty line', () => {
  assert.equal(direction('12345'), 'ltr')
  assert.deepEqual(wrap('', 100, s => s.length), [''])
})

test('words: a language name the platform cannot give is left out, and no code means no name', () => {
  assert.equal(langName(undefined, 'en'), undefined)
  assert.equal(langName('fr', '!!bad tag!!'), undefined)
  assert.equal(words('xx').notSent, words('en').notSent)
})

test('say: reading, music, stock and timer phrases go to their tool; a question gets its question mark', () => {
  assert.deepEqual(said('read'), { tool: 'reader' })
  assert.deepEqual(said('next song'), { tool: 'music', op: 'next' })
  assert.deepEqual(said("what's playing"), { tool: 'music' })
  assert.deepEqual(said('price of AAPL'), { tool: 'stocks', arg: 'AAPL' })
  assert.deepEqual(said('my stocks'), { tool: 'stocks', arg: undefined })
  assert.deepEqual(said('5 minute timer'), { tool: 'timer', arg: '5 minute' })
  assert.deepEqual(said('timer'), { tool: 'timer', arg: undefined })
  assert.deepEqual(said('my notes'), { tool: 'notes' })
  assert.deepEqual(said('my tasks'), { tool: 'tasks' })
  assert.deepEqual(said('today'), { tool: 'dash' })
  assert.deepEqual(said('what time is it'), { tool: 'ask', arg: 'what time is it', guess: true })
  assert.deepEqual(said('is it late?'), { tool: 'ask', arg: 'is it late?', guess: true })
  assert.equal(said('  . '), null)
})

test('room card: a paused listen with nothing heard says paused; one line hides the "up" hint; a room with no start counts every line', () => {
  let r = roomStep(roomStep(room(), { t: 'start' }), { t: 'tap' })
  assert.equal(roomCard(r).text, words('en').roomPaused)
  const one = roomStep(roomStep(room(), { t: 'start' }), { t: 'heard', text: 'hello', at: 1 })
  assert.deepEqual(roomCard(one).progress, [1, 1])
  const bare = { on: true, paused: false, lines: [{ text: 'a', at: 1 }, { text: 'b', at: 2 }], at: -1 }
  assert.deepEqual(roomCard(bare).progress, [2, 2])
  assert.equal(roomStep(bare, { t: 'up' }).at, 0)
})
