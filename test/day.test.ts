import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayItems } from '../app/src/core/day.ts'
import { sampleDash } from '../app/src/modes/dash.ts'
import { sampleMusic } from '../app/src/modes/music.ts'
import { sampleStocks } from '../app/src/modes/stocks.ts'

test('your day: one item per source, each with its tool; samples marked; a failed source left out', () => {
  const items = dayItems({ dash: sampleDash({}), music: sampleMusic({}), stocks: sampleStocks({}), notes: { notes: [{ title: 'Sample: call with the printer' }] }, term: { on: true, allow: ['uptime'] } })
  assert.deepEqual(items.map(i => i.tool), ['dash', 'tasks', 'dash', 'music', 'stocks', 'notes', 'nav', 'term'])
  assert.equal(items[1].text, '4 tasks due')
  assert.equal(items[1].sample, true)   // said in the hint, so the line stays one line
  assert.equal(items[5].text, 'Note: call with the printer')
  assert.equal(items[5].sample, true)
  assert.ok(items.every(i => i.text.length <= 30), 'each item fits one line')
  assert.deepEqual(dayItems({ dash: null }).map(i => i.tool), ['nav'])
})

test('each day item says what it is in its first word (a stranger read "12°C" and "uptime" as riddles)', () => {
  const items = dayItems({ dash: sampleDash({}), stocks: sampleStocks({}), prompter: { notes: [{ title: 'team talk' }] }, term: { on: true, allow: ['uptime'] } })
  const by = (t: string) => items.filter(i => i.tool === t).map(i => i.text)
  assert.ok(by('dash').some(t => /^Weather \d/.test(t)), by('dash').join(' | '))
  assert.match(by('stocks')[0], /^Stock AAPL/)
  assert.match(by('prompter')[0], /^Teleprompter: team talk$/)
  assert.equal(by('nav')[0], 'Directions: say where')
  assert.equal(by('term')[0], 'Run on server: uptime')
})

test('your day: tasks from the tasks tool win over the dashboard\'s, a paused track says so, and a reader or prompter title shows', () => {
  const dash = sampleDash({})
  const items = dayItems({
    dash: { ...dash, events: undefined, weather: undefined },
    tasks: { source: 'sample', tasks: [1, 2, 3] },
    music: { ...sampleMusic({}), playing: false, sample: false },
    reader: { source: 'sample', notes: [{ title: 'The long book' }] },
    prompter: { notes: [{ title: 'Sample: pitch' }] },
    stocks: { quotes: [] } as any,
    term: { on: true, allow: [] },
  })
  const by = Object.fromEntries(items.map(i => [i.tool, i]))
  assert.equal(by.tasks.text, '3 tasks due')
  assert.equal(by.tasks.sample, true)
  assert.match(by.music.text, /^Paused: /)
  assert.equal(by.reader.text, 'Reading: The long book')
  assert.equal(by.reader.sample, true)
  assert.equal(by.prompter.sample, true)
  assert.equal(by.stocks, undefined)
  assert.equal(by.term, undefined)
  assert.equal(by.dash, undefined)
  // Without a tasks tool, the dashboard's own tasks line shows.
  assert.ok(dayItems({ dash: { ...dash, events: undefined } }).some(i => i.tool === 'tasks'))
  // No dashboard at all: the directions line has no sample mark.
  assert.equal(dayItems({}).find(i => i.tool === 'nav')?.sample, undefined)
})
