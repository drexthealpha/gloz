// Replies wait here until the backend confirms them, so a dropped phone link,
// a dead network or a closed app never loses a reply. Stored after every change.
export interface Pending { key: string; msgId: string; text: string; tries: number; nextAt: number; notBefore?: number }   // notBefore: held for undo until then

export interface Store { get(k: string): string | null; set(k: string, v: string): void }

export type Sender = (p: Pending) => Promise<'ok' | 'retry' | 'drop'>

const KEY = 'gloz.outbox'

export class Outbox {
  items: Pending[]
  private store: Store
  private send: Sender
  private now: () => number
  constructor(store: Store, send: Sender, now: () => number = Date.now) {
    this.store = store
    this.send = send
    this.now = now
    try { this.items = JSON.parse(store.get(KEY) || '[]') } catch { this.items = [] }
  }

  private save() { this.store.set(KEY, JSON.stringify(this.items)) }

  // The key makes a resend after a drop safe: the backend sends each key once.
  // holdMs keeps it back a few seconds, so the wearer can still undo it; the hold is stored, so a closed app keeps it.
  add(msgId: string, text: string, holdMs = 0): Pending {
    const p: Pending = { key: `${msgId}#${this.now()}`, msgId, text, tries: 0, nextAt: 0, ...(holdMs ? { notBefore: this.now() + holdMs } : {}) }
    this.items.push(p)
    this.save()
    return p
  }

  get size() { return this.items.length }

  // Undo: a reply still held is taken back and never sent. False when it already went.
  cancel(msgId: string): boolean {
    const held = this.items.filter(p => p.msgId === msgId && (p.notBefore ?? 0) > this.now())
    if (!held.length) return false
    this.items = this.items.filter(p => !held.includes(p))
    this.save()
    return true
  }

  // Hold to speak while a reply is going out: it waits for the words (at most a minute, so a crash never keeps it).
  pause(msgId: string): boolean {
    const held = this.items.filter(p => p.msgId === msgId && (p.notBefore ?? 0) > this.now())
    for (const p of held) p.notBefore = this.now() + 60000
    if (held.length) this.save()
    return held.length > 0
  }

  // The words were not "undo": the paused reply goes after holdMs.
  resume(msgId: string, holdMs = 0) {
    for (const p of this.items) if (p.msgId === msgId && (p.notBefore ?? 0) > this.now()) p.notBefore = this.now() + holdMs
    this.save()
  }

  // The link is back: every waiting reply is due now, not after its back-off.
  retryNow() { for (const p of this.items) p.nextAt = 0; this.save() }

  // Try every reply that is due. Returns how many were confirmed.
  confirmed: Pending[] = []   // replies the last flush confirmed

  // One flush at a time: a second call while one runs waits for it, so a reply is never sent twice at once.
  private running: Promise<number> | null = null
  flush(): Promise<number> {
    if (this.running) return this.running
    this.running = this.flushOnce().finally(() => { this.running = null })
    return this.running
  }

  private async flushOnce(): Promise<number> {
    let done = 0
    this.confirmed = []
    for (const p of [...this.items]) {
      if (p.nextAt > this.now() || (p.notBefore ?? 0) > this.now()) continue
      let r: 'ok' | 'retry' | 'drop'
      try { r = await this.send(p) } catch { r = 'retry' }
      if (r === 'ok' || r === 'drop') {
        this.items = this.items.filter(x => x.key !== p.key)
        if (r === 'ok') { done++; this.confirmed.push(p) }
      } else {
        p.tries++
        // 2 s, 4 s, 8 s ... capped at 60 s, so a reply goes out soon after the link is back.
        p.nextAt = this.now() + Math.min(60000, 2000 * 2 ** (p.tries - 1))
      }
      this.save()
    }
    return done
  }
}
