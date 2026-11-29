import { test } from 'node:test'
import assert from 'node:assert/strict'
import { telegram, miniAppUrl } from '../server/connectors.mjs'

// Best Telegram integration names "accounts, bots, channels or Mini Apps": the bot's menu button opens Gloz's
// setup page inside Telegram as a Mini App.
test('Mini App: the bot\'s menu button opens the setup page inside Telegram, set once, only on an https address', async () => {
  assert.equal(miniAppUrl('https://gloz.example.com'), 'https://gloz.example.com/setup')
  assert.equal(miniAppUrl('http://192.168.1.5:8787'), null)     // Telegram opens only https pages
  assert.equal(miniAppUrl(''), null)
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ m: String(url).split('/').pop().split('?')[0], body: init?.body ? JSON.parse(init.body) : null })
    return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 })
  }
  process.env.GLOZ_TELEGRAM_BOT_TOKEN = 'test-only'
  process.env.GLOZ_PUBLIC_URL = 'https://gloz.example.com'
  try {
    const bot = telegram()
    await bot.poll()
    await bot.poll()
    const set = calls.filter(c => c.m === 'setChatMenuButton')
    assert.equal(set.length, 1)
    assert.deepEqual(set[0].body, { menu_button: { type: 'web_app', text: 'Gloz', web_app: { url: 'https://gloz.example.com/setup' } } })
    assert.equal(calls.filter(c => c.m === 'getUpdates').length, 2)
    // No https address: no menu button, and reading messages goes on as before.
    calls.length = 0
    delete process.env.GLOZ_PUBLIC_URL
    await telegram().poll()
    assert.deepEqual(calls.map(c => c.m), ['getUpdates'])
  } finally { globalThis.fetch = realFetch; delete process.env.GLOZ_TELEGRAM_BOT_TOKEN; delete process.env.GLOZ_PUBLIC_URL }
})
