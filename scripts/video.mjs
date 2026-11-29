// Records the demo video in the Even Hub simulator: the real app, the real backend
// with the labelled sample service, driven through the simulator's automation API.
// Each scene's glasses frames are captured and joined with one caption line each.
//   node scripts/video.mjs    writes out/gloz-demo.mp4 (needs ffmpeg and the simulator)
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startSim, waitUp, waitLog, input, kill, SIM } from '../eval/sim.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const OUT = join(ROOT, 'out', 'video')
rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
// A file path as ffmpeg's filter syntax wants it: forward slashes, the drive colon escaped.
const esc = f => f.split(String.fromCharCode(92)).join('/').replace(':', String.fromCharCode(92) + ':')
const CODE = '246810'
const FONT = process.platform === 'win32' ? 'C\\:/Windows/Fonts/segoeui.ttf' : '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'

// node scripts/video.mjs --live: the server reads .env, so the messages are real ones from the Telegram, Slack and
// Discord chats set up there and the drafts come from the AI key there; no sample service. Send a few messages to
// those chats while it records.
const LIVE = process.argv.includes('--live')
function backend() {
  // Live: the server's own data folder, where the setup page keeps the sign-ins (server/data); sample: a fresh one.
  const env = { ...process.env, PORT: '8787', GLOZ_PAIR_CODE: CODE, GLOZ_DATA: LIVE ? join(ROOT, 'server', 'data') : join(OUT, 'data'), ...(LIVE ? { GLOZ_STT_LOCAL: '0' } : { GLOZ_SAMPLE: '1' }) }
  return spawn(process.execPath, [...(LIVE ? ['--env-file-if-exists=.env'] : []), 'server/index.mjs'], { cwd: ROOT, env, stdio: 'ignore' })
}

// On Windows the frames are the simulator's own window (title bar, glasses display, its Up/Down/Click buttons),
// captured even when other windows cover it; elsewhere, the glasses display from the automation API.
const WIN = process.platform === 'win32' && process.env.GLOZ_WINDOW !== '0'
let winshot = null, winq = []
function startWinshot() {
  winshot = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'scripts', 'winshot.ps1'), '-title', 'Glasses Display'], { stdio: ['pipe', 'pipe', 'ignore'] })
  let buf = ''
  winshot.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); winq.shift()?.(line) } })
}
async function shot() {
  if (WIN && winshot) {
    const tmp = join(OUT, 'win.png')
    const ok = await new Promise(r => { winq.push(r); winshot.stdin.write(tmp + '\n') })
    if (ok === 'ok') return readFileSync(tmp)
  }
  return Buffer.from(await (await fetch(`${SIM}/api/screenshot/glasses`)).arrayBuffer())
}

const scenes = []
let heard = null   // the voice scene's own sound: { wav, at, proc }
async function scene(caption, ms, during) {
  const dir = join(OUT, `s${String(scenes.length).padStart(2, '0')}`)
  mkdirSync(dir)
  let k = 0, live = true
  const t0 = Date.now()
  // A frame goes in only when two captures in a row match, so a screen caught half-drawn (the glasses repaint in
  // tiles) is never shown; until then the last whole frame is repeated, keeping the scene's timing.
  let prev = null, shown = null
  const grab = (async () => {
    while (live) {
      const buf = await shot()
      if (prev && buf.equals(prev)) shown = buf
      prev = buf
      if (shown) writeFileSync(join(dir, `${String(k++).padStart(4, '0')}.png`), shown)
      await sleep(200)
    }
  })()
  if (during) await during()
  await sleep(ms)
  live = false
  await grab
  scenes.push({ dir, caption, frames: k, t0 })
}

