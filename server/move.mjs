// Move a meeting by voice: "move it to 4pm" on the meeting card moves that Google Calendar event to 4pm the same day,
// keeping its length. The time is read from the words; the date and time zone are the event's own.

// The hour and minute in the words ("4pm", "4:30 pm", "16:00", "half four" is not understood), or null.
export function timeIn(words) {
  const m = String(words || '').match(/\b(?:to|at|for)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=\W|$)/i)
  if (!m || !/\b(move|push|shift|change|make)\b/i.test(words)) return null
  let h = Number(m[1]); const min = Number(m[2] || 0); const ap = (m[3] || '').toLowerCase().replace(/\./g, '')
  if (h > 23 || min > 59) return null
  if (ap === 'pm' && h < 12) h += 12
  if (ap === 'am' && h === 12) h = 0
  // No am or pm: 1 to 7 is the afternoon (a working day), 8 to 12 and 13 to 23 are as said.
  if (!ap && h >= 1 && h <= 7) h += 12
  return { h, min }
}

const pad = n => String(n).padStart(2, '0')

// The event's new start and end, from its own start and end ("2026-11-29T10:39:00+01:00"), or null when the words
// hold no time.
export function moved(words, start, end) {
  const t = timeIn(words)
  const s = String(start || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/)
  if (!t || !s) return null
  const length = Date.parse(end) - Date.parse(start)
  const newStart = `${s[1]}T${pad(t.h)}:${pad(t.min)}:00${s[4]}`
  const at = Date.parse(newStart)
  // The end keeps the event's length, written in the same zone.
  const off = s[4] === 'Z' ? 0 : (s[4][0] === '-' ? -1 : 1) * (Number(s[4].slice(1, 3)) * 60 + Number(s[4].slice(4, 6)))
  const e = new Date(at + length + off * 60000)
  const newEnd = `${e.getUTCFullYear()}-${pad(e.getUTCMonth() + 1)}-${pad(e.getUTCDate())}T${pad(e.getUTCHours())}:${pad(e.getUTCMinutes())}:00${s[4]}`
  return { start: newStart, end: newEnd, label: `${pad(t.h)}:${pad(t.min)}` }
}
