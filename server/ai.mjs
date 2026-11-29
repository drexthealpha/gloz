// Drafts and translations. Keys live only here, on the backend.
// Providers are tried in order; a failing one is skipped, so one outage
// does not stop drafts (complaint: "AI stops responding", server errors).
import { DRAFT_SYSTEM } from '../app/src/core/prompt.ts'
import { fit } from '../app/src/core/fit.ts'
import { guessLang, NAMES, HOLDING } from './lang.mjs'
import { createHash } from 'node:crypto'

const env = process.env
function providers() {
  const list = []
  if (env.GLOZ_OPENROUTER_KEY) list.push({ name: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions', key: env.GLOZ_OPENROUTER_KEY, model: env.GLOZ_OPENROUTER_MODEL || 'openrouter/auto', kind: 'openai' })
  // Claude: one small model (Claude Haiku 5.5), answers capped at 400 tokens, and a hard stop at the spend limit (claude below).
  if (env.GLOZ_ANTHROPIC_KEY && !claude.out) list.push({ name: 'claude', url: 'https://api.anthropic.com/v1/messages', key: env.GLOZ_ANTHROPIC_KEY, model: env.GLOZ_ANTHROPIC_MODEL || 'claude-haiku-5-5', kind: 'anthropic' })
  if (env.GLOZ_OPENAI_KEY) list.push({ name: 'chatgpt', url: 'https://api.openai.com/v1/chat/completions', key: env.GLOZ_OPENAI_KEY, model: env.GLOZ_OPENAI_MODEL || 'gpt-4.1-mini', kind: 'openai' })
  // The public demo's provider: a fixed credit, so one small model, capped answers, and a hard stop (near below).
  if (env.GLOZ_NEARAI_KEY && !near.out) list.push({ name: 'nearai', url: 'https://cloud-api.near.ai/v1/chat/completions', key: env.GLOZ_NEARAI_KEY, model: env.GLOZ_NEARAI_MODEL || 'Qwen/Qwen3.6-35B-A3B-FP8', kind: 'openai' })
  return list
}
export const aiReady = () => providers().length > 0

// Who writes the drafts, and where that provider's data policy is: the phone shows both before the first message.
const POLICY = {
  nearai: ['NEAR AI', 'https://near.ai/?p=10812'], claude: ['Claude (Anthropic)', 'https://www.anthropic.com/legal/privacy'],
  chatgpt: ['ChatGPT (OpenAI)', 'https://openai.com/policies/privacy-policy/'], openrouter: ['OpenRouter', 'https://openrouter.ai/privacy'],
}
export function aiProvider() { const p = providers()[0]; return p ? { name: POLICY[p.name][0], policy: POLICY[p.name][1] } : null }

// Claude is paid per token: spend is counted from the tokens each answer reports, at Claude Haiku 5.5's list price
// (USD 0.10 in, 0.50 out per million tokens), and every AI call stops at USD 150 of use. Then drafts are the holding reply.
export const claude = {
  spent: 0, out: false,
  budget: Number(env.GLOZ_ANTHROPIC_BUDGET_USD || 150),
  price: (env.GLOZ_ANTHROPIC_PRICE || '0.10,0.50').split(',').map(Number),
  add(u) { if (!u) return; this.spent += ((u.input_tokens || 0) * this.price[0] + (u.output_tokens || 0) * this.price[1]) / 1e6; if (this.spent >= this.budget) this.out = true },
}

// NEAR AI credit cannot be topped up: spend is counted from the tokens each answer reports, at the model's list
// price (USD per million tokens, input and output), and calls stop before the budget is gone, or at once when
// NEAR says the credit is used up. Then drafts are the holding reply.
export const near = {
  spent: 0, out: false,
  budget: Number(env.GLOZ_NEARAI_BUDGET_USD || 9.5),
  price: (env.GLOZ_NEARAI_PRICE || '0.17,1.10').split(',').map(Number),
  add(u) { if (!u) return; this.spent += ((u.prompt_tokens || 0) * this.price[0] + (u.completion_tokens || 0) * this.price[1]) / 1e6; if (this.spent >= this.budget) this.out = true },
}

// The same question gets the same answer without a second call: answers cached by a hash of what was asked.
const answers = new Map()
const MAX_ANSWERS = 5000
const keyOf = (p, system, user) => createHash('sha256').update(`${p.model}\n${system}\n${user}`).digest('hex')

async function call(p, system, user, timeoutMs = 15000) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    if (p.kind === 'anthropic') {
      const r = await fetch(p.url, { method: 'POST', signal: ctl.signal, headers: { 'x-api-key': p.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: p.model, max_tokens: 400, thinking: { type: 'disabled' }, system, messages: [{ role: 'user', content: user }] }) })
      if (!r.ok) throw new Error(`${p.name} ${r.status}`)
      const j = await r.json()
      claude.add(j.usage)
      return j.content.map(c => c.text || '').join('')
    }
    const r = await fetch(p.url, { method: 'POST', signal: ctl.signal, headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: p.model, max_tokens: 400, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...(p.name === 'openrouter' ? { provider: { data_collection: 'deny' } } : {}) }) })
    // NEAR answers 402 when the credit is gone: never call it again.
    if (p.name === 'nearai' && r.status === 402) near.out = true
    if (!r.ok) throw new Error(`${p.name} ${r.status}`)
    const j = await r.json()
    if (p.name === 'nearai') near.add(j.usage)
    return j.choices[0].message.content
  } finally { clearTimeout(t) }
}

