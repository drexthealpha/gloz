// Setup, in the phone's own browser (Google sign-in does not work inside the glasses WebView): connect each
// source here, then type the pairing code into Gloz's phone screen. Three steps, no desktop app.
//   GET  /setup                         the page (no secrets in it)
//   POST /setup/status                  what is connected, the links to connect the rest, the pairing code
//   POST /setup/telegram/start {phone}  Telegram sends a code to the wearer's Telegram
//   POST /setup/telegram/code  {code, password?}
//   GET  /setup/slack, /setup/google    sign in with the service itself (OAuth), which returns to .../done
//   POST /setup/channels/list, /setup/channels {slack, discord}
// Every call but the page and the two returns from sign-in needs the setup code the server prints when it
// starts (header x-setup-code). What a sign-in gives back is kept only on this server and Delete everything
// removes it.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'

const sha = s => createHash('sha256').update(String(s)).digest('hex')
const same = (a, b) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)))
export const SECRET_KEYS = ['GLOZ_TELEGRAM_SESSION', 'GLOZ_SLACK_TOKEN', 'GLOZ_SLACK_CHANNELS', 'GLOZ_DISCORD_CHANNELS', 'GLOZ_GOOGLE_REFRESH_TOKEN']
const SLACK_SCOPES = 'channels:history,groups:history,im:history,mpim:history,channels:read,groups:read,im:read,mpim:read,channels:write,groups:write,im:write,mpim:write,chat:write,users:read'
// Calendar (the meeting card, and moving a meeting by voice) and Gmail (reading and replying to mail).
const GOOGLE_SCOPES = ['calendar.events', 'gmail.modify'].map(s => 'https://www.googleapis.com/auth/' + s).join(' ')

