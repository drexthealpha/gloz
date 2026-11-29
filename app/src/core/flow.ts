// What the wearer sees and what each press does. Pure: no timers, no network.
// Inputs are events; outputs are the next state plus effects for the shell to run.
import type { Card, Draft, Msg } from './types'
import { words, langName } from './words.ts'
import { fit, countWords, MAX_WORDS } from './fit.ts'

export type View = 'message' | 'draft' | 'listen' | 'thinking' | 'sent' | 'skipped' | 'empty' | 'pair'

export interface State {
  queue: Msg[]                      // unread, newest first
  at: number                        // index of the message on screen
  view: View
  drafts: Record<string, Draft | 'pending' | 'failed'>
  queued: number                    // replies waiting in the outbox
  online: boolean
  paired: boolean
  heard?: string                    // last words the speech server returned
  seen: string[]                    // answered or skipped: never shown again
  checkedAt?: number                // last time the inbox was checked
  mutedMsgs?: Msg[]                 // muted here; back with Unmute
  reading?: string                 // the message the wearer went up to read whole; its reply waits under it
  heldFrom?: 'draft' | 'message' | 'sent'   // where a hold started, so going back returns there
  sayAndSend?: string               // "say ...": the reply drafted from those words is sent as soon as it is written
  skippedMsgs?: Msg[]               // skipped here, still unread at the source; can come back
  note?: string                     // a short word in place of the hint for a moment ("Checked ✓")
  sendResult?: 'sent' | 'saved'    // what the outbox said about the last send
  hearing?: boolean                 // speech is being turned into words
  auto?: boolean                    // hands-free: Gloz opened the microphone itself, after a new reply
}

export type Event =
  | { t: 'tap' } | { t: 'next' } | { t: 'prev' } | { t: 'alt' } | { t: 'hold'; auto?: boolean } | { t: 'release' }
  | { t: 'inbox'; msgs: Msg[] }
  | { t: 'draft'; id: string; draft: Draft | null }
  | { t: 'heard'; text: string }
  | { t: 'sent'; queued: number }
  | { t: 'online'; online: boolean; queued: number }
  | { t: 'paired' }
  | { t: 'done'; id?: string }      // the "Sent" or "Skipped" line has been up long enough, for this message
  | { t: 'checked'; at: number }
  | { t: 'note'; text: string; ms?: number; was?: string }
  | { t: 'cancel' }
  | { t: 'delivered' }
  | { t: 'mute'; key: string }      // source:chat
  | { t: 'unmute' }
  | { t: 'moved'; text: string }   // what the calendar said about a move

export type Effect =
  | { e: 'draft'; msg: Msg; ask?: string }
  | { e: 'send'; msg: Msg; text: string }
  | { e: 'undo'; msg: Msg }         // the reply still held is taken back
  | { e: 'pause'; msg: Msg }        // the reply going out waits while the wearer speaks
  | { e: 'resume'; msg: Msg }       // the words were not "undo": it goes
  | { e: 'move'; msg: Msg; words: string }   // "move it to 4pm" on the meeting card: the Calendar event moves
  | { e: 'mic'; on: boolean }
  | { e: 'read'; msg: Msg }         // answered: mark as read at the source
  | { e: 'seen'; msg: Msg }         // skipped: never shown again here, still unread at the source
  | { e: 'refresh' }
  | { e: 'later'; ms: number; ev: Event }

export function start(paired: boolean): State {
  return { queue: [], at: 0, view: paired ? 'empty' : 'pair', drafts: {}, queued: 0, online: true, paired, seen: [] }
}

