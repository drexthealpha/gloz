// The glasses' side of the server API, with fetch mocked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HttpApi } from '../app/src/api.ts'

test('a send tells the server how long the reply waited since the tap (the 2 s undo window), so tap to delivered is published whole', async () => {
  const sent: any[] = []
  const was = globalThis.fetch
  globalThis.fetch = (async (_url: string, opts: any) => { sent.push(JSON.parse(opts.body)); return { ok: true, status: 200 } }) as any
  try {
    const api = new HttpApi('https://gloz.example', 't')
    const tappedAt = Date.now() - 2000
    assert.equal(await api.send(`m1#${tappedAt}`, 'm1', 'Yes'), 'ok')
    assert.ok(sent[0].waited >= 2000 && sent[0].waited < 3000)
    assert.deepEqual([sent[0].key, sent[0].id, sent[0].text], [`m1#${tappedAt}`, 'm1', 'Yes'])
  } finally { globalThis.fetch = was }
})
