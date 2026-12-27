export type McpContext = {
  projectId: string
  name: string
  path: string
  branch: string
  commit: string
  stack?: string[]
  changes?: number
  env: string
  vars: Record<string, string>
}

export type McpProps = {
  data: McpData
  update: (transform: (old: McpData) => McpData) => void
  context: McpContext
  openRequest: { id: string; seq: number } | null
  active: boolean
}

export type Server = {
  id: string
  name: string
  transport: 'stdio' | 'http'
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  url: string
  headers: Record<string, string>
  timeout: number
  enabled: boolean
  autoReconnect?: boolean
  tags: string[]
}

export type Kind = 'tool' | 'resource' | 'prompt' | 'template'
export type Target = { serverId: string; kind: Kind; key: string }
export type Preset = Target & {
  id: string
  name: string
  projectId: string
  input: string
  shortcut: boolean
}
export type HistoryItem = Target & {
  id: string
  projectId: string
  time: number
  duration: number
  ok: boolean
  input: string
  summary: string
}

export type McpData = {
  servers: Server[]
  bindings: Record<string, string[]>
  favorites: string[]
  templates: Preset[]
  history: HistoryItem[]
}

export const emptyMcp: McpData = {
  servers: [], bindings: {}, favorites: [], templates: [], history: [],
}

export const kindLabels: Record<Kind, string> = {
  tool: '工具', resource: '资源', prompt: '提示词', template: '资源模板',
}

export function targetId(target: Target) {
  return JSON.stringify([target.serverId, target.kind, target.key])
}

export function parseTarget(id: string): Target | undefined {
  if (!id.startsWith('[')) return
  try {
    const [serverId, kind, key] = JSON.parse(id)
    if (typeof serverId === 'string' && Object.hasOwn(kindLabels, kind) && typeof key === 'string') {
      return { serverId, kind, key }
    }
  } catch {
    return
  }
}

export function inProject(data: McpData, serverId: string, projectId: string) {
  const projects = data.bindings[serverId]
  return !projects?.length || projects.includes(projectId)
}

export function mcpEntries(data: McpData, projectId: string) {
  const servers = data.servers.filter(server => inProject(data, server.id, projectId))
  const entries = servers.map(server => ({
    id: server.id, name: server.name,
    detail: server.enabled ? (server.transport === 'stdio' ? 'stdio' : 'Streamable HTTP') : '已停用',
    favorite: data.favorites.includes(server.id),
  }))
  for (const id of data.favorites) {
    const target = parseTarget(id)
    const server = servers.find(item => item.id === target?.serverId)
    if (server && target) entries.push({
      id, name: target.kind === 'resource' || target.kind === 'template' ? kindLabels[target.kind] : target.key,
      detail: `${server.name} · ${kindLabels[target.kind]}`, favorite: true,
    })
  }
  for (const preset of data.templates) {
    if (preset.projectId !== projectId) continue
    const server = servers.find(item => item.id === preset.serverId)
    if (server && (preset.shortcut || data.favorites.includes(preset.id))) entries.push({
      id: preset.id, name: preset.name, detail: `${server.name} · ${kindLabels[preset.kind]}快捷方式`, favorite: true,
    })
  }
  return entries
}

export function mcpHistory(data: McpData, projectId: string): string[] {
  return data.history.filter(item => item.projectId === projectId).slice(0, 5).map(item =>
    `${new Date(item.time).toLocaleString('zh-CN')} · ${kindLabels[item.kind]}${item.ok ? '成功' : '失败'} · ${item.duration} ms`,
  )
}
