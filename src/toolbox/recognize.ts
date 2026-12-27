import { base64, urlCodec } from './encoding'
import type { TimeUnit } from './generate'

export type Target =
  | { id: 'json' | 'yaml' | 'json-path' | 'hash' }
  | { id: 'timestamp'; unit: TimeUnit }
  | { id: 'base64' | 'url'; decode: boolean; alternate: boolean }

export type Transfer = Target & { text: string }

function isJson(text: string) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function detectBase64(text: string): Target | undefined {
  const compact = text.replace(/\s/g, '')
  const alternate = /[-_]/.test(compact)
  if (!/^[\w+/-]+={0,2}$/.test(compact) || (alternate && /[+/]/.test(compact))) return
  try {
    const decoded = base64(compact, true, alternate)
    if (!decoded.trim() || /[\p{Cc}]/u.test(decoded.replace(/[\t\r\n]/g, ''))) return
    const encoded = base64(decoded, false, alternate)
    if (encoded.replace(/=+$/, '') !== compact.replace(/=+$/, '')) return
    return { id: 'base64', decode: true, alternate }
  } catch {
    return
  }
}

export function recognize(text: string): Target[] {
  const value = text.trim()
  if (!value) return []
  if (/^-?\d{13}$/.test(value)) return [{ id: 'timestamp', unit: 'ms' }]
  if (/^-?\d{10}(\.\d{1,3})?$/.test(value)) return [{ id: 'timestamp', unit: 's' }]
  if (isJson(text)) return [{ id: 'json' }, { id: 'yaml' }, { id: 'json-path' }]
  const whole = /^[a-z][\w+.-]*:\/\//i.test(value)
  if (/%[\da-f]{2}/i.test(value)) {
    try {
      const alternate = whole && urlCodec(text, true, true) !== text
      if (!alternate) urlCodec(text, true)
      return [{ id: 'url', decode: true, alternate }]
    } catch {
      return []
    }
  }
  if (whole) return [{ id: 'url', decode: false, alternate: true }]
  const candidate = detectBase64(value)
  return candidate ? [candidate] : []
}

export const textTools: Target[] = [
  { id: 'base64', decode: false, alternate: false },
  { id: 'url', decode: false, alternate: false },
  { id: 'hash' },
]
