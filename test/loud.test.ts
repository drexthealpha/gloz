import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loud } from '../app/src/core/loud.ts'

// 16 kHz 16-bit mono: `ms` of a tone at amplitude `amp`.
function tone(ms: number, amp: number): Uint8Array {
  const n = ms * 16, b = new Uint8Array(n * 2), v = new DataView(b.buffer)
  for (let i = 0; i < n; i++) v.setInt16(i * 2, Math.round(amp * Math.sin(i / 5)), true)
  return b
}

test('a short phrase inside a long quiet hold counts as speech', () => {
  // 11 s of room hum and 1 s of speech: the clip's average is under the line, one moment is well over it.
  const parts = [tone(5500, 30), tone(1000, 1500), tone(5500, 30)]
  assert.equal(loud(parts), true)
})

test('silence and room hum do not count, however long', () => {
  assert.equal(loud([tone(12000, 30)]), false)
  assert.equal(loud([new Uint8Array(0)]), false)
  assert.equal(loud([]), false)
})

test('a clip shorter than a tenth of a second is judged on its own level', () => {
  assert.equal(loud([tone(50, 1500)]), true)
  assert.equal(loud([tone(50, 30)]), false)
})
