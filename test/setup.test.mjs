// The setup page (design: connect each source in the phone's own browser, then the pairing code; 3 steps,
// no desktop app). Telegram and the OAuth services are stand-ins; the routes, the gate and what is kept are real.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app.mjs'

const ai = { ready: () => false, draft: async () => ({ text: 'x', by: 'default' }), translate: async () => undefined }
const stt = { ready: async () => false, transcribe: async () => { throw new Error('none') } }

async function boot({ dataDir = mkdtempSync(join(tmpdir(), 'gloz-setup-')), fetchFn, telegram } = {}) {
  for (const k of Object.keys(process.env)) if (k.startsWith('GLOZ_')) delete process.env[k]
  Object.assign(process.env, { GLOZ_TELEGRAM_API_ID: '1', GLOZ_TELEGRAM_API_HASH: 'h', GLOZ_SLACK_CLIENT_ID: 'sid', GLOZ_SLACK_CLIENT_SECRET: 'ssec', GLOZ_GOOGLE_CLIENT_ID: 'gid', GLOZ_GOOGLE_CLIENT_SECRET: 'gsec', GLOZ_DISCORD_CLIENT_ID: '99', GLOZ_PUBLIC_URL: 'https://gloz.example' })
  let made = 0
  const app = createApp({ connectors: [], makeConnectors: () => { made++; return [] }, setupWith: { fetchFn, telegram }, ai, stt, dataDir })
  await new Promise(r => app.server.listen(0, r))
  const base = `http://127.0.0.1:${app.server.address().port}`
  const code = app.state.setupCode
  const post = async (p, b, c = code) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-setup-code': c }, body: JSON.stringify(b || {}) }); return { status: r.status, json: await r.json() } }
  const get = async p => { const r = await fetch(base + p, { redirect: 'manual' }); return { status: r.status, location: r.headers.get('location'), text: await r.text() } }
  return { app, base, code, post, get, dataDir, made: () => made }
}

