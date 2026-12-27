export type TimeUnit = 's' | 'ms'

export function parseTimestamp(raw: string, unit: TimeUnit) {
  const value = raw.trim()
  if (!(unit === 'ms' ? /^-?\d+$/ : /^-?\d+(\.\d{1,3})?$/).test(value)) return null
  const time = Math.round(Number(value) * (unit === 's' ? 1000 : 1))
  return Number.isNaN(new Date(time).getTime()) ? null : time
}

export function dateInput(time: number, utc: boolean) {
  const date = new Date(time)
  const adjusted = new Date(time - (utc ? 0 : date.getTimezoneOffset() * 60000))
  return adjusted.toISOString().slice(0, -1)
}

export function uuidBatch(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error('生成数量需为 1 至 1000 的整数')
  return Array.from({ length: count }, () => crypto.randomUUID())
}
