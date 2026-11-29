// Hands-free, tested with recorded audio: each file in eval/voice is sent to a Gloz server's own POST /stt, and the
// words it returns are given to the glasses' flow, which must do what a tap or swipe would.
//   node --env-file=.env eval/voice.mjs     writes eval/results/voice.json (needs a speech key in .env, never printed)
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { start, step } from '../app/src/core/flow.ts'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const sleep = ms => new Promise(r => setTimeout(r, ms))
// Only the speech key goes to the test server: no chat service is connected.
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: '8799', GLOZ_PAIR_CODE: '135790', GLOZ_STT_LOCAL: '0', GLOZ_DATA: mkdtempSync(join(tmpdir(), 'gloz-voice-')), GLOZ_NEARAI_KEY: process.env.GLOZ_NEARAI_KEY || '' }
const srv = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env, stdio: 'ignore' })
const base = 'http://127.0.0.1:8799'
const pcm = f => { const b = readFileSync(join(ROOT, 'eval', 'voice', f)); const i = b.indexOf('data'); return b.subarray(i + 8, i + 8 + b.readUInt32LE(i + 4)) }

// What the flow does with the words, on a reply with three drafts (or, for "undo", over a reply going out).
const msg = { id: 'a', source: 'telegram', chat: 'Board', from: 'Ana', text: 'Can we move the call to 3?', at: 1 }
const alts = [{ text: 'Yes, 3 works.' }, { text: 'Not today, tomorrow?' }, { text: 'Which 3, am or pm?' }]
function act(words, overSent) {
  let s = start(true), fx = []
  const go = ev => { const r = step(s, ev); s = r.s; fx.push(...r.fx) }
  go({ t: 'inbox', msgs: [msg, { ...msg, id: 'b' }] }); go({ t: 'draft', id: 'a', draft: { text: alts[0].text, by: 'ai', alts } })
  if (overSent) go({ t: 'tap' })
  fx = []
  go({ t: 'hold' }); go({ t: 'release' }); go({ t: 'heard', text: words })
  if (fx.some(f => f.e === 'undo')) return 'undo'
  if (fx.some(f => f.e === 'send')) return 'send'
  if (fx.some(f => f.e === 'seen')) return 'skip'
  const ask = fx.find(f => f.e === 'draft')
  if (ask && s.sayAndSend) return `say-and-send: ${ask.ask}`
  if (s.view === 'draft' && s.drafts.a?.pick === 1) return 'next draft'
  return `other (${s.view})`
}

const files = [['send.wav', 'Send.', 'send'], ['another.wav', 'Another.', 'next draft'], ['next.wav', 'Next.', 'skip'], ['skip.wav', 'Skip.', 'skip'], ['undo.wav', 'Undo.', 'undo'], ['say.wav', 'Say yes, three PM.', 'say-and-send']]
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/health')).ok) break } catch {} await sleep(500) }
  const { token } = await (await fetch(base + '/pair', { method: 'POST', body: JSON.stringify({ code: '135790' }) })).json()
  const rows = []
  for (const [file, said, want] of files) {
    const r = await (await fetch(base + '/stt?lang=en', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: pcm(file) })).json()
    const got = act(r.text || '', want === 'undo')
    rows.push({ file: `eval/voice/${file}`, said, heard: r.text, engine: r.engine, action: got, want, ok: got === want || got.startsWith(want + ':') })
  }
  const out = { what: 'voice commands from recorded audio, through a Gloz server POST /stt and the glasses flow', voice: 'Windows speech voice (eval/voice-make.ps1)', at: new Date().toISOString().slice(0, 10), rows, passed: rows.filter(r => r.ok).length, of: rows.length }
  writeFileSync(join(ROOT, 'eval', 'results', 'voice.json'), JSON.stringify(out, null, 1) + '\n')
  console.log(rows.map(r => `${r.ok ? 'ok  ' : 'FAIL'} ${r.file}: heard "${r.heard}" -> ${r.action}`).join('\n'))
} finally { srv.kill() }
