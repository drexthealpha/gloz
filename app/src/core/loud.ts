// Was anything said? True when any tenth of a second (16 kHz, 16-bit mono) is speech-loud, so a short phrase
// inside a long hold still counts; silence and room hum do not.
export const LOUD_RMS = 250
const WINDOW = 1600

export function loud(parts: Uint8Array[]): boolean {
  let sum = 0, n = 0
  for (const p of parts) {
    const v = new DataView(p.buffer, p.byteOffset, p.byteLength)
    for (let i = 0; i + 1 < p.length; i += 2) {
      const x = v.getInt16(i, true)
      sum += x * x
      if (++n === WINDOW) { if (Math.sqrt(sum / n) > LOUD_RMS) return true; sum = 0; n = 0 }
    }
  }
  return n > 0 && Math.sqrt(sum / n) > LOUD_RMS
}
