// One real use of the public demo server from the Even Hub simulator: pair with its code, wait for a real message,
// tap once to send the reply Claude drafted, and wait for the server to count it as delivered.
//   node scripts/use-public.mjs <pairing code from the server's log>
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { startSim, waitUp, waitLog, input, kill, SIM } from '../eval/sim.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const SERVER = 'https://gloz-hf9z.onrender.com'
const code = process.argv[2]
if (!/^\d{6}$/.test(code || '')) { console.log('usage: node scripts/use-public.mjs <6-digit pairing code>'); process.exit(1) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const stats = async () => (await (await fetch(`${SERVER}/stats`)).json())

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], { cwd: join(ROOT, 'app'), stdio: 'ignore' })
await waitUp('http://localhost:5173/')
const sim = startSim(`http://localhost:5173/?backend=${encodeURIComponent(SERVER)}&code=${code}&fresh=1`)
try {
  await waitUp(`${SIM}/api/ping`)
  await waitLog('[gloz] ready', 60000)
  let paired = 0
  for (let i = 0; i < 30 && !paired; i++) { paired = (await (await fetch(`${SERVER}/health`)).json()).paired; if (!paired) await sleep(1000) }
  if (!paired) throw new Error('did not pair with the public server')
  console.log('paired with the public server')
  const before = (await stats()).samples.shown
  console.log('>>> now: send one message (Telegram, Slack or Discord)')
  let shown = before
  for (let i = 0; i < 300 && shown <= before; i++) { await sleep(1000); shown = (await stats()).samples.shown }
  if (shown <= before) throw new Error('no message reached the glasses')
  await sleep(4000)   // the draft is on screen
  await input('click')
  for (let i = 0; i < 60; i++) { const s = await stats(); if (s.repliesSent > 0) { console.log(`public server: ${s.repliesSent} reply sent, ${s.samples.delivered} delivered`); break } await sleep(1000) }
} finally { kill(sim); kill(vite) }
