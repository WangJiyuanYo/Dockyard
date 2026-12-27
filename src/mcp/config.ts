import type { McpContext, Server } from './model'

export type Json = Record<string, unknown>
export const pretty = (value: unknown) => JSON.stringify(value, null, 2)
export const uid = () => crypto.randomUUID()
export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function newServer(transport: Server['transport'] = 'stdio'): Server {
  return {
    id: uid(), name: '', transport, command: '', args: [], cwd: '', env: {},
    url: '', headers: {}, timeout: 30, enabled: true, autoReconnect: false, tags: [],
  }
}

export function parseObject(text: string): Json {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('JSON 格式错误，请检查引号、逗号和括号') }
  if (!isObject(value)) throw new Error('请使用 JSON 对象，如 {}')
  return value
}

function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new Error(`${label}必须是字符串数组`)
  return value
}

function dictionary(value: unknown) {
  if (!isObject(value) || Object.entries(value).some(([key, item]) => !key.trim() || typeof item !== 'string')) {
    throw new Error('环境变量和请求头必须是字符串键值对')
  }
  return value as Record<string, string>
}

export function checkServer(server: Server): Server {
  if (!server.name.trim() || server.name.length > 80) throw new Error('请输入 1–80 个字符的服务名')
  if (!Number.isInteger(server.timeout) || server.timeout < 1 || server.timeout > 300) throw new Error('超时须为 1–300 的整数秒')
  if (server.transport === 'stdio') {
    if (!server.command.trim()) throw new Error('请填写可执行程序')
    strings(server.args, '参数')
    dictionary(server.env)
    if (typeof server.cwd !== 'string') throw new Error('工作目录应为文本')
  } else {
    if (!/^https?:\/\//i.test(server.url)) throw new Error('请填写完整的 HTTP 或 HTTPS 地址')
    if (!server.url.includes('{{') && !server.url.includes('${')) validateUrl(server.url)
    dictionary(server.headers)
  }
  return { ...server, name: server.name.trim() }
}

function validateUrl(value: string) {
  let address: URL
  try { address = new URL(value) } catch { throw new Error('服务地址格式错误') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname)
  if (address.username || address.password || address.hash || address.search ||
    !(address.protocol === 'https:' || (local && address.protocol === 'http:'))) {
    throw new Error('仅允许 HTTPS 或本机回环 HTTP。请将凭证移至请求头，移除查询串和片段')
  }
  return address.href
}

export function importServers(text: string): Server[] {
  const root = parseObject(text)
  const source = root.mcpServers ?? root.servers
  if (!isObject(source) && !Array.isArray(source)) throw new Error('需要 mcpServers 对象或 servers 数组')
  const entries = Object.entries(source)
  if (!entries.length || entries.length > 100) throw new Error('一次可导入 1–100 个服务')
  return entries.map(([name, raw]) => {
    if (!isObject(raw)) throw new Error('服务配置必须是对象')
    const mode = raw.type ?? raw.transport ?? (raw.url ? 'http' : 'stdio')
    if (!['stdio', 'http', 'streamable-http', 'streamableHttp'].includes(String(mode))) throw new Error('仅支持 stdio 和 Streamable HTTP')
    const server = newServer(mode === 'stdio' ? 'stdio' : 'http')
    server.name = Array.isArray(source) ? String(raw.name ?? '') : name
    server.enabled = false
    server.timeout = Number(raw.timeout ?? 30)
    server.tags = strings(raw.tags ?? [], '标签')
    if (server.transport === 'http') {
      if (typeof raw.url !== 'string') throw new Error('服务缺少地址')
      server.url = raw.url
      server.headers = dictionary(raw.headers ?? {})
    } else {
      if (typeof raw.command !== 'string') throw new Error('服务缺少启动程序')
      server.command = raw.command
      server.args = strings(raw.args ?? [], '参数')
      server.env = dictionary(raw.env ?? {})
      server.cwd = String(raw.cwd ?? '')
    }
    return checkServer(server)
  })
}

const sensitive = /passw(?:or)?d|passwd|secret|token|bearer|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id/i
const placeholder = /^(?:\{\{[^{}]+\}\}|\$\{[^{}]+\})$/
export const mask = '••••••'

export function safeInput(value: unknown, key = ''): unknown {
  if (typeof value === 'string' && placeholder.test(value)) return value
  if (sensitive.test(key)) return mask
  if (Array.isArray(value)) return value.map(item => safeInput(item))
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, safeInput(item, field)]))
  if (typeof value === 'string' && (/bearer\s|[?&][^=]+=|:\/\/[^/]*@|[A-Za-z0-9_-]{32}/i.test(value) ||
    (sensitive.test(value) && /[=:]/.test(value)))) return mask
  return value
}

export function exportServers(servers: Server[]) {
  const hide = (values: Record<string, string>) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, placeholder.test(value) ? value : mask]))
  return pretty({ mcpServers: Object.fromEntries(servers.map(server => {
    const common = { type: server.transport, timeout: server.timeout, tags: server.tags }
    return [server.name, server.transport === 'http'
      ? { ...common, url: server.url, headers: hide(server.headers) }
      : {
          ...common, command: server.command, cwd: server.cwd, env: hide(server.env),
          args: server.args.map((arg, index) => sensitive.test(server.args[index - 1] ?? '') || sensitive.test(arg) && arg.includes('=') ? mask : safeInput(arg)),
        }]
  })) })
}

export function interpolate(text: string, context: McpContext) {
  const builtins: Record<string, string> = {
    project: context.name, projectName: context.name, projectPath: context.path,
    'project.name': context.name, 'project.path': context.path, 'project.id': context.projectId,
    path: context.path, workspaceFolder: context.path, branch: context.branch, 'git.branch': context.branch,
    commit: context.commit, 'git.commit': context.commit, env: context.env, 'env.name': context.env, environment: context.env,
  }
  if (text.includes(mask)) throw new Error('包含脱敏占位符，请重新填写对应字段')
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}|\$\{([^{}]+)\}/g, (_, braces, dollar) => {
    const key = (braces ?? dollar).trim()
    if (!key) throw new Error('变量名不能为空')
    const field = key.replace(/^(?:env|vars?|variable)[.:]/, '')
    if (Object.hasOwn(builtins, key) && builtins[key]) return builtins[key]
    if (Object.hasOwn(context.vars, field)) return context.vars[field]
    throw new Error(`缺少变量 ${key}，请检查项目及当前环境`)
  })
}

export function resolveInput(input: unknown, context: McpContext): unknown {
  if (typeof input === 'string') return interpolate(input, context)
  if (Array.isArray(input)) return input.map(item => resolveInput(item, context))
  if (isObject(input)) return Object.fromEntries(Object.entries(input).map(([field, item]) => [field, resolveInput(item, context)]))
  return input
}

export function endpoint(server: Server, context: McpContext) {
  if (!server.enabled) throw new Error('服务已停用，请先检查配置并启用')
  const expand = (text: string) => interpolate(text, context)
  const transport = server.transport
  if (transport === 'stdio') {
    return { transport, command: expand(server.command), args: server.args.map(expand), cwd: expand(server.cwd), env: resolveInput(server.env, context) }
  }
  return { transport, url: validateUrl(expand(server.url)), headers: resolveInput(server.headers, context) }
}

export function describeError(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
