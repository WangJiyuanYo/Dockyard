import type { Project } from '../model'

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const
export type Method = typeof methods[number]
export type Pair = { name: string; value: string; enabled: boolean }
export type SavedRequest = {
  id: string
  name: string
  method: Method
  url: string
  query: Pair[]
  headers: Pair[]
  bodyType: 'none' | 'text' | 'json'
  body: string
  timeoutMs: number
}

export type HttpResponse = {
  status: number
  reason: string
  elapsedMs: number
  size: number
  headers: [string, string][]
  body: string
  lossy: boolean
}

type Context = Pick<Project, 'id' | 'name' | 'env' | 'variables'>
const tokens = /\$\{([^{}]*)\}|\{\{([^{}]*)\}\}/g
const encoder = new TextEncoder()
const urlLimit = 16 * 1024
const headerLimit = 64 * 1024
const bodyLimit = 1024 * 1024
const urlError = '请输入完整的 HTTP 或 HTTPS 地址，移除用户信息、空白、反斜杠和片段。'
const variableError = '变量不存在或格式不正确，请检查当前环境和模板。'
const secretError = '检测到明文凭证。请改用 ${env.TOKEN} 等环境变量再保存，或仅发送本次请求。'
const reserved = /^(?:host|connection|content-length|transfer-encoding|upgrade|keep-alive|te|trailer|expect)$|^proxy-/i
const sensitive = /auth(?:orization)?|passw(?:ord|d)|token|secret|cookie|session|signature|credential|(?:api|access|private|client)[-_]?key|(?:^|[-_])(?:key|sig|pwd)(?:$|[-_])|密码|口令|密钥/i
const reference = /^(?:(?:bearer|basic|token)\s+)?(?:\$\{\s*env[.:][A-Za-z_]\w*\s*\}|\{\{\s*env[.:][A-Za-z_]\w*\s*\}\})$/i

export class RequestError extends Error {}
export const emptyPair = (): Pair => ({ name: '', value: '', enabled: true })
export const acceptsBody = (method: Method) => method !== 'GET' && method !== 'HEAD'

export function newRequest(id: string, url = ''): SavedRequest {
  return { id, name: '', method: 'GET', url, query: [], headers: [], body: '', bodyType: 'none', timeoutMs: 15_000 }
}

export function containsCredential(name: string, value: string) {
  return !!value.trim() && sensitive.test(name) && !reference.test(value.trim())
}