let be = backend()
await waitUp('http://127.0.0.1:8787/health')
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], { cwd: join(ROOT, 'app'), stdio: 'ignore' })
await waitUp('http://localhost:5173/')
const sim = startSim(`http://localhost:5173/?backend=http://127.0.0.1:8787&code=${CODE}&fresh=1`)
try {
  await waitUp(`${SIM}/api/ping`)
  await waitLog('[gloz] ready', 60000)
  if (WIN) startWinshot()
  await sleep(2500)
  if (LIVE) {
    // Nothing is filmed unless the glasses really paired with this server.
    let paired = 0
    for (let i = 0; i < 30 && !paired; i++) { try { paired = (await (await fetch('http://127.0.0.1:8787/health')).json()).paired } catch {} if (!paired) await sleep(1000) }
    if (!paired) throw new Error('the glasses did not pair with the server: nothing recorded')
    // Real messages. Nothing is filmed while waiting: each message scene starts once a new message has reached the
    // glasses (the server's /stats), and its caption names the app it came from (the server's own record of it).
    const ask = (s) => console.log(`>>> now: ${s}`)
    const stats = async () => { try { return (await (await fetch('http://127.0.0.1:8787/stats')).json()).samples } catch { return { shown: 0, delivered: 0 } } }
    const APP = { 'telegram-account': 'Telegram', telegram: 'Telegram', slack: 'Slack', discord: 'Discord' }
    const newest = () => { try { const refs = JSON.parse(readFileSync(join(ROOT, 'server', 'data', 'state.json'), 'utf8')).refs || {}; const r = Object.values(refs).sort((x, y) => (y.at || 0) - (x.at || 0))[0]; return APP[r?.source] || 'chat' } catch { return 'chat' } }
    let shown = (await stats()).shown
    async function nextMessage(what) {
      ask(what)
      for (let i = 0; i < 900; i++) { const n = (await stats()).shown; if (n > shown) { shown = n; await sleep(1500); return newest() } await sleep(1000) }
      throw new Error(`no message arrived for: ${what}`)
    }
    // Voice: the wearer holds, says a few words into the microphone (the simulator listens on this computer's own),
    // lets go, and Claude writes a new reply from them; it still waits for the tap.
    // The wearer's own voice is recorded from the same microphone and is the scene's sound (Windows: GLOZ_MIC names it).
    const voice = () => scene('Hold and say a few words: Claude writes a new reply from them. It still waits for your tap.', 8000, async () => {
      if (process.platform === 'win32') { const wav = join(OUT, 'voice.wav'); heard = { wav, at: Date.now(), proc: spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'dshow', '-i', `audio=${process.env.GLOZ_MIC || 'Microphone Array (Realtek(R) Audio)'}`, '-t', '15', '-ac', '1', '-ar', '48000', wav], { stdio: 'ignore' }) } }
      await input('long_press'); ask('SPEAK NOW into the microphone, for example: "Yes, three PM works for me."'); await sleep(12000); await input('long_press_release')
    })
    // --voice: only the voice scene, on one real message, to splice into a take already recorded.
    if (process.argv.includes('--voice')) { await nextMessage('post one Discord message (any text)'); await voice() } else if (process.argv.includes('--meeting')) {
      // The meeting card: a real Google Calendar event about 10 minutes away, with a guest who has written to the
      // wearer; the card comes first, and one tap sends "On my way." in the chat where that person last wrote.
      await nextMessage('the guest of the coming meeting sends one message (so Gloz knows their chat); the card follows within 10 minutes of the meeting')
      await scene('A message from someone you meet soon.', 4000, () => input('down'))
      await nextMessage('wait: the meeting card comes 10 minutes before the event (checked once a minute)')
      await scene('Ten minutes before your next meeting: who, when, a short brief, and "On my way." ready.', 7000)
      await scene('Tap: sent in the chat where that person last wrote.', 6000, () => input('click'))
    } else {
    const a1 = await nextMessage('send one Telegram message to the wearer')
    await scene(`A real ${a1} message arrives with its reply drafted by Claude: nothing to press yet.`, 6000)
    await scene('Double tap: the next of three drafts.', 5000, () => input('double_click'))
    await voice()
    await scene(`Tap: it goes out in the same ${a1} chat; for 2 s, swipe up takes it back.`, 6000, () => input('click'))
    const a2 = await nextMessage('send one Slack message in the picked channel')
    await scene(`${a2}: the next message, drafted in the language it was written in.`, 6000)
    await scene(`Tap: sent in the same ${a2} chat.`, 6000, () => input('click'))
    const a3 = await nextMessage('send one Discord message in the picked channel')
    await scene(`${a3}: only the chats you chose reach the glasses.`, 6000)
    await scene('Swipe down: skipped; it stays unread on your phone.', 5000, () => input('down'))
    await nextMessage('send one more Discord message')
    await scene('The next one. No signal: the reply waits on the phone.', 7000, async () => { await sleep(3000); kill(be); await sleep(500); await input('click') })
    // Filmed until the saved reply is confirmed delivered by the server that came back (at most 75 s).
    await scene('The link is back: the saved reply goes out by itself.', 3000, async () => { be = backend(); for (let i = 0; i < 75; i++) { if ((await stats()).delivered > 0) break; await sleep(1000) } })
    await scene('Double tap at home: Gloz closes.', 4000, () => input('double_click'))
    }
  } else {
  await scene('A new message on the glasses. Plain G2 text drops Arabic; Gloz draws it, one line at a time.', 7000)
  await scene('Tap: the reply an AI drafted, shown in your language.', 4500, () => input('click'))
  await scene('Swipe or the ring: another reply, then a third. Pick one.', 6000, async () => { await input('down'); await sleep(2500); await input('down') })
  await scene('Tap: it goes out in 5 s, in Arabic; swipe up in that time to undo. Then the next message.', 9000, () => input('click'))
  await scene('Persian. Lines move on at reading pace; swipe to go faster.', 6000)
  await scene('Tap, tap, then swipe down: answered, and on to the next at once.', 5500, async () => { await input('click'); await sleep(2000); await input('click'); await sleep(1500); await input('down') })
  await scene('Hindi.', 5000)
  await scene('Swipe past the reply: left for later.', 4000, async () => { await input('down'); await sleep(1500); await input('down') })
  await scene('Thai.', 5000)
  await scene('No signal: the reply is saved on the phone.', 9000, async () => { kill(be); await sleep(500); await input('click'); await sleep(1500); await input('click') })
  await scene('The link is back: the saved reply goes out by itself, and the next message is up.', 7000, async () => { be = backend() })
  await scene('Hebrew, Japanese, Korean, Chinese, Russian, English: every script the phone can draw.', 8000)
  // One product: past the last message, the same line shows your day; tap opens what is behind it.
  await scene('Swipe past the rest: the inbox is done.', 14000, async () => { for (let k = 0; k < 6; k++) { await input('down'); await sleep(2300) } })
  await scene('Then your day, on the same line: meetings, tasks, weather, music, notes.', 9000, async () => { for (let k = 0; k < 3; k++) { await input('down'); await sleep(2200) } })
  await scene('Tap opens it. Hold and say anything: a task, a note, directions, a question.', 5000, () => input('click'))
  await scene('Double tap: home.', 3500, () => input('double_click'))
  await scene('Double tap at home: Gloz closes.', 3500, () => input('double_click'))
  }
} finally { kill(sim); kill(vite); kill(be); winshot?.stdin.end() }

