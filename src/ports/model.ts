export type Protocol = 'TCP' | 'UDP'
export type Family = 'IPv4' | 'IPv6'
export type Port = {
  protocol: Protocol
  address: string
  port: number
  pid: number
  process: string | null
  identity: { created: string; taskId: string | null } | null
}

export function family(row: Port): Family {
  return row.address.includes(':') ? 'IPv6' : 'IPv4'
}

export function endpoint(row: Port) {
  const host = family(row) === 'IPv6' ? `[${row.address}]` : row.address
  return `${host}:${row.port}`
}

export function httpUrl(row: Port) {
  if (row.protocol !== 'TCP' || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535) return
  const address = row.address === '0.0.0.0' ? '127.0.0.1' : row.address === '::' ? '::1' : row.address
  if (!(address.includes(':') ? /^[\da-f:.]+$/i : /^(?:\d{1,3}\.){3}\d{1,3}$/).test(address)) return
  const url = `http://${endpoint({ ...row, address })}/`
  try { new URL(url); return url } catch { return }
}

export function rowKey(row: Port) {
  return `${row.protocol}/${endpoint(row)}/${row.pid}/${row.identity?.created ?? ''}/${row.identity?.taskId ?? ''}`
}

export function managed(row: Port): row is Port & { identity: { created: string; taskId: string } } {
  return Boolean(row.identity?.taskId && row.identity.created && row.pid > 4 && row.process)
}

export function externalTarget({ protocol, address, port, pid, process, identity }: Port) {
  if (identity?.taskId !== null || !/^[1-9]\d{0,19}$/.test(identity.created)
    || !Number.isInteger(pid) || pid <= 4 || pid > 4294967295 || !process
    || !Number.isInteger(port) || port < 1 || port > 65535 || !address) return null
  return { protocol, address, port, pid, process, created: identity.created }
}

export function sameOwner(original: Port, current: Port) {
  return managed(original) && managed(current)
    && current.pid === original.pid && current.process === original.process
    && current.protocol === original.protocol && current.port === original.port && current.address === original.address
    && current.identity.taskId === original.identity.taskId && current.identity.created === original.identity.created
}

export function processLabel(row: Port) {
  return row.process?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�') || '未知进程'
}

export function stopPrompt(row: Port) {
  return `确认停止占用 ${row.protocol} ${endpoint(row)} 的受管任务？\n\n进程  ${processLabel(row)} · PID ${row.pid}\n任务  ${row.identity?.taskId}\n\n将强制停止整个任务及其全部子进程，其他端口也会受影响，未保存的数据可能丢失。`
}

export function findPorts(rows: Port[], query: string, protocol: Protocol | '', version: Family | '') {
  const text = query.trim().toLowerCase()
  const field = text.match(/^(port|pid|name)\s*:\s*(.*)$/)
  const value = field ? field[2] : text
  const numeric = /^\d+$/.test(value)
  const number = numeric ? Number(value) : NaN
  const key = field?.[1] ?? (numeric ? 'number' : 'text')
  const port = number >= 1 && number <= 65535 && (key === 'port' || key === 'number') ? number : null
  const error = key === 'port' && !port ? '请输入 1–65535 之间的端口号'
    : key === 'pid' && (!numeric || number > 4294967295) ? '请输入有效的 PID'
    : key === 'name' && !value ? '请输入进程名' : ''
  const filtered = error ? [] : rows.filter(row => {
    if ((protocol && row.protocol !== protocol) || (version && family(row) !== version)) return false
    if (key === 'number') return row.port === number || row.pid === number
    if (key === 'pid') return row.pid === number
    if (key === 'port') return row.port === number
    const matches = row.process?.toLowerCase().includes(value)
    if (key === 'name') return matches
    return !value || matches || endpoint(row).toLowerCase().includes(value)
  })
  const owners = port ? rows.filter(row => row.port === port) : []
  const tcp = owners.filter(row => row.protocol === 'TCP').length
  const udp = owners.length - tcp
  return { filtered, port, tcp, udp, error }
}