function secretAssignment(text: string) {
  if (/(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{8,}|eyJ[\w-]+\.[\w-]+\.|-----BEGIN [^-\n]*PRIVATE KEY|:\/\/[^/\s?#]+@/i.test(text)) return true
  const masked = text.replace(/\$\{\s*env[.:][A-Za-z_]\w*\s*\}|\{\{\s*env[.:][A-Za-z_]\w*\s*\}\}/g, '\0')
  if (/\b(?:bearer|basic)\s+(?!\s|\0(?:[\s"',;&}]|$))\S/i.test(masked)) return true
  for (const match of masked.matchAll(/(?:^|[?&;,\s{"'])([\w.-]{1,80})["']?\s*[:=]\s*["']?([^"'&\s,;}]*)/g)) {
    if (sensitive.test(match[1]) && match[2] && match[2] !== '\0' && !/^(?:basic|bearer)$/i.test(match[2])) return true
  }
  return false
}

function hasKnownSecret(text: string, project: Context) {
  return Object.values(project.variables).some(variables =>
    Object.entries(variables ?? {}).some(([key, value]) =>
      sensitive.test(key) && value.length >= 4 && text.includes(value)))
}

export function protectResponse(text: string, project: Context, headers: [string, string][]) {
  return secretAssignment(text) || hasKnownSecret(text, project) || headers.some(([name, value]) => {
    const secret = value.replace(/^(?:basic|bearer|token)\s+/i, '')
    return sensitive.test(name) && !!secret && text.includes(secret)
  })
}

function validateFields(draft: SavedRequest) {
  if (!methods.includes(draft.method)) throw new RequestError('不支持该请求方法。')
  if (!Number.isInteger(draft.timeoutMs) || draft.timeoutMs < 100 || draft.timeoutMs > 120_000) {
    throw new RequestError('超时应为 100 到 120000 之间的整数毫秒。')
  }
  if (draft.query.length > 96 || draft.headers.length > 96) throw new RequestError('参数和请求头各限 96 行。')
  if (draft.url.length > urlLimit || encoder.encode(draft.body).length > bodyLimit) throw new RequestError('地址或请求体过大。')
  for (const pair of [...draft.query, ...draft.headers]) {
    if (pair.value && !pair.name.trim()) throw new RequestError('请为每一行填写名称，或移除空行。')
  }
  if (acceptsBody(draft.method) && draft.bodyType === 'json') validateJson(draft.body)
}

function validateJson(body: string) {
  try { JSON.parse(body) } catch { throw new RequestError('JSON 语法有误。请将变量放在 JSON 字符串的双引号内。') }
}

function validateUrl(raw: string) {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(raw)?.[1]
  if (!authority || authority.includes('@') || /[\\#\s\p{Cc}]/u.test(raw) || raw.length > urlLimit) throw new RequestError(urlError)
  let url: URL
  try { url = new URL(raw) } catch { throw new RequestError(urlError) }
  if (url.username || url.password || url.href.length > urlLimit) throw new RequestError(urlError)
}

function cleanPairs(pairs: Pair[]) {
  return pairs.filter(pair => pair.name.trim()).map(({ name, value, enabled }) => ({ name: name.trim(), value, enabled }))
}

export function savedTemplate(draft: SavedRequest, project: Context): SavedRequest {
  validateFields(draft)
  const name = draft.name.trim()
  if (!name || name.length > 100) throw new RequestError('请填写请求名称，最多 100 个字符。')
  validateUrl(draft.url.replace(tokens, (_, _dollar, _braces, offset) => offset === 0 ? 'https://localhost' : '1'))
  const query = cleanPairs(draft.query)
  const headers = cleanPairs(draft.headers)
  const bodyType = acceptsBody(draft.method) ? draft.bodyType : 'none'
  const body = bodyType === 'none' ? '' : draft.body
  const inline = new URLSearchParams(draft.url.split('?').slice(1).join('?'))
  const fields = [...query, ...headers]
  const text = [name, draft.url, body, ...fields.flatMap(pair => [pair.name, pair.value])].join('\n')
  if (fields.some(pair => containsCredential(pair.name, pair.value))
    || [...inline].some(([key, value]) => containsCredential(key, value))
    || secretAssignment(text) || hasKnownSecret(text.replace(tokens, ''), project)) {
    throw new RequestError(secretError)
  }
  return { id: draft.id, name, method: draft.method, url: draft.url, query, headers, bodyType, body, timeoutMs: draft.timeoutMs }
}

function resolve(key: string, project: Context) {
  if (key === 'env' || key === 'env.name') return project.env
  if (key === 'project.name') return project.name
  if (key === 'project.id') return project.id
  const variable = /^env[.:]([A-Za-z_]\w*)$/.exec(key)?.[1]
  const values = project.variables[project.env]
  if (!variable || !values || !Object.hasOwn(values, variable)) throw new RequestError(variableError)
  return values[variable]
}

function expand(text: string, project: Context, limit: number, mode: 'url' | 'json' | 'text' = 'text') {
  if (text.length > limit || text.includes('••••••')) throw new RequestError('字段过长或包含脱敏占位符。')
  const query = mode === 'url' ? text.indexOf('?') : -1
  let size = 0
  const result = text.replace(tokens, (_, dollar, braces, offset) => {
    const value = resolve((dollar ?? braces).trim(), project)
    size += value.length
    if (size > limit) throw new RequestError('替换结果过大，请减少重复变量。')
    if (mode === 'json') return JSON.stringify(value).slice(1, -1)
    return query >= 0 && offset > query ? encodeURIComponent(value) : value
  })
  if (/\$\{|\{\{\s*env[.:]/.test(text.replace(tokens, ''))) throw new RequestError(variableError)
  if (encoder.encode(result).length > limit) throw new RequestError('替换后的字段过长。')
  return result
}

export function prepareRequest(draft: SavedRequest, project: Context, id: string) {
  validateFields(draft)
  let url = expand(draft.url, project, urlLimit, 'url')
  const query = new URLSearchParams()
  for (const pair of cleanPairs(draft.query)) {
    if (pair.enabled) query.append(pair.name, expand(pair.value, project, urlLimit))
  }
  if (query.size) url += (url.includes('?') ? /[?&]$/.test(url) ? '' : '&' : '?') + query.toString()
  validateUrl(url)
  const headers: [string, string][] = []
  const seen = new Set<string>()
  for (const pair of cleanPairs(draft.headers)) {
    if (!pair.enabled) continue
    const key = pair.name.toLowerCase()
    const value = expand(pair.value, project, headerLimit)
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(key) || /[\x00-\x08\x0a-\x1f\x7f]/.test(value)) {
      throw new RequestError('请求头名称无效或值含控制字符。')
    }
    if (reserved.test(key) || seen.has(key)) throw new RequestError('请移除重复或由传输层管理的请求头。')
    seen.add(key)
    headers.push([pair.name, value])
  }
  let body: string | null = null
  if (acceptsBody(draft.method) && draft.bodyType !== 'none') {
    body = expand(draft.body, project, bodyLimit, draft.bodyType)
    if (draft.bodyType === 'json') validateJson(body)
    if (!seen.has('content-type')) {
      headers.push(['Content-Type', draft.bodyType === 'json' ? 'application/json' : 'text/plain; charset=utf-8'])
    }
  }
  return { id, environment: project.env, method: draft.method, url, headers, body, timeoutMs: draft.timeoutMs }
}

const failures: Record<string, string> = {
  invalidId: '请求标识无效。', busy: '已有请求在处理中，请稍后再试。', cancelled: '请求已取消。',
  expired: '确认已过期，请重新发送。', invalidUrl: urlError, invalidMethod: '不支持该请求方法。',
  invalidTimeout: '超时应为 100 到 120000 毫秒。', invalidBody: 'GET 和 HEAD 不支持请求体。',
  invalidHeader: '请求头无效。', reservedHeader: '请移除重复或由传输层管理的请求头。',
  headerLimit: '请求头超过 96 行或 64 KiB。', bodyLimit: '请求体超过 1 MiB。',
  responseLimit: '响应超过 4 MiB，已停止读取。', responseHeaders: '响应头超过 96 行或 64 KiB。',
  timeout: '请求超时。', connect: '连接失败，请检查地址、网络和站点证书。', read: '读取响应失败。',
  transport: 'HTTP 传输失败。', client: '无法初始化 HTTP 客户端。',
}

export function describeFailure(error: unknown) {
  if (error instanceof RequestError) return error.message
  if (typeof error === 'string' && Object.hasOwn(failures, error)) return failures[error]
  return '请求未完成，请检查桌面应用与请求设置。'
}
