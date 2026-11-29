// The daily digest: the Telegram channels and communities the wearer follows, one line each: how many new posts and
// the start of the newest. No AI and nothing stored: the posts are read from Telegram when the card is made.
import { fit } from '../app/src/core/fit.ts'

export const DIGEST_HOUR = 8   // server time; GLOZ_DIGEST_HOUR changes it

// groups: [{ name, posts: [newest first] }]. Each line is at most 12 words.
export function digestLines(groups) {
  return groups.filter(g => g.posts.length).slice(0, 5).map(g => {
    const newest = String(g.posts[0]).replace(/\s+/g, ' ').trim()
    return fit(`${g.name}: ${g.posts.length} new · ${newest}`)
  })
}

export function digestMsg(groups, day, at = Date.now()) {
  const lines = digestLines(groups)
  if (!lines.length) return null
  return { id: `digest:${day}`, source: 'telegram-account', chat: 'Telegram digest', from: 'Telegram digest', text: lines.join('\n'), at, ref: {}, noReply: true }
}

// Is a digest due: once a day, from the digest hour on.
export function digestDue(now, last, hour = DIGEST_HOUR) {
  const d = new Date(now)
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return d.getHours() >= hour && last !== day ? day : null
}