async function ask(system, user) {
  let last
  for (const p of providers()) {
    const k = keyOf(p, system, user)
    if (answers.has(k)) return { text: answers.get(k), by: p.name }
    try {
      const text = await call(p, system, user)
      answers.set(k, text)
      if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value)
      return { text, by: p.name }
    } catch (e) { last = e }
  }
  throw last || new Error('no AI provider')
}

function json(text) {
  text = String(text).replace(/<think>[\s\S]*?<\/think>/g, '')
  const m = text.match(/\{[\s\S]*\}/)
  return JSON.parse(m ? m[0] : text)
}

// The draft rules live in one place, shared with the live demo.

// msg: { from, chat, text }; thread: earlier messages, oldest first; askText: what the wearer said.
export async function draft(msg, thread = [], askText = '', myLang = 'en') {
  const lang = guessLang(msg.text)
  if (!aiReady()) {
    const text = HOLDING[lang] || HOLDING.en
    return { text, gloss: lang === myLang ? undefined : HOLDING[myLang] || HOLDING.en, lang: guessLang(text), langName: NAMES[guessLang(text)], by: 'default' }
  }
  const user = [
    `Chat: ${msg.chat}`,
    // Privacy: by default the AI sees only the message being answered; earlier messages of the chat (up to 8) only
    // when the wearer turns them on (GLOZ_CONTEXT=1).
    ...(env.GLOZ_CONTEXT === '1' ? thread.slice(-8) : []).map(t => `${t.from}: ${t.text}`),
    `${msg.from}: ${msg.text}`,
    askText ? `Wearer's instruction: ${askText}` : 'Wearer gave no instruction.',
  ].join('\n')
  // Every provider failing (server errors, no signal) still leaves a reply to send: the holding reply.
  let out
  try { out = await ask(DRAFT_SYSTEM.replace('WEARER_LANG', NAMES[myLang] || myLang), user) } catch {
    const text = HOLDING[lang] || HOLDING.en
    return { text, gloss: lang === myLang ? undefined : HOLDING[myLang] || HOLDING.en, lang: guessLang(text), langName: NAMES[guessLang(text)], by: 'default' }
  }
  const j = json(out.text)
  // At most 12 words on the lens, whatever the model wrote.
  let text = fit(String(j.reply).trim())
  // The reply goes out in the language of the message, whatever language the wearer spoke: one that came back in the
  // wearer's language instead is translated into the message's, and what it says stays as its meaning on the lens.
  if (lang !== myLang && guessLang(text) === myLang && guessLang(text) !== lang) {
    try { const said = text; const t = fit(await translate(said, lang)); if (t && guessLang(t) === lang) { j.gloss = said; text = t } } catch {}
  }
  const rl = guessLang(text)
  // A reply in a language the wearer does not read always comes with its meaning: when the model left it out, one
  // short translation of the reply itself fills it in (only the reply goes, nothing of the chat).
  let gloss = j.gloss && rl !== myLang ? fit(String(j.gloss).trim()) : undefined
  if (!gloss && rl !== myLang) { try { gloss = fit(await translate(text, myLang)) || undefined } catch {} }
  // Up to three replies to pick from with a swipe or the ring: the first, then the AI's alternatives.
  const alts = [{ text, gloss }, ...(Array.isArray(j.alts) ? j.alts : []).filter(a => a && String(a.reply || '').trim()).slice(0, 2)
    .map(a => ({ text: fit(String(a.reply).trim()), gloss: a.gloss && guessLang(String(a.reply)) !== myLang ? fit(String(a.gloss).trim()) : undefined }))]
  const score = Math.max(1, Math.min(5, Math.round(Number(j.importance)) || 3))
  const line = j.line ? String(j.line).trim() : undefined
  const meaning = j.meaning && guessLang(msg.text) !== myLang ? String(j.meaning).trim() : undefined
  return { text, gloss, lang: rl, langName: NAMES[rl], by: 'ai', score, line, meaning, ...(alts.length > 1 && !askText ? { alts } : {}) }
}

export async function translate(text, myLang = 'en') {
  if (!aiReady() || guessLang(text) === myLang) return undefined
  const out = await ask(`Translate the message into ${NAMES[myLang] || myLang}. Return only the translation.`, text)
  return out.text.trim()
}

// One sentence for a long message, in the wearer's language, shown before the full text.
export async function brief(text, myLang = 'en') {
  if (!aiReady() || [...text].length <= 280) return undefined
  const out = await ask(`Say what this message wants from the reader in one sentence of at most 10 words, in ${NAMES[myLang] || myLang}. Return only the sentence.`, text)
  return fit(out.text.trim(), 10)
}