// state.secrets: what the sign-ins gave back. Applied to env at start and on every change, so the connectors
// (which read env) use them; reconnect() rebuilds the connectors.
export function createSetup({ state, save, env = process.env, reconnect = () => {}, pairCode, now = Date.now, fetchFn = (...a) => fetch(...a), telegram = gramTelegram }) {
  state.setupCode ??= env.GLOZ_SETUP_CODE || randomBytes(5).toString('hex')
  state.secrets ??= {}
  const apply = () => { for (const k of SECRET_KEYS) if (state.secrets[k]) env[k] = state.secrets[k] }
  apply()
  const keep = (k, v) => { state.secrets[k] = v; env[k] = v; save(); reconnect() }
  const nonces = new Map()   // sign-in return -> started at; one use, 10 minutes
  let wrong = 0, lockedUntil = 0
  let tg = null   // the Telegram sign-in under way
  let qr = null   // the QR sign-in under way

  const authed = req => {
    if (now() < lockedUntil) return false
    const ok = same(req.headers['x-setup-code'] || '', state.setupCode)
    if (!ok && ++wrong >= 5) { wrong = 0; lockedUntil = now() + 60000 }
    if (ok) wrong = 0
    return ok
  }
  const base = req => env.GLOZ_PUBLIC_URL || `${req.headers['x-forwarded-proto'] === 'https' || /onrender\.com$/.test(String(req.headers.host).split(':')[0]) ? 'https' : 'http'}://${req.headers.host}`
  const nonce = () => { const n = randomBytes(12).toString('hex'); nonces.set(n, now()); return n }
  const takeNonce = n => { const t = nonces.get(n); nonces.delete(n); return t && now() - t < 600000 }

  const status = req => ({
    telegram: Boolean(env.GLOZ_TELEGRAM_SESSION), telegramReady: Boolean(env.GLOZ_TELEGRAM_API_ID && env.GLOZ_TELEGRAM_API_HASH),
    slack: Boolean(env.GLOZ_SLACK_TOKEN), slackReady: Boolean(env.GLOZ_SLACK_CLIENT_ID && env.GLOZ_SLACK_CLIENT_SECRET),
    discord: Boolean(env.GLOZ_DISCORD_BOT_TOKEN), discordAddBot: env.GLOZ_DISCORD_CLIENT_ID ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(env.GLOZ_DISCORD_CLIENT_ID)}&scope=bot&permissions=68608` : null,
    google: Boolean(env.GLOZ_GOOGLE_REFRESH_TOKEN), googleReady: Boolean(env.GLOZ_GOOGLE_CLIENT_ID && env.GLOZ_GOOGLE_CLIENT_SECRET),
    slackChannels: env.GLOZ_SLACK_CHANNELS || '', discordChannels: env.GLOZ_DISCORD_CHANNELS || '',
    pairCode: pairCode(), returnTo: base(req),
  })

  const routes = {
    'GET /setup': async () => [200, PAGE, 'text/html; charset=utf-8'],
    'POST /setup/status': async ({ req }) => authed(req) ? [200, status(req)] : [401, { error: 'wrong setup code' }],
    'POST /setup/telegram/start': async ({ req, body }) => {
      if (!authed(req)) return [401, { error: 'wrong setup code' }]
      const { phone } = await body(req)
      if (!env.GLOZ_TELEGRAM_API_ID || !env.GLOZ_TELEGRAM_API_HASH) return [400, { error: 'The server needs GLOZ_TELEGRAM_API_ID and GLOZ_TELEGRAM_API_HASH from my.telegram.org first.' }]
      if (!/^\+?[0-9 ]{7,20}$/.test(String(phone || ''))) return [400, { error: 'Type the phone number with its country code, for example +44 7700 900123.' }]
      try { tg = await telegram.start(Number(env.GLOZ_TELEGRAM_API_ID), env.GLOZ_TELEGRAM_API_HASH, String(phone).replace(/ /g, '')); return [200, { sent: true, via: tg.via || 'app' }] } catch (e) { return [400, { error: `Telegram said: ${e.message || e}` }] }
    },
    'POST /setup/telegram/resend': async ({ req }) => {
      if (!authed(req)) return [401, { error: 'wrong setup code' }]
      if (!tg?.resend) return [400, { error: 'Start with the phone number.' }]
      try { return [200, { sent: true, how: await tg.resend() }] } catch (e) { return [400, { error: `Telegram said: ${e.message || e}` }] }
    },
    // QR sign-in: started once, then the page asks for the newest link until the session is kept.
    'POST /setup/telegram/qr': async ({ req, body }) => {
      if (!authed(req)) return [401, { error: 'wrong setup code' }]
      if (!env.GLOZ_TELEGRAM_API_ID || !env.GLOZ_TELEGRAM_API_HASH) return [400, { error: 'The server needs GLOZ_TELEGRAM_API_ID and GLOZ_TELEGRAM_API_HASH from my.telegram.org first.' }]
      const { password } = await body(req)
      if (password && qr?.wantPassword) { qr.wantPassword(String(password)); qr.wantPassword = null; qr.askPassword = false }
      if (!qr || qr.error) {
        qr = { url: '', done: false, error: '', askPassword: false, wantPassword: null }
        const me = qr
        telegram.qr(Number(env.GLOZ_TELEGRAM_API_ID), env.GLOZ_TELEGRAM_API_HASH, u => { me.url = u }, () => new Promise(res => { me.askPassword = true; me.wantPassword = res }))
          .then(session => { me.done = true; keep('GLOZ_TELEGRAM_SESSION', session) }).catch(e => { me.error = String(e.errorMessage || e.message || e) })
      }
      return [200, { url: qr.url, done: qr.done, password: qr.askPassword, error: qr.error }]
    },
    'POST /setup/telegram/code': async ({ req, body }) => {
      if (!authed(req)) return [401, { error: 'wrong setup code' }]
      if (!tg) return [400, { error: 'Start with the phone number.' }]
      const { code, password } = await body(req)
      try {
        const r = await tg.finish(String(code || '').trim(), password ? String(password) : undefined)
        if (r.password) return [200, { password: true }]
        tg = null
        keep('GLOZ_TELEGRAM_SESSION', r.session)
        return [200, { connected: true }]
      } catch (e) { return [400, { error: `Telegram said: ${e.message || e}` }] }
    },
    'GET /setup/slack': async ({ req, url }) => {
      if (!same(url.searchParams.get('c') || '', state.setupCode)) return [401, 'wrong setup code', 'text/plain; charset=utf-8']
      if (!env.GLOZ_SLACK_CLIENT_ID) return [400, 'The server needs GLOZ_SLACK_CLIENT_ID and GLOZ_SLACK_CLIENT_SECRET (the Slack app\'s Basic Information page).', 'text/plain; charset=utf-8']
      const q = new URLSearchParams({ client_id: env.GLOZ_SLACK_CLIENT_ID, user_scope: SLACK_SCOPES, redirect_uri: `${base(req)}/setup/slack/done`, state: nonce() })
      return [302, `https://slack.com/oauth/v2/authorize?${q}`]
    },
    'GET /setup/slack/done': async ({ req, url }) => {
      if (!takeNonce(url.searchParams.get('state'))) return [400, 'This sign-in link is old or was used. Start again from the setup page.', 'text/plain; charset=utf-8']
      const r = await fetchFn('https://slack.com/api/oauth.v2.access', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: env.GLOZ_SLACK_CLIENT_ID, client_secret: env.GLOZ_SLACK_CLIENT_SECRET, redirect_uri: `${base(req)}/setup/slack/done` }) })
      const j = await r.json()
      if (!j.ok || !j.authed_user?.access_token) return [400, `Slack said: ${j.error || 'no token'}. Start again from the setup page.`, 'text/plain; charset=utf-8']
      keep('GLOZ_SLACK_TOKEN', j.authed_user.access_token)
      return [302, '/setup#slack']
    },
    'GET /setup/google': async ({ req, url }) => {
      if (!same(url.searchParams.get('c') || '', state.setupCode)) return [401, 'wrong setup code', 'text/plain; charset=utf-8']
      if (!env.GLOZ_GOOGLE_CLIENT_ID) return [400, 'The server needs GLOZ_GOOGLE_CLIENT_ID and GLOZ_GOOGLE_CLIENT_SECRET (a Google OAuth web client).', 'text/plain; charset=utf-8']
      const q = new URLSearchParams({ client_id: env.GLOZ_GOOGLE_CLIENT_ID, redirect_uri: `${base(req)}/setup/google/done`, response_type: 'code', scope: GOOGLE_SCOPES, access_type: 'offline', prompt: 'consent', state: nonce() })
      return [302, `https://accounts.google.com/o/oauth2/v2/auth?${q}`]
    },
    'GET /setup/google/done': async ({ req, url }) => {
      if (!takeNonce(url.searchParams.get('state'))) return [400, 'This sign-in link is old or was used. Start again from the setup page.', 'text/plain; charset=utf-8']
      const r = await fetchFn('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: env.GLOZ_GOOGLE_CLIENT_ID, client_secret: env.GLOZ_GOOGLE_CLIENT_SECRET, redirect_uri: `${base(req)}/setup/google/done`, grant_type: 'authorization_code' }) })
      const j = await r.json()
      if (!j.refresh_token) return [400, 'Google gave no sign-in to keep. Start again from the setup page.', 'text/plain; charset=utf-8']
      keep('GLOZ_GOOGLE_REFRESH_TOKEN', j.refresh_token)
      // Mail permission granted: the Gmail reader is switched on with it.
      if (String(j.scope || '').includes('gmail')) keep('GLOZ_GMAIL', '1')
      return [302, '/setup#google']
    },
    // The chats to read: Slack channels the wearer is in, Discord channels the bot can see.
    'POST /setup/channels/list': async ({ req }) => {
      if (!authed(req)) return [401, { error: 'wrong setup code' }]
      const out = { slack: [], discord: [] }
      if (env.GLOZ_SLACK_TOKEN) { try { const j = await (await fetchFn('https://slack.com/api/conversations.list?types=public_channel,private_channel&exclude_archived=true&limit=200', { headers: { authorization: `Bearer ${env.GLOZ_SLACK_TOKEN}` } })).json(); out.slack = (j.channels || []).filter(c => c.is_member).map(c => ({ id: c.id, name: `#${c.name}` })) } catch {} }
      if (env.GLOZ_DISCORD_BOT_TOKEN) {
        try {
          const h = { authorization: `Bot ${env.GLOZ_DISCORD_BOT_TOKEN}` }
          for (const g of await (await fetchFn('https://discord.com/api/v10/users/@me/guilds', { headers: h })).json()) {
            for (const c of await (await fetchFn(`https://discord.com/api/v10/guilds/${g.id}/channels`, { headers: h })).json()) if (c.type === 0) out.discord.push({ id: c.id, name: `${g.name} #${c.name}` })
          }
        } catch {}
      }
      return [200, out]
    },
    'POST /setup/channels': async ({ req, body }) => {
      if (!authed(req)) return [401, { error: 'wrong setup code' }]
      const { slack, discord } = await body(req)
      const ids = v => (Array.isArray(v) ? v : []).map(String).filter(x => /^[A-Za-z0-9]{1,30}$/.test(x)).join(',')
      if (slack !== undefined) { state.secrets.GLOZ_SLACK_CHANNELS = env.GLOZ_SLACK_CHANNELS = ids(slack) }
      if (discord !== undefined) { state.secrets.GLOZ_DISCORD_CHANNELS = env.GLOZ_DISCORD_CHANNELS = ids(discord) }
      save(); reconnect()
      return [200, { ok: true }]
    },
  }
  // Delete everything: every sign-in kept here goes too.
  const forget = () => { for (const k of SECRET_KEYS) { if (state.secrets[k]) delete env[k]; delete state.secrets[k] } }
  return { routes, forget, code: () => state.setupCode }
}

