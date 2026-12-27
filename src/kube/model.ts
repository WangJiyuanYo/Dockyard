export type Paths = { executable: string; config: string }
export type Scope = { context: string; namespace: string }
export type Settings = Paths & Scope & { automatic: boolean; production?: boolean }
export type Profile = Settings & { id: string; label: string }
export type SavedKube = (Paths & Scope & { automatic?: boolean }) | { selected: string; connections: Profile[] }
export type Context = { name: string; cluster: string; namespace: string }
export type Connection = { session: string; version: string; executable: string; current: string; contexts: Context[] }
export type InstalledVersion = { version: string; executable: string; size: number }
export type VersionMatch = {
  serverVersion: string; clientVersion: string; executable: string
  source: 'selected' | 'cache' | 'download'; compatible: boolean | null; warning: string
}
export type VersionProgress = {
  stage: 'detect' | 'resolve' | 'download' | 'verify' | 'cache'
  version: string; received: number; total: number | null
}
export type RunResult = {
  ok: boolean; stdout: string; stderr: string; truncated: boolean; durationMs: number; code: number | null
}

export function resolvePaths(paths: Paths, detected?: Paths): Paths {
  return {
    executable: paths.executable.trim() || detected?.executable || '',
    config: paths.config.trim() || detected?.config || '',
  }
}

export const versionHint = '请输入 Kubernetes 1.20 或更高版本，例如 1.23、v1.23.17 或 stable。'

export function validVersion(value: string) {
  const version = value.trim()
  if (version === 'stable') return true
  const match = /^v?1\.([1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2}))?$/.exec(version)
  return !!match && Number(match[1]) >= 20
}

export function mergeVersions(recent: InstalledVersion[], cached: InstalledVersion[] = []) {
  const added = new Set(recent.map(item => item.version))
  return [...recent, ...cached.filter(item => !added.has(item.version))]
}

export const resources = [
  ['pods', 'Pods', 'pod po'],
  ['deployments', '部署', 'deployment deploy'],
  ['services', '服务', 'service svc'],
  ['events', '事件', 'event ev'],
  ['namespaces', '命名空间', 'namespace ns'],
  ['nodes', '节点', 'node no'],
  ['statefulsets', '有状态集', 'statefulset sts'],
  ['daemonsets', '守护进程集', 'daemonset ds'],
  ['replicasets', '副本集', 'replicaset rs'],
  ['jobs', '任务', 'job'],
  ['ingresses', 'Ingress', 'ingress ing'],
] as const

export function validNamespace(value: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
}

export function productionRisk(...values: (string | undefined)[]) {
  return values.some(value => value && /生产|(?:^|[^a-z])prod(?:uction)?(?:[^a-z]|$)/i.test(value))
}

export function scopeFor(context: Context, preferred = ''): Scope {
  return {
    context: context.name,
    namespace: validNamespace(preferred) ? preferred : validNamespace(context.namespace) ? context.namespace : 'default',
  }
}

export function initialScope(connection: Connection, saved?: Scope) {
  const name = saved?.context || connection.current
  const context = connection.contexts.find(item => item.name === name && item.name.trim())
  return context && scopeFor(context, saved?.context ? saved.namespace : '')
}

export function validLabel(label: string) {
  return !!label.trim() && [...label].length <= 48
    && !/[\\/\p{Cc}\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]|^[\x00-\x7f]:/u.test(label)
}

export function namespaceNames(stdout: string) {
  const names = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/)[0].replace(/^namespace\//, ''))
  return [...new Set(names.filter(validNamespace))]
}

export function filterLines(text: string, query: string) {
  const search = query.trim().toLowerCase()
  return search ? text.split(/\r?\n/).filter(line => line.toLowerCase().includes(search)).join('\n') : text
}

export function errorMessage(reason: unknown) {
  const message = reason && typeof reason === 'object' && 'message' in reason ? reason.message : reason
  return typeof message === 'string' && message.trim() ? message.trim() : '操作失败，请重试。'
}
