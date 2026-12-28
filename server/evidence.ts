const FORBIDDEN = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/

function norm(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function grounded(message: string, quote: string): boolean {
  if (FORBIDDEN.test(message) || FORBIDDEN.test(quote)) return false
  const q = norm(quote)
  const len = [...q].length
  if (len < 2 || len > 160) return false
  return norm(message).includes(q)
}
