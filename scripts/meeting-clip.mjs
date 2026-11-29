// Films the meeting card with Hands-free on, in the Even Hub simulator's own window: a real Google Calendar event about
// 10 minutes away names someone who wrote in a picked chat; the card comes, the microphone opens by itself, a recorded
// voice (eval/voice/send.wav, the Windows speech voice) is played on this computer's speakers, and "On my way." goes
// out with no touch. The microphone's sound is recorded too.
//   node scripts/meeting-clip.mjs     writes out/video-meet2/ (frames, mic.wav, at.json)
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { startSim, waitUp, waitLog, kill, SIM } from '../eval/sim.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const OUT = join(ROOT, 'out', 'video-meet2')
rmSync(OUT, { recursive: true, force: true }); mkdirSync(join(OUT, 'f'), { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const CODE = '246810'
const be = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.mjs'], { cwd: ROOT, env: { ...process.env, PORT: '8787', GLOZ_PAIR_CODE: CODE, GLOZ_DATA: join(ROOT, 'server', 'data'), GLOZ_STT_LOCAL: '0' }, stdio: 'ignore' })
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], { cwd: join(ROOT, 'app'), stdio: 'ignore' })
let sim, ps, mic
try {
  await waitUp('http://127.0.0.1:8787/health'); await waitUp('http://localhost:5173/')
  sim = startSim(`http://localhost:5173/?backend=http://127.0.0.1:8787&code=${CODE}&fresh=1&handsfree=1`)
  await waitUp(`${SIM}/api/ping`); await waitLog('[gloz] ready', 60000); await sleep(3000)
  ps = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'scripts', 'winshot.ps1'), '-title', 'Glasses Display'], { stdio: ['pipe', 'pipe', 'ignore'] })
  let buf = '', q = []
  ps.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); q.shift()?.(l) } })
  const shot = async () => { const tmp = join(OUT, 'win.png'); const ok = await new Promise(r => { q.push(r); ps.stdin.write(tmp + '\n') }); return ok === 'ok' ? readFileSync(tmp) : null }
  const glasses = async () => Buffer.from(await (await fetch(`${SIM}/api/screenshot/glasses`)).arrayBuffer())
  // Wait for the card: the glasses screen changes from the empty home screen (up to 12 minutes).
  const home = await glasses()
  console.log('>>> waiting for the meeting card (10 minutes before the event)')
  let t = 0
  for (; t < 720; t++) { const now = await glasses(); if (!now.equals(home)) break; await sleep(1000) }
  if (t >= 720) throw new Error('no meeting card came')
  const at = { card: Date.now() }
  mic = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'dshow', '-i', `audio=${process.env.GLOZ_MIC || 'Microphone Array (Realtek(R) Audio)'}`, '-t', '20', '-ac', '1', '-ar', '48000', join(OUT, 'mic.wav')], { stdio: 'ignore' })
  at.mic = Date.now()
  let k = 0, prev = null, live = true
  const grab = (async () => { while (live) { const b = await shot(); if (b && prev && b.equals(prev)) writeFileSync(join(OUT, 'f', `${String(k++).padStart(4, '0')}.png`), b); prev = b; await sleep(150) } })()
  // Hands-free opens the microphone 0.8 s after the card; the recorded voice says "Send." into it.
  await sleep(1600)
  at.voice = Date.now()
  spawn('powershell', ['-NoProfile', '-Command', `(New-Object System.Media.SoundPlayer '${join(ROOT, 'eval', 'voice', 'send.wav')}').PlaySync()`], { stdio: 'ignore' })
  await sleep(14000)
  live = false; await grab
  writeFileSync(join(OUT, 'at.json'), JSON.stringify({ ...at, frames: k }, null, 1))
  console.log('frames', k)
  await new Promise(r => mic.exitCode !== null ? r() : mic.on('exit', r))
} finally { ps?.stdin.end(); kill(sim); kill(vite); kill(be) }
process.exit(0)