// One word is enough to act. Anything else the wearer says becomes an
// instruction for a new draft, which still waits for a tap or "send".
type Said = 'send' | 'alt' | 'skip' | 'undo' | 'back'
const WORDS: Record<string, Said> = {
  send: 'send', yes: 'send', 'send it': 'send', another: 'alt', 'next draft': 'alt', 'other one': 'alt', 'another one': 'alt',
  skip: 'skip', next: 'skip', later: 'skip', undo: 'undo', 'take it back': 'undo', "don't send": 'undo', back: 'back',
  'أرسل': 'send', 'ارسل': 'send', 'بفرست': 'send', 'भेजो': 'send', 'ส่ง': 'send', 'שלח': 'send',
  '送信': 'send', '보내': 'send', '发送': 'send', '發送': 'send', 'отправь': 'send', 'отправить': 'send',
  'تخطى': 'skip', 'تخط': 'skip', 'بعدی': 'skip', 'דלג': 'skip', 'छोड़ो': 'skip', 'ข้าม': 'skip',
  'スキップ': 'skip', '넘겨': 'skip', '跳过': 'skip', '跳過': 'skip', 'дальше': 'skip', 'пропусти': 'skip',
}
export function word(text: string): Said | null {
  const w = text.toLowerCase().replace(/[.!?,。！？،]/g, '').trim()
  return WORDS[w] ?? null
}

// A reply that came with a message is used only when it is a whole draft (the demo's samples carry plain text).
export const isDraft = (x: unknown): x is Draft => !!x && typeof x === 'object' && typeof (x as Draft).text === 'string'

function current(s: State): Msg | undefined { return s.queue[s.at] }

function advance(s: State, fx: Effect[]): State {
  const msg = current(s)
  if (msg) fx.push({ e: s.view === 'skipped' ? 'seen' : 'read', msg })
  const queue = s.queue.filter((_, i) => i !== s.at)
  const at = Math.min(s.at, Math.max(0, queue.length - 1))
  const seen = msg ? [...s.seen, msg.id].slice(-500) : s.seen
  const skippedMsgs = msg && s.view === 'skipped' ? [...(s.skippedMsgs ?? []).filter(x => x.id !== msg.id), msg] : (s.skippedMsgs ?? []).filter(x => x.id !== msg?.id)
  const up = queue[at]
  const next = { ...s, queue, at, seen, skippedMsgs, heard: undefined, view: (!queue.length ? 'empty' : up && typeof s.drafts[up.id] === 'object' ? 'draft' : 'message') as View }
  return prefetch(next, fx)
}

// Ask for the draft as soon as a message is on screen, so it is ready by the tap.
function prefetch(s: State, fx: Effect[]): State {
  const msg = current(s)
  if (!msg || s.drafts[msg.id] || msg.noReply) return s
  fx.push({ e: 'draft', msg })
  return { ...s, drafts: { ...s.drafts, [msg.id]: 'pending' } }
}

function send(s: State, fx: Effect[]): State {
  const msg = current(s)
  const d = msg && s.drafts[msg.id]
  if (!msg || !d || typeof d === 'string') return s
  fx.push({ e: 'send', msg, text: d.text })
  return { ...s, view: 'sent', sendResult: undefined }
}

// Hands-free (opt-in): Gloz opens the microphone by itself once for each new reply on the lens, so "send", "next",
// "skip" or "say ..." act with no touch. Returns the message to listen for, or null.
export function autoListenFor(s: State, on: boolean, done: string): string | null {
  const m = current(s)
  return on && s.view === 'draft' && m && !m.noReply && m.id !== done ? m.id : null
}