// Join: each scene's frames over black, scaled 2x, with its caption under the glasses.
const parts = []
// Opening: the same Thai message in the same simulator, plain G2 text beside Gloz.
{
  const p = join(ROOT, 'app', 'demo-public', 'proof')
  const txt = join(OUT, 'c-open.txt')
  writeFileSync(txt, 'The same Thai message in the Even Hub simulator. Left: plain G2 text. Right: Gloz.')
  const mp4 = join(OUT, 'p-open.mp4')
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-t', '5', '-i', join(p, 'tha-plain.png'), '-loop', '1', '-t', '5', '-i', join(p, 'tha-gloz.png'), '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25',
    '-filter_complex', `[0]scale=600:300,pad=604:304:2:2:color=0x1f6f3a[a];[1]scale=600:300,pad=604:304:2:2:color=0x1f6f3a[b];[2][a]overlay=26:200:shortest=1[x];[x][b]overlay=650:200,drawtext=fontfile='${FONT}':textfile='${esc(txt)}':fontcolor=white:fontsize=30:x=(w-text_w)/2:y=600,format=yuv420p`,
    '-t', '5', '-r', '25', mp4])
  parts.push(mp4)
}
for (const [i, s] of scenes.entries()) {
  if (!s.frames) continue
  const txt = join(OUT, `c${i}.txt`)
  writeFileSync(txt, s.caption)
  const mp4 = join(OUT, `p${i}.mp4`)
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '5', '-i', join(s.dir, '%04d.png'), '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25',
    '-filter_complex', `[0]scale=-2:576:flags=${WIN ? 'bicubic' : 'neighbor'}[g];[1][g]overlay=(W-w)/2:40:shortest=1,drawtext=fontfile='${FONT}':textfile='${esc(txt)}':fontcolor=white:fontsize=30:x=(w-text_w)/2:y=650,format=yuv420p`,
    '-r', '25', mp4])
  // The voice scene carries the microphone's sound, placed where it was said.
  if (heard && s.t0 <= heard.at && (scenes[i + 1]?.t0 ?? Infinity) > heard.at) {
    await new Promise(r => heard.proc.exitCode !== null ? r() : heard.proc.on('exit', r))
    const withSound = join(OUT, `p${i}a.mp4`)
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-i', heard.wav, '-filter_complex', `[1]adelay=${heard.at - s.t0}:all=1,apad[a]`, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-shortest', withSound])
    parts.push(withSound)
    continue
  }
  parts.push(mp4)
}
// Closing: the measured results, from eval/results.
{
  const h = JSON.parse(readFileSync(join(ROOT, 'eval', 'results', 'heldout.json'), 'utf8'))
  const t = JSON.parse(readFileSync(join(ROOT, 'eval', 'results', 'time.json'), 'utf8'))
  const five = ['Arabic', 'Persian', 'Hindi', 'Thai', 'Hebrew']
  const g = five.reduce((n, k) => n + h.by[k].glozA, 0), p = five.reduce((n, k) => n + h.by[k].plainA, 0)
  const lines = [`200 held-out messages, 10 scripts, in the Even Hub simulator:`, `Arabic, Persian, Hindi, Thai, Hebrew shown: plain G2 text ${p} of 100, Gloz ${g} of 100.`, `Scripts where Gloz is read with weaker eyesight than plain text: ${h.wins} of 10.`, `Modelled, message seen to reply sent: ${t.plainMedian.toFixed(1)} s spoken, ${t.glozMedian.toFixed(1)} s with Gloz.`, 'github.com/drexthealpha/gloz']
  const txt = join(OUT, 'c-end.txt')
  writeFileSync(txt, lines.join('\n'))
  const mp4 = join(OUT, 'p-end.mp4')
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=25', '-t', '8',
    '-vf', `drawtext=fontfile='${FONT}':textfile='${esc(txt)}':fontcolor=0x3dff7a:fontsize=32:line_spacing=18:x=80:y=200,format=yuv420p`, mp4])
  parts.push(mp4)
}
// Every part carries a sound track (silence where nothing was said), so the spoken reply's sound joins the rest.
for (const [k, p] of parts.entries()) {
  const has = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', p]).toString().trim()
  if (has) continue
  const s = p.replace(/\.mp4$/, 's.mp4')
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', p, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-shortest', s])
  parts[k] = s
}
const list = join(OUT, 'list.txt')
writeFileSync(list, parts.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n'))
mkdirSync(join(ROOT, 'out'), { recursive: true })
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', join(ROOT, 'out', 'gloz-demo.mp4')])
const dur = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(ROOT, 'out', 'gloz-demo.mp4')]).toString().trim()
console.log('video: out/gloz-demo.mp4,', Number(dur).toFixed(1), 's')
writeFileSync(join(ROOT, 'eval', 'results', 'video.json'), JSON.stringify({ seconds: Math.round(Number(dur)), measured: 'ffprobe on out/gloz-demo.mp4' }, null, 1) + '\n')
