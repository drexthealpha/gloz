// Films a reply written by voice, in the Even Hub simulator's own window, with recorded test audio: the wearer holds,
// eval/voice/say.wav (the Windows speech voice saying "Say yes, three PM.", the same file the voice tests use) is played
// on this computer's speakers, the simulator's microphone hears it, Gloz's own server turns it into words (POST /stt),
// and the reply is written and sent. Sample messages only: no chat service is connected.
//   node scripts/voice-clip.mjs     writes out/video-voice/clip.mp4 (15 s, captioned "recorded test audio")
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { startSim, waitUp, input, kill, SIM } from '../eval/sim.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const OUT = join(ROOT, 'out', 'video-voice')
rmSync(OUT, { recursive: true, force: true }); mkdirSync(join(OUT, 'f'), { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const CODE = '246810'
const SECONDS = 15, RECORD = 26
// Only the speech key is used from .env; every chat service is left off, so only sample messages reach the glasses.
const off = Object.fromEntries(['GLOZ_TELEGRAM_SESSION', 'GLOZ_TELEGRAM_BOT_TOKEN', 'GLOZ_SLACK_TOKEN', 'GLOZ_DISCORD_BOT_TOKEN', 'GLOZ_GOOGLE_REFRESH_TOKEN', 'GLOZ_GMAIL', 'GLOZ_NOTION_TOKEN'].map(k => [k, '']))
const be = spawn(process.execPath, ['--env-file-if-exists=.env', 'server/index.mjs'], { cwd: ROOT, env: { ...process.env, ...off, PORT: '8787', GLOZ_PAIR_CODE: CODE, GLOZ_DATA: join(OUT, 'data'), GLOZ_STT_LOCAL: '0', GLOZ_SAMPLE: '1' }, stdio: 'ignore' })
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], { cwd: join(ROOT, 'app'), stdio: 'ignore' })
let sim, ps, mic
try {
  await waitUp('http://127.0.0.1:8787/health'); await waitUp('http://localhost:5173/')
  sim = startSim(`http://localhost:5173/?backend=http://127.0.0.1:8787&code=${CODE}&fresh=1`)
  await waitUp(`${SIM}/api/ping`); await sleep(10000)
  ps = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'scripts', 'winshot.ps1'), '-title', 'Glasses Display'], { stdio: ['pipe', 'pipe', 'ignore'] })
  let buf = '', q = []
  ps.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); q.shift()?.(l) } })
  const shot = async () => { const tmp = join(OUT, 'win.png'); const ok = await new Promise(r => { q.push(r); ps.stdin.write(tmp + '\n') }); return ok === 'ok' ? readFileSync(tmp) : null }
  if (!(await shot())) throw new Error('cannot capture the simulator window')
  const glasses = async () => Buffer.from(await (await fetch(`${SIM}/api/screenshot/glasses`)).arrayBuffer())
  // The first sample message is on the lens: wait until the screen stops changing.
  let last = await glasses(), still = 0
  for (let t = 0; t < 120 && still < 6; t++) { await sleep(500); const now = await glasses(); still = now.equals(last) ? still + 1 : 0; last = now }
  const at = { start: Date.now() }
  mic = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'dshow', '-i', `audio=${process.env.GLOZ_MIC || 'Microphone Array (Realtek(R) Audio)'}`, '-t', String(RECORD), '-ac', '1', '-ar', '48000', join(OUT, 'mic.wav')], { stdio: 'ignore' })
  // One frame every 200 ms, with the time it was taken, so the clip plays in real time.
  const times = []
  let live = true
  const grab = (async () => { while (live) { const b = await shot(); if (b) { writeFileSync(join(OUT, 'f', `${String(times.length).padStart(4, '0')}.png`), b); times.push(Date.now() - at.start) } await sleep(150) } })()
  // Each player is loaded before its hold, so the words play at once.
  const loaded = file => {
    const p = spawn('powershell', ['-NoProfile', '-Command', `$p = New-Object System.Media.SoundPlayer '${join(ROOT, 'eval', 'voice', file)}'; $p.Load(); [Console]::Out.WriteLine('ready'); [void][Console]::In.ReadLine(); $p.PlaySync(); [Console]::Out.WriteLine('done')`], { stdio: ['pipe', 'pipe', 'ignore'] })
    const until = line => new Promise(r => { let b = ''; const on = d => { b += d; if (b.includes(line)) { p.stdout.off('data', on); r() } }; p.stdout.on('data', on) })
    const ready = until('ready')
    return { ready, play: async () => { const d = until('done'); p.stdin.write('\n'); await d } }
  }
  const sentCount = async () => (await (await fetch('http://127.0.0.1:8787/stats')).json()).repliesSent || 0
  const speak = async (player, name) => {
    await player.ready
    await input('long_press'); at[`${name}Hold`] = Date.now() - at.start
    await sleep(800)
    await player.play()
    await sleep(500)
    await input('long_press_release'); at[`${name}Release`] = Date.now() - at.start
  }
  const first = loaded('say.wav'), second = loaded('send.wav')
  await sleep(1000)
  at.hold = Date.now() - at.start + 0
  await speak(first, 'say')
  // "Say yes, three PM." writes and sends at once; when the speech engine drops "say", the reply is written and waits,
  // so the second recorded file, "Send.", sends it.
  const files = ['"Say yes, three PM."']
  for (let i = 0; i < 16 && !(await sentCount()); i++) await sleep(500)
  if (!(await sentCount())) { await speak(second, 'send'); files.push('"Send."') }
  for (let i = 0; i < 16 && !(await sentCount()); i++) await sleep(500)
  at.sent = (await sentCount()) ? Date.now() - at.start : null
  if (!at.sent) throw new Error('no reply was sent')
  await sleep(Math.max(0, Math.min(RECORD * 1000, at.hold + 14000) - (Date.now() - at.start)))
  live = false; await grab
  await new Promise(r => mic.exitCode !== null ? r() : mic.on('exit', r))
  writeFileSync(join(OUT, 'at.json'), JSON.stringify({ ...at, frames: times.length }, null, 1))
  // Each frame is shown until the next was taken; a frame caught mid-repaint (unlike the next grab) is left out and
  // the frame before it stays up instead.
  const file = i => join(OUT, 'f', `${String(i).padStart(4, '0')}.png`).split('\\').join('/')
  const kept = []
  for (let i = 0; i < times.length; i++) {
    const d = ((times[i + 1] ?? RECORD * 1000) - times[i]) / 1000
    const stable = i + 1 >= times.length || readFileSync(file(i)).equals(readFileSync(file(i + 1)))
    if (stable || !kept.length) kept.push({ i, d }); else kept[kept.length - 1].d += d
  }
  writeFileSync(join(OUT, 'list.txt'), kept.map(k => `file '${file(k.i)}'\nduration ${k.d.toFixed(3)}`).join('\n') + `\nfile '${file(kept.at(-1).i)}'\n`)
  const caption = join(OUT, 'c.txt')
  writeFileSync(caption, `Recorded test audio: ${files.join(' then ')} Gloz's own speech-to-text hears it; the reply is sent.`)
  const FONT = 'C\\:/Windows/Fonts/segoeui.ttf'
  const esc = f => f.split('\\').join('/').replace(':', '\\:')
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(OUT, 'list.txt'), '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25', '-i', join(OUT, 'mic.wav'),
    '-ss', String(Math.max(0, at.hold - 1000) / 1000),
    '-filter_complex', `[0]scale=-2:576:flags=bicubic,fps=25[g];[1][g]overlay=(W-w)/2:40:shortest=1,drawtext=fontfile='${FONT}':textfile='${esc(caption)}':fontcolor=white:fontsize=30:x=(w-text_w)/2:y=650,format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-t', String(SECONDS), '-r', '25', '-c:v', 'libx264', '-c:a', 'aac', '-ar', '48000', '-ac', '1', join(OUT, 'clip.mp4')])
  console.log('clip', join(OUT, 'clip.mp4'), JSON.stringify(at), 'frames', times.length)
} finally { ps?.stdin.end(); kill(sim); kill(vite); kill(be) }
process.exit(0)