test('setup: the page opens in any browser with no secret in it; everything else needs the setup code, and five wrong codes lock it for a minute', async () => {
  const s = await boot()
  try {
    const page = await s.get('/setup')
    assert.equal(page.status, 200)
    assert.match(page.text, /phone's own browser/)
    assert.ok(!page.text.includes(s.code) && !page.text.includes(s.app.pairCode()))
    for (let i = 0; i < 5; i++) assert.equal((await s.post('/setup/status', {}, 'wrong')).status, 401)
    assert.equal((await s.post('/setup/status')).status, 401, 'locked even for the right code')
  } finally { s.app.server.close() }
})

test('setup: Telegram sign-in on the server: phone, the code Telegram sends, the two-step password; the session is kept and the connectors start again with it', async () => {
  const calls = []
  const telegram = { async start(id, hash, phone) { calls.push(['start', id, hash, phone]); return { async finish(code, pw) { calls.push(['finish', code, pw]); return pw ? { session: 'SESSION' } : { password: true } } } } }
  const s = await boot({ telegram })
  try {
    assert.equal((await s.post('/setup/telegram/start', { phone: 'not a phone' })).status, 400)
    assert.deepEqual((await s.post('/setup/telegram/start', { phone: '+44 7700 900123' })).json, { sent: true, via: 'app' })
    assert.deepEqual(calls[0], ['start', 1, 'h', '+447700900123'])
    assert.deepEqual((await s.post('/setup/telegram/code', { code: '12345' })).json, { password: true })
    const before = s.made()
    assert.deepEqual((await s.post('/setup/telegram/code', { code: '12345', password: 'pw' })).json, { connected: true })
    assert.equal(process.env.GLOZ_TELEGRAM_SESSION, 'SESSION')
    assert.equal(s.made(), before + 1)
    assert.equal((await s.post('/setup/status')).json.telegram, true)
  } finally { s.app.server.close() }
})

test('setup: Sign in with Slack and with Google go to the services themselves and come back once; a used or forged return is refused', async () => {
  const asked = []
  const fetchFn = async (url, opts) => {
    asked.push({ url, body: String(opts?.body || '') })
    if (url.includes('slack.com/api/oauth.v2.access')) return { json: async () => ({ ok: true, authed_user: { access_token: 'xoxp-test' } }) }
    if (url.includes('oauth2.googleapis.com/token')) return { json: async () => ({ refresh_token: 'g-refresh', scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/gmail.modify' }) }
    throw new Error('unexpected ' + url)
  }
  const s = await boot({ fetchFn })
  try {
    assert.equal((await s.get('/setup/slack?c=wrong')).status, 401)
    const go = await s.get(`/setup/slack?c=${s.code}`)
    assert.equal(go.status, 302)
    const u = new URL(go.location)
    assert.equal(u.origin + u.pathname, 'https://slack.com/oauth/v2/authorize')
    assert.equal(u.searchParams.get('redirect_uri'), 'https://gloz.example/setup/slack/done')
    assert.match(u.searchParams.get('user_scope'), /chat:write/)
    const st = u.searchParams.get('state')
    const back = await s.get(`/setup/slack/done?code=c1&state=${st}`)
    assert.equal(back.status, 302)
    assert.equal(process.env.GLOZ_SLACK_TOKEN, 'xoxp-test')
    assert.match(asked[0].body, /client_secret=ssec/)
    assert.equal((await s.get(`/setup/slack/done?code=c1&state=${st}`)).status, 400, 'a return is used once')
    assert.equal((await s.get('/setup/google/done?code=c&state=forged')).status, 400)
    const g = new URL((await s.get(`/setup/google?c=${s.code}`)).location)
    assert.equal(g.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/gmail.modify')
    assert.equal((await s.get(`/setup/google/done?code=c2&state=${g.searchParams.get('state')}`)).status, 302)
    assert.equal(process.env.GLOZ_GOOGLE_REFRESH_TOKEN, 'g-refresh')
    // Mail was granted with it, so the Gmail reader is switched on.
    assert.equal(process.env.GLOZ_GMAIL, '1')
    const st2 = (await s.post('/setup/status')).json
    assert.deepEqual([st2.slack, st2.google, st2.discordAddBot], [true, true, 'https://discord.com/oauth2/authorize?client_id=99&scope=bot&permissions=68608'])
    assert.equal(st2.pairCode, s.app.pairCode())
  } finally { s.app.server.close() }
})

test('setup: only the ticked channels are read; sign-ins survive a restart; Delete everything removes every one of them', async () => {
  const telegram = { async start() { return { async finish() { return { session: 'S1' } } } } }
  const s = await boot({ telegram })
  await s.post('/setup/telegram/start', { phone: '+15550001111' })
  await s.post('/setup/telegram/code', { code: '1' })
  assert.deepEqual((await s.post('/setup/channels', { slack: ['C1', 'bad id!'], discord: ['42'] })).json, { ok: true })
  assert.deepEqual([process.env.GLOZ_SLACK_CHANNELS, process.env.GLOZ_DISCORD_CHANNELS], ['C1', '42'])
  s.app.server.close()
  delete process.env.GLOZ_TELEGRAM_SESSION
  const again = await boot({ dataDir: s.dataDir })
  try {
    assert.equal(process.env.GLOZ_TELEGRAM_SESSION, 'S1')
    assert.equal(again.made(), 1, 'the connectors are made with the kept sign-ins')
    const { json: { token } } = await (await fetch(again.base + '/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: again.app.pairCode() }) })).json().then(json => ({ json }))
    const r = await fetch(again.base + '/forget', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })
    assert.equal(r.status, 200)
    assert.deepEqual([process.env.GLOZ_TELEGRAM_SESSION, process.env.GLOZ_SLACK_CHANNELS], [undefined, undefined])
    assert.deepEqual(again.app.state.secrets, {})
  } finally { again.app.server.close() }
})

test('setup: Telegram by QR code, with no code to arrive: the page gets the tg://login link, the two-step password if asked, and the session is kept', async () => {
  let give
  const telegram = { qr: async (id, hash, onUrl, password) => { onUrl('tg://login?token=abc'); const pw = await password(); give = pw; return 'QR-SESSION' } }
  const s = await boot({ telegram })
  try {
    const first = (await s.post('/setup/telegram/qr')).json
    await new Promise(r => setTimeout(r, 20))
    const next = (await s.post('/setup/telegram/qr')).json
    assert.equal(next.url || first.url, 'tg://login?token=abc')
    assert.equal(next.password, true)
    await s.post('/setup/telegram/qr', { password: 'pw2' })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(give, 'pw2')
    assert.equal((await s.post('/setup/telegram/qr')).json.done, true)
    assert.equal(process.env.GLOZ_TELEGRAM_SESSION, 'QR-SESSION')
  } finally { s.app.server.close() }
})