export function step(s: State, ev: Event): { s: State; fx: Effect[] } {
  const fx: Effect[] = []
  const msg = current(s)
  switch (ev.t) {
    case 'paired':
      return { s: { ...s, paired: true, view: 'empty', queue: [], at: 0, drafts: {}, skippedMsgs: [], mutedMsgs: [] }, fx: [{ e: 'refresh' }] }
    case 'inbox': {
      const known = new Set([...s.queue.map(m => m.id), ...s.seen])
      const fresh = ev.msgs.filter(m => !known.has(m.id))
      if (!fresh.length) return { s, fx }
      // New messages go in after the one on screen, so the line never jumps away under the wearer.
      const queue = [...s.queue]
      const head = s.view === 'empty' || s.view === 'pair' ? 0 : s.at + 1
      // The most pressing first (the AI's score on arrival), then the newest.
      queue.splice(head, 0, ...fresh.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.at - a.at))
      let n: State = { ...s, queue, at: s.view === 'empty' ? 0 : s.at }
      if (n.view === 'empty') n = { ...n, view: 'message' }
      return { s: prefetch(n, fx), fx }
    }
    case 'draft':
      // "say ...": the reply written from the wearer's words goes at once (1 input), still with the undo window.
      if (s.sayAndSend === ev.id && msg?.id === ev.id && ev.draft) { const n = { ...s, sayAndSend: undefined, drafts: { ...s.drafts, [ev.id]: ev.draft }, view: 'draft' as View }; return { s: send(n, fx), fx } }
      return { s: { ...s, drafts: { ...s.drafts, [ev.id]: ev.draft ?? 'failed' }, view: msg?.id === ev.id && (s.view === 'thinking' || (ev.draft && s.view === 'message' && s.reading !== ev.id)) ? 'draft' : s.view }, fx }
    case 'tap':
      if (s.view === 'empty' || s.view === 'pair') return { s, fx: [{ e: 'refresh' }] }
      if (!msg) return { s, fx }
      // A card to read, not answer (the digest): a tap means "done", on to the next.
      if (s.view === 'message' && msg.noReply) return { s: advance({ ...s, view: 'skipped' }, fx), fx }
      if (s.view === 'message') {
        const d = s.drafts[msg.id]
        if (d === 'failed' || d === undefined) { fx.push({ e: 'draft', msg }); return { s: { ...s, view: 'thinking', drafts: { ...s.drafts, [msg.id]: 'pending' } }, fx } }
        return { s: { ...s, view: d === 'pending' ? 'thinking' : 'draft' }, fx }
      }
      if (s.view === 'draft') {
        const d = s.drafts[msg.id]
        if (typeof d !== 'object') { fx.push({ e: 'draft', msg }); return { s: { ...s, view: 'thinking', drafts: { ...s.drafts, [msg.id]: 'pending' } }, fx } }
        return { s: send(s, fx), fx }
      }
      if (s.view === 'listen') { fx.push({ e: 'mic', on: false }); return { s: { ...s, view: 'thinking', hearing: true }, fx } }
      if (s.view === 'sent') return { s: advance(s, fx), fx }
      return { s, fx }
    case 'next':
      if (s.view === 'empty') { fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: (s.online ? '\u0000noMore' : '\u0000laterOnline') } }); return { s: { ...s, note: s.online ? '\u0000noMore' : '\u0000laterOnline' }, fx } }
      if (s.view === 'skipped') return { s: advance(s, fx), fx }   // a second swipe moves on at once
      // While a reply is going out, a swipe moves on at once; the reply still goes.
      if (msg && s.view === 'sent') return { s: advance(s, fx), fx }
      if (!msg || s.view === 'listen') return { s, fx }
      fx.push({ e: 'later', ms: 2000, ev: { t: 'done', id: msg?.id } })
      return { s: { ...s, view: 'skipped' }, fx }  // swipe past a message or its reply: skipped, shown for a moment
    case 'alt': {
      // Double tap on a reply: the next of its drafts; tap sends the one on screen.
      const d = msg && s.drafts[msg.id]
      if (!msg || s.view !== 'draft' || typeof d !== 'object' || !d.alts || d.alts.length < 2) return { s, fx }
      const pick = ((d.pick ?? 0) + 1) % d.alts.length
      return { s: { ...s, drafts: { ...s.drafts, [msg.id]: { ...d, ...d.alts[pick], pick } } }, fx }
    }
    case 'prev':
      if (s.view === 'empty' && s.skippedMsgs?.length) {
        const back = s.skippedMsgs
        return { s: prefetch({ ...s, queue: back, at: 0, skippedMsgs: [], seen: s.seen.filter(id => !back.some(b => b.id === id)), view: 'message' }, fx), fx }
      }
      if (s.view === 'empty') { fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000nothingEarlier' } }); return { s: { ...s, note: '\u0000nothingEarlier' }, fx } }
      if (!msg) return { s, fx }
      // Undo: while the reply is still held (a few seconds), up takes it back; nothing is sent.
      if (s.view === 'sent' && !s.sendResult) { fx.push({ e: 'undo', msg }, { e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000notSent' } }); return { s: { ...s, view: 'draft', note: '\u0000notSent' }, fx } }
      // Up while speaking over a reply going out: it goes, as if nothing was said.
      if ((s.view === 'listen' || s.view === 'thinking') && s.heldFrom === 'sent') { if (s.view === 'listen') fx.push({ e: 'mic', on: false }); fx.push({ e: 'resume', msg }); return { s: { ...s, view: 'sent', heldFrom: undefined, hearing: false }, fx } }
      // Back from words being written goes where the hold began: the reply, if there was one.
      if (s.view === 'thinking' && s.heldFrom === 'draft' && typeof s.drafts[msg.id] === 'object') return { s: { ...s, view: 'draft', heldFrom: undefined }, fx }
      // Up on the second or third reply goes back one reply; on the first, back to the message.
      { const d = s.drafts[msg.id]
        if (s.view === 'draft' && typeof d === 'object' && d.alts && (d.pick ?? 0) > 0) { const pick = (d.pick ?? 0) - 1; return { s: { ...s, drafts: { ...s.drafts, [msg.id]: { ...d, ...d.alts[pick], pick } } }, fx } } }
      if (s.view === 'draft' || s.view === 'thinking') return { s: { ...s, view: 'message', heldFrom: undefined, reading: msg.id }, fx }
      if (s.view === 'message') { fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000firstPart' } }); return { s: { ...s, note: '\u0000firstPart' }, fx } }
      return { s, fx }
    case 'hold':
      // A card to read, not answer (the digest): holding does not start a reply.
      if (!msg || s.view === 'empty' || (msg.noReply && s.view === 'message')) { fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000nothingToReply' } }); return { s: { ...s, note: '\u0000nothingToReply' }, fx } }
      // Hold while a reply is going out: it waits, and "undo" takes it back.
      if (s.view === 'sent' && !s.sendResult) { fx.push({ e: 'pause', msg }, { e: 'mic', on: true }); return { s: { ...s, view: 'listen', heard: undefined, heldFrom: 'sent' }, fx } }
      if (s.view === 'sent' || s.view === 'skipped') return { s, fx }
      fx.push({ e: 'mic', on: true })
      return { s: { ...s, view: 'listen', heard: undefined, heldFrom: s.view === 'draft' ? 'draft' : 'message', auto: ev.auto || undefined }, fx }
    case 'release':
      if (s.view !== 'listen') return { s, fx }
      fx.push({ e: 'mic', on: false })
      return { s: { ...s, view: 'thinking', hearing: true }, fx }
    case 'heard': {
      // Words that arrive after the wearer cancelled are dropped.
      if (!msg || !s.hearing) return { s, fx }
      s = { ...s, hearing: false }
      // Speech engines name sounds they hear in near-silence ("*Sigh*", "[BLANK_AUDIO]", "(crickets)"): no words were said.
      const said = ev.text.replace(/[*[(][^*\])]*[*\])]/g, '').trim()
      const w = word(said)
      if (s.heldFrom === 'sent') {
        if (w === 'undo') { fx.push({ e: 'undo', msg }, { e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000notSent' } }); return { s: { ...s, view: 'draft', heldFrom: undefined, note: '\u0000notSent' }, fx } }
        fx.push({ e: 'resume', msg })
        return { s: { ...s, view: 'sent', heldFrom: undefined }, fx }
      }
      if (w === 'alt') {
        const d = s.drafts[msg.id]
        if (typeof d !== 'object') return { s: { ...s, view: 'message' }, fx }
        const pick = d.alts && d.alts.length > 1 ? ((d.pick ?? 0) + 1) % d.alts.length : 0
        return { s: { ...s, view: 'draft', drafts: d.alts && d.alts.length > 1 ? { ...s.drafts, [msg.id]: { ...d, ...d.alts[pick], pick } } : s.drafts }, fx }
      }
      if (w === 'undo') return { s: { ...s, view: typeof s.drafts[msg.id] === 'object' ? 'draft' : 'message' }, fx }
      // "send" said over the message itself shows the reply first: nothing goes out unseen.
      if (w === 'send' && s.heldFrom === 'message' && typeof s.drafts[msg.id] === 'object') return { s: { ...s, view: 'draft' }, fx }
      if (w === 'send') return { s: send({ ...s, view: 'draft' }, fx), fx }
      if (w === 'skip') return { s: advance({ ...s, view: 'skipped' }, fx), fx }   // same as a swipe: still unread at the source
      if (w === 'back') return { s: { ...s, view: 'message' }, fx }
      // On the meeting card, "move it to 4pm" moves the Calendar event (a command, so Hands-free acts on it too).
      if (msg.meeting && /\b(move|push|shift)\b/i.test(said) && /\d/.test(said)) { fx.push({ e: 'move', msg, words: said }); return { s: { ...s, view: 'thinking', heard: said, auto: undefined }, fx } }
      // Hands-free, when Gloz opened the microphone itself: only a command word or "say ..." acts. Nothing said, or
      // words from the room around the wearer, go back to the reply quietly and change nothing.
      if (s.auto && !/^say[\s,:]+\S/i.test(said.trim())) return { s: { ...s, auto: undefined, view: typeof s.drafts[msg.id] === 'object' ? 'draft' : 'message' }, fx }
      if (!said.trim()) {
        fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000notHeard' } })
        return { s: { ...s, view: typeof s.drafts[msg.id] === 'object' ? 'draft' : 'message', note: '\u0000notHeard' }, fx }
      }
      // "say yes, 3pm": the reply is written from those words and sent (1 input); other words rewrite the reply and wait for a tap.
      const say = said.trim().match(/^say[\s,:]+(.+)$/i)
      fx.push({ e: 'draft', msg, ask: say ? say[1] : said })
      return { s: { ...s, view: 'thinking', heard: said, drafts: { ...s.drafts, [msg.id]: 'pending' }, sayAndSend: say ? msg.id : undefined }, fx }
    }
    case 'sent':
      // Long enough to read; longer when the reply is waiting for the signal.
      fx.push({ e: 'later', ms: ev.queued ? 3500 : 2500, ev: { t: 'done', id: msg?.id } })
      return { s: { ...s, queued: ev.queued, sendResult: ev.queued ? 'saved' : 'sent' }, fx }
    case 'done':
      if (ev.id && current(s)?.id !== ev.id) return { s, fx }   // late, for another message
      return { s: s.view === 'sent' || s.view === 'skipped' ? advance(s, fx) : s, fx }
    case 'online': {
      // Back online on a reply that could not be written: write it now.
      const d = msg && s.drafts[msg.id]
      if (ev.online && !s.online && msg && s.view === 'draft' && d === 'failed') {
        fx.push({ e: 'draft', msg })
        return { s: { ...s, online: true, queued: ev.queued, view: 'thinking', drafts: { ...s.drafts, [msg.id]: 'pending' } }, fx }
      }
      return { s: { ...s, online: ev.online, queued: ev.queued }, fx }
    }
    case 'mute': {
      // Every message of a muted chat goes, from the screen and from the skipped list.
      const keep = (x: Msg) => `${x.source}:${x.chat}` !== ev.key
      const queue = s.queue.filter(keep)
      const at = Math.min(s.at, Math.max(0, queue.length - 1))
      const gone = [...s.queue, ...(s.skippedMsgs ?? [])].filter(x => !keep(x))
      const n = { ...s, queue, at, mutedMsgs: [...(s.mutedMsgs ?? []), ...gone], skippedMsgs: (s.skippedMsgs ?? []).filter(keep), seen: [...s.seen, ...s.queue.filter(x => !keep(x)).map(x => x.id)].slice(-500), view: (queue.length ? 'message' : 'empty') as View }
      return { s: prefetch(n, fx), fx }
    }
    case 'unmute': {
      // Muted messages come back next, right after the one on screen, as if they had just arrived.
      const back = (s.mutedMsgs ?? []).filter(x => !s.queue.some(q => q.id === x.id))
      if (!back.length) return { s: { ...s, mutedMsgs: [] }, fx }
      const queue = [...s.queue]
      const head = s.view === 'empty' || s.view === 'pair' ? 0 : s.at + 1
      queue.splice(head, 0, ...back)
      let n: State = { ...s, queue, at: s.view === 'empty' ? 0 : s.at, mutedMsgs: [], seen: s.seen.filter(id => !back.some(b => b.id === id)) }
      if (n.view === 'empty') n = { ...n, view: 'message' }
      return { s: prefetch(n, fx), fx }
    }
    case 'moved':
      fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: ev.text } })
      return { s: { ...s, view: msg && typeof s.drafts[msg.id] === 'object' ? 'draft' : 'message', note: ev.text }, fx }
    case 'delivered':
      return { s: s.view === 'sent' && s.sendResult === 'saved' ? { ...s, sendResult: 'sent' } : s, fx }
    case 'checked':
      return { s: { ...s, checkedAt: ev.at }, fx }
    case 'note':
      if (ev.text) fx.push({ e: 'later', ms: ev.ms ?? 2500, ev: { t: 'note', text: '', was: ev.text } })
      if (!ev.text && ev.was !== undefined && s.note !== ev.was) return { s, fx }
      return { s: { ...s, note: ev.text || undefined }, fx }
    case 'cancel':
      // A double tap while saying a reply, or while it is being written down, goes back to where the hold began.
      if (s.view !== 'listen' && !(s.view === 'thinking' && s.hearing)) return { s, fx }
      if (s.view === 'listen') fx.push({ e: 'mic', on: false })
      if (s.heldFrom === 'sent' && msg) { fx.push({ e: 'resume', msg }); return { s: { ...s, view: 'sent', heldFrom: undefined, hearing: false }, fx } }
      fx.push({ e: 'later', ms: 3500, ev: { t: 'note', text: '', was: '\u0000cancelled' } })
      return { s: { ...s, view: s.heldFrom === 'draft' ? 'draft' : 'message', heldFrom: undefined, hearing: false, note: '\u0000cancelled' }, fx }
  }
}

// The card for the current view, in the wearer's language. Words are short on
// purpose: people read the first two words of a line (NN/g), and the wearer is mid-meeting.
export function card(s: State, lang = 'en'): Card {
  const c = cardOf(s, lang)
  const note = s.note === '\u0000notHeard' ? words(lang).notHeard : s.note === '\u0000nothingToReply' ? words(lang).nothingToReply : s.note === '\u0000noMore' ? words(lang).noMore : s.note === '\u0000laterOnline' ? words(lang).laterOnline : s.note === '\u0000firstPart' ? words(lang).firstPart : s.note === '\u0000nothingEarlier' ? words(lang).nothingEarlier : s.note === '\u0000cancelled' ? words(lang).cancelled : s.note === '\u0000notSent' ? words(lang).notSent : s.note
  // On a message, a note keeps the sender's name in front of it.
  const who = c.kind === 'message' ? current(s)?.from : undefined
  return note ? { ...c, hint: who ? `${who} · ${note}` : note } : c
}

function cardOf(s: State, lang: string): Card {
  const w = words(lang)
  const msg = current(s)
  const net = !s.online ? (s.queued ? `${w.noSignal} · ${w.waiting(s.queued)}` : w.noSignal) : ''
  switch (s.view) {
    case 'pair': return { kind: 'status', text: w.pair, hint: w.checkAgain }
    case 'empty': {
      const t = s.checkedAt ? ` · ${w.checkedTime(new Date(s.checkedAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }))}` : ''
      const back = (s.skippedMsgs?.length ? ` · ${w.showSkipped(s.skippedMsgs.length)}` : '') + (s.mutedMsgs?.length ? ` · ${w.mutedCount(s.mutedMsgs.length)}` : '')
      return { kind: 'status', text: net || (s.queued ? w.waiting(s.queued) : w.empty + t), hint: (s.online ? w.checkNow : w.tryAgain) + back }
    }
    // Hands-free listens with nothing held: the hint names the words that act, not "let go".
    case 'listen': return { kind: 'status', text: w.listening, hint: s.auto ? w.autoHint : w.done }
    case 'thinking': return { kind: 'status', text: s.hearing ? w.hearing : s.heard ? `“${s.heard}”` : w.writing, hint: w.writingHint }
    // While the reply is held, the hint offers undo first; once it went, where the wearer goes next.
    // While it is held, the card shows the words going out (nothing goes unseen, a spoken one included), undo beside them.
    case 'sent': {
      const out = msg && s.drafts[msg.id]
      if (!s.sendResult && typeof out === 'object') return { kind: 'status', text: fit(out.gloss ?? out.text), hint: `${w.sending} ${w.undo}` }
      return { kind: 'status', text: s.sendResult === 'sent' ? w.sent : s.sendResult === 'saved' ? w.saved : w.sending, hint: !s.sendResult ? `${w.undo} · ${s.queue.length > 1 ? w.nextSoon : w.lastOne}` : s.queue.length > 1 ? w.nextSoon : w.lastOne }
    }
    case 'skipped': return { kind: 'status', text: w.skipped, hint: s.queue.length > 1 ? w.nextSoon : w.lastOne }
  }
  if (!msg) return { kind: 'status', text: w.empty, hint: w.checkNow }
  const progress: [number, number] = [s.at + 1, s.queue.length]
  if (s.view === 'draft') {
    const d = s.drafts[msg.id]
    if (typeof d !== 'object') return { kind: 'status', text: s.online ? w.noReply : `${w.noSignal} · ${w.noReply}`, hint: s.online ? w.speakReply : w.offlineHint }
    // A reply in a language the wearer does not read is shown by its meaning, with
    // the language named; the reply itself goes out in the sender's language.
    const x = d as Draft & { lang?: string; langName?: string }
    const name = langName(x.lang, lang) ?? x.langName
    // A reply written by the AI says so on the glasses (EU AI Act, Article 50).
    // With alternatives, which one is on screen ("2/3"), and the hint says a swipe shows another.
    const pos = d.alts && d.alts.length > 1 ? ` ${(d.pick ?? 0) + 1}/${d.alts.length}` : ''
    const ai = d.by === 'ai' ? ` · AI draft${pos}` : pos ? ` · ${pos.trim()}` : ''
    const base = s.online ? (pos ? w.draftHintAlts : w.draftHint) : pos ? `${w.noSignal} · ${w.draftHintAlts}` : w.draftOffline
    const hint = d.gloss && name ? `${w.inLang(name)} ${base}` : base
    // One line of what they wrote, so the reply is read against it without going back.
    // Their own words (or the translation), never an AI summary, after their name.
    const said = (msg.translated ?? msg.text).replace(/\s+/g, ' ').trim()
    const cut = [...said].length > 40 ? `${[...said].slice(0, 39).join('').trimEnd()}…` : said
    // The whole top line stays within 12 words: who first, then as much of what they wrote as fits.
    const pre = `↩ ${msg.from}${ai}:`
    const line = fit(cut, Math.max(1, MAX_WORDS - countWords(pre)))
    return { kind: 'draft', head: `${pre} ${line}`, text: fit(d.gloss ?? d.text), hint, progress }
  }
  // A long message starts with one sentence saying what it wants, then the full text.
  const brief = (msg as Msg & { brief?: string }).brief
  const body = msg.translated ?? msg.text
  const left = s.queue.length - s.at - 1
  // The sender's name is in the hint row of every page, so the text gets the whole line. A message shown in
  // translation says so beside the name: those words are an AI's, not the sender's own.
  const from = msg.translated ? `${msg.from} · AI translation` : brief ? `${msg.from} · AI summary` : msg.from
  // A long message opens with the AI's one line of what it wants, then the full text; the line break sets it apart.
  return { kind: 'message', text: brief ? `${brief}\n${body}` : body, hint: (net ? `${from} · ${w.noSignal} · ${w.offlineHint}` : `${from} · ${msg.noReply ? 'tap: done · up: earlier part' : w.msgHint}`) + (left > 0 ? ` · ${w.more(left)}` : ''), progress }
}
