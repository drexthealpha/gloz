// The meeting card: 10 minutes before the next Google Calendar meeting, who and when, with "On my way."
// drafted, to send in the chat where that person last wrote to the wearer. "move it to 4pm" moves it (server/move.mjs).
import { fit, countWords, MAX_WORDS } from '../app/src/core/fit.ts'
export const LEAD_MS = 10 * 60000

// The next meeting that starts within the lead time, with the first other attendee's name; null if none.
// get(url) returns the parsed JSON of a Google API call made with the wearer's token.
export async function nextMeeting(get, now = Date.now()) {
  const q = new URLSearchParams({ timeMin: new Date(now).toISOString(), timeMax: new Date(now + LEAD_MS + 30000).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '5' })
  const j = await get(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`)
  for (const e of j.items || []) {
    const at = Date.parse(e.start?.dateTime || '')
    if (!at || at < now) continue
    const other = (e.attendees || []).find(a => !a.self && !a.resource)
    // Who: the first other guest; with no guest list, the name after "with" in the title ("Call with Sam").
    const named = String(e.summary || '').match(/\bwith\s+(\p{L}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)?)/u)?.[1] || ''
    const who = other ? (other.displayName || String(other.email || '').split('@')[0]) : named
    // A short brief: the first line of the event's own description, a few words at most.
    const line = String(e.description || '').replace(/<[^>]*>/g, '\n').split(/[\r\n]+/).map(x => x.trim()).find(Boolean) || ''
    const brief = [...line].length > 60 ? [...line].slice(0, 59).join('') + '…' : line
    if (who) return { id: e.id, title: e.summary || '', at, who, brief }
  }
  return null
}

// The chat where this person last wrote, from the senders Gloz has seen: a first name or full name matches.
export function lastChatOf(who, seen) {
  const want = who.toLowerCase().trim(), first = want.split(/\s+/)[0]
  let best = null
  for (const [name, c] of seen) {
    const n = name.toLowerCase()
    if ((n === want || n.split(/\s+/)[0] === first) && (!best || c.at > best.at)) best = c
  }
  return best
}

// The same name test, for a sender name from a chat service.
export function sameName(name, who) {
  const a = String(name || '').toLowerCase().trim(), b = String(who || '').toLowerCase().trim()
  return !!a && !!b && (a === b || a.split(/\s+/)[0] === b.split(/\s+/)[0])
}

// "15:00", in the server's clock, as the card shows it.
export const clock = at => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

// The card as a message: from the person, in the app they wrote from, with the reply drafted.
// The brief has up to three sources: the event's own first line, what that person last wrote (read again from the
// chat service for this card), and the subject of their latest mail (Gmail, when connected). Shown, never stored or
// sent to the AI. The whole line stays within 12 words.
export function meetingMsg(ev, chat, mail) {
  const app = chat.source[0].toUpperCase() + chat.source.slice(1)
  // The card's line already starts with who; a title that only repeats the name ("Call with Sam") is left out, so the
  // brief and what they last wrote fit on the one line.
  const title = ev.title && !sameName(String(ev.title).match(/\bwith\s+(.+)$/i)?.[1] || '', ev.who) ? ev.title : ''
  const head = `${title ? `${title}, ` : ''}${clock(ev.at)}${ev.brief ? ` · ${ev.brief}` : ''}`
  const said = String(chat.last || '').replace(/\s+/g, ' ').trim()
  const subject = String(mail?.subject || '').replace(/\s+/g, ' ').trim()
  let text = head
  // The mail subject first (short, and the third source), then what they last wrote, each fitted to the room left.
  if (subject && MAX_WORDS - countWords(text) - 2 > 0) text = `${text} · mail: ${fit(subject, Math.min(4, MAX_WORDS - countWords(text) - 2))}`
  if (said && MAX_WORDS - countWords(text) - 2 > 0) text = `${text} · last: ${fit(said, MAX_WORDS - countWords(text) - 2)}`
  return {
    id: `meet:${ev.id}`, source: chat.source, chat: chat.chat, from: `${ev.who} · ${app}`,
    text, at: Date.now(), ref: chat.ref, meeting: true,
    pre: { text: 'On my way.', by: 'default' },
  }
}