// Telegram's own sign-in (MTProto, the official client API), started on the server: a code goes to the wearer's
// Telegram app, then the code (and the two-step password, if one is set) finish it.
const gramTelegram = {
  // Sign in by QR code: a Telegram app already signed in scans it (Settings, Devices, Link Desktop Device) and
  // approves; no code has to arrive. onUrl gets each new tg://login link (they last about 30 s).
  async qr(apiId, apiHash, onUrl, password) {
    const { TelegramClient } = await import('telegram')
    const { StringSession } = await import('telegram/sessions/index.js')
    const client = new TelegramClient(new StringSession(''), apiId, apiHash, { connectionRetries: 3 })
    client.setLogLevel?.('error')
    await client.connect()
    let failed
    await client.signInUserWithQrCode({ apiId, apiHash }, { qrCode: async ({ token }) => onUrl(`tg://login?token=${token.toString('base64url')}`), password, onError: async e => { failed = e; return true } })
    if (failed) throw failed
    const session = client.session.save()
    await client.disconnect()
    return session
  },
  async start(apiId, apiHash, phone) {
    const { TelegramClient, Api } = await import('telegram')
    const { StringSession } = await import('telegram/sessions/index.js')
    const client = new TelegramClient(new StringSession(''), apiId, apiHash, { connectionRetries: 3 })
    client.setLogLevel?.('error')
    await client.connect()
    // Asked directly, so the page can say exactly how Telegram chose to send the code (the app, an SMS, an email, a call).
    const sent = await client.invoke(new Api.auth.SendCode({ phoneNumber: phone, apiId, apiHash, settings: new Api.CodeSettings({}) }))
    let phoneCodeHash = sent.phoneCodeHash
    const kind = String(sent.type?.className || '').replace(/^auth.SentCodeType/, '')
    console.log('[setup] Telegram sends the code by:', kind || 'unknown', sent.nextType ? '(next: ' + sent.nextType.className + ')' : '')
    return {
      via: kind === 'App' ? 'app' : kind || 'sms',
      // Telegram's own resend: the next way it offers (an SMS or a call), for a code that did not arrive in the app.
      async resend() { const r = await client.invoke(new Api.auth.ResendCode({ phoneNumber: phone, phoneCodeHash })); phoneCodeHash = r.phoneCodeHash; return r.type?.className || 'sent' },
      async finish(code, password) {
        try {
          if (!password) await client.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode: code }))
          else await client.signInWithPassword({ apiId, apiHash }, { password: async () => password, onError: e => { throw e } })
        } catch (e) { if (String(e.errorMessage || e.message).includes('SESSION_PASSWORD_NEEDED')) return { password: true }; throw e }
        const session = client.session.save()
        await client.disconnect()
        return { session }
      },
    }
  },
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set up Gloz</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:0 auto;padding:16px;background:#fff;color:#111}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}}
h1{font-size:1.5rem}section{border:1px solid #8885;border-radius:12px;padding:12px 16px;margin:12px 0}input,button,a.b{font:inherit;padding:10px 14px;border-radius:10px;border:1px solid #888;margin:4px 0}button,a.b{background:#1f6f3a;color:#fff;border-color:#1f6f3a;text-decoration:none;display:inline-block}
[hidden]{display:none!important}#qrbox{background:#fff;padding:16px;display:inline-block;line-height:0;max-width:100%;box-sizing:border-box}#qrbox img,#qrbox canvas{max-width:100%;height:auto}.ok{color:#1f8f4a;font-weight:600}.err{color:#c33}label{display:block}code{font-size:1.6rem;letter-spacing:.15em}</style></head><body>
<h1>Set up Gloz</h1>
<p>Open this page in your phone's own browser. 1: type the setup code your Gloz server shows when it starts. 2: connect each service. 3: type the pairing code into Gloz's phone screen in the Even app.</p>
<form id="login"><label>Setup code <input id="sc" autocomplete="off" required></label><button>Continue</button><p id="lerr" class="err"></p></form>
<div id="steps" hidden>
<section><h2>Telegram</h2><p id="tgs"></p><div id="tgq"><button type="button" id="tgqb">Sign in with a QR code</button><p class="sub">On your phone, in Telegram: Settings, Devices, Link Desktop Device, then scan this. No code needed.</p><div id="qrbox"></div><p><a id="qrlink" hidden>Or tap here on the phone that has Telegram</a></p><label id="qpwl" hidden>Two-step password <input id="qpw" type="password"> <button type="button" id="qpwb">Send</button></label></div><p>Or with a code:</p><form id="tg1"><label>Phone number, with country code <input id="phone" inputmode="tel" placeholder="+44 7700 900123"></label><button>Send me a code</button></form>
<form id="tg2" hidden><p id="tgvia"></p><label>Code from Telegram <input id="tcode" inputmode="numeric"></label><label id="pwl" hidden>Two-step password <input id="tpw" type="password"></label><button>Connect</button> <button type="button" id="tgre">Send it again by SMS</button></form><p id="tge" class="err"></p></section>
<section><h2>Slack</h2><p id="sls"></p><a class="b" id="sla">Sign in with Slack</a></section>
<section><h2>Discord</h2><p id="dis"></p><a class="b" id="dia" target="_blank" rel="noopener">Add the Gloz bot to a server</a></section>
<section><h2>Google Calendar</h2><p id="gos"></p><a class="b" id="goa">Sign in with Google</a></section>
<section><h2>Chats to read</h2><p>Only the channels you tick reach the glasses.</p><div id="chs"></div><button id="chsave">Save</button><p id="chok" class="ok"></p></section>
<section><h2>Last step</h2><p>Type this pairing code into Gloz's phone screen in the Even app:</p><p><code id="pc"></code></p></section>
</div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
<script>
const $=id=>document.getElementById(id);let code='';try{code=sessionStorage.getItem('gloz.setup')||''}catch{}
const call=async(p,b)=>{const r=await fetch(p,{method:'POST',headers:{'content-type':'application/json','x-setup-code':code},body:JSON.stringify(b||{})});return [r.status,await r.json()]}
const mark=(el,on,txt)=>{el.textContent=on?'Connected':txt;el.className=on?'ok':''}
async function show(){const [s,j]=await call('/setup/status');if(s!==200){$('lerr').textContent='That setup code did not work.';$('steps').hidden=true;return}
$('login').hidden=true;$('steps').hidden=false;try{sessionStorage.setItem('gloz.setup',code)}catch{}
mark($('tgs'),j.telegram,j.telegramReady?'Not connected.':'The server needs a Telegram API id and hash first.');
mark($('sls'),j.slack,j.slackReady?'Not connected.':'The server needs the Slack app id and secret first.');$('sla').href='/setup/slack?c='+encodeURIComponent(code);$('sla').hidden=!j.slackReady;
mark($('dis'),j.discord,'The server needs its Discord bot token first.');$('dia').hidden=!j.discordAddBot;if(j.discordAddBot)$('dia').href=j.discordAddBot;
mark($('gos'),j.google,j.googleReady?'Not connected.':'The server needs a Google web client id and secret first.');$('goa').href='/setup/google?c='+encodeURIComponent(code);$('goa').hidden=!j.googleReady;
$('pc').textContent=j.pairCode;const [,l]=await call('/setup/channels/list');const on={slack:j.slackChannels.split(','),discord:j.discordChannels.split(',')};
$('chs').innerHTML='';for(const k of ['slack','discord'])for(const c of l[k]){const lab=document.createElement('label');const i=document.createElement('input');i.type='checkbox';i.dataset.k=k;i.value=c.id;i.checked=on[k].includes(c.id);lab.append(i,' '+(k==='slack'?'Slack ':'Discord ')+c.name);$('chs').append(lab)}}
$('login').onsubmit=e=>{e.preventDefault();code=$('sc').value.trim();show()}
$('tg1').onsubmit=async e=>{e.preventDefault();const [s,j]=await call('/setup/telegram/start',{phone:$('phone').value});$('tge').textContent=s===200?'':j.error;if(s===200){$('tg1').hidden=true;$('tg2').hidden=false;$('tgvia').textContent=j.via==='app'?'Telegram sent the code to your Telegram app: open the chat from Telegram (blue tick).':'Telegram says it sent the code by: '+j.via}}
$('tgre').onclick=async()=>{const [s,j]=await call('/setup/telegram/resend');$('tgvia').textContent=s===200?'Sent again ('+String(j.how).replace(/^auth.?SentCodeType/,'')+').':'';$('tge').textContent=s===200?'':j.error}
$('tg2').onsubmit=async e=>{e.preventDefault();const [s,j]=await call('/setup/telegram/code',{code:$('tcode').value,password:$('tpw').value||undefined});if(s!==200){$('tge').textContent=j.error;return}if(j.password){$('pwl').hidden=false;$('tge').textContent='Telegram asks for your two-step password.';return}$('tg2').hidden=true;$('tge').textContent='';show()}
$('chsave').onclick=async()=>{const pick=k=>[...document.querySelectorAll('#chs input')].filter(i=>i.dataset.k===k&&i.checked).map(i=>i.value);const [s]=await call('/setup/channels',{slack:pick('slack'),discord:pick('discord')});$('chok').textContent=s===200?'Saved':''}
let qrTimer=null,lastUrl=''
async function qrStep(pw){const [s,j]=await call('/setup/telegram/qr',pw?{password:pw}:{});if(s!==200){$('tge').textContent=j.error;return}
if(j.error){$('tge').textContent='Telegram said: '+j.error;clearInterval(qrTimer);qrTimer=null;return}
if(j.done){clearInterval(qrTimer);qrTimer=null;$('qrbox').innerHTML='';$('qrlink').hidden=true;$('qpwl').hidden=true;show();return}
$('qpwl').hidden=!j.password;if(j.url&&j.url!==lastUrl){lastUrl=j.url;$('qrbox').innerHTML='';const sz=Math.max(160,Math.min(280,($('qrbox').parentElement.clientWidth||300)-32));if(window.QRCode)new QRCode($('qrbox'),{text:j.url,width:sz,height:sz,correctLevel:QRCode.CorrectLevel.L});$('qrlink').href=j.url;$('qrlink').hidden=false}}
$('tgqb').onclick=()=>{$('tge').textContent='';qrStep();if(!qrTimer)qrTimer=setInterval(()=>qrStep(),2000)}
$('qpwb').onclick=()=>qrStep($('qpw').value)
if(code)show()
</script></body></html>`
