import type { Project } from '../model'
export { newRequest } from './drafts'

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const
export type Method = typeof methods[number]
export type Pair = { name: string; value: string; enabled: boolean }
export type HttpProfile = {
  id: string
  baseUrl: string
  headers: { name: string; enabled: boolean }[]
  hasToken: boolean
}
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
  inheritProfile?: boolean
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
export type DisplayResponse = HttpResponse & { concealed: boolean; echoes?: string[] | null }

type Context = Pick<Project, 'id' | 'name' | 'env' | 'variables' | 'httpProfiles'>
const tokens = /\$\{([^{}]*)\}|\{\{([^{}]*)\}\}/g
const encoder = new TextEncoder()
const urlLimit = 16 * 1024
const headerLimit = 64 * 1024
const bodyLimit = 1024 * 1024
const credentialScanLimit = 192
const urlError = '请输入 HTTP(S) 地址或以单个 / 开头的路径，移除用户信息、空白、反斜杠和片段。'
const baseError = 'Base URL 需为完整的 HTTP(S) 地址，可含路径前缀，不能含查询、凭证、变量或片段。'
const variableError = '变量不存在或格式不正确，请检查当前环境和模板。'
const secretError = '检测到明文凭证。请改用 ${env.TOKEN} 等环境变量再保存，或仅发送本次请求。'
const reserved = /^(?:host|connection|content-length|transfer-encoding|upgrade|keep-alive|te|trailer|expect)$|^proxy-/i
const sensitive = /auth(?:orization)?|passw(?:ord|d)|token|secret|cookie|session|signature|credential|(?:api|access|private|client)[-_]?key|(?:^|[-_])(?:key|sig|pwd)(?:$|[-_])|密码|口令|密钥/i
const reference = /^(?:(?:bearer|basic|token)\s+)?(?:\$\{\s*env[.:][A-Za-z_]\w*\s*\}|\{\{\s*env[.:][A-Za-z_]\w*\s*\}\})$/i

export class RequestError extends Error {}
export const emptyPair = (): Pair => ({ name: '', value: '', enabled: true })
export const acceptsBody = (method: Method) => method !== 'GET' && method !== 'HEAD'

export function duplicateRequest(draft: SavedRequest, id: string): SavedRequest {
  return {
    ...draft, id, name: draft.name.trim() ? `${draft.name.trim().slice(0, 95)}（副本）` : '',
    query: draft.query.map(pair => ({ ...pair })), headers: draft.headers.map(pair => ({ ...pair })),
  }
}

export function containsCredential(name: string, value: string) {
  return !!value.trim() && sensitive.test(name) && !reference.test(value.trim())
}

export function secretAssignment(text: string) {
  if (/(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{8,}|eyJ[\w-]+\.[\w-]+\.|-----BEGIN [^-\n]*PRIVATE KEY|:\/\/[^/\s?#]+@/i.test(text)) return true
  const masked = text.replace(/\$\{\s*env[.:][A-Za-z_]\w*\s*\}|\{\{\s*env[.:][A-Za-z_]\w*\s*\}\}/g, '\0')
  if (/\b(?:bearer|basic)\s+(?!\s|\0(?:[\s"',;&}]|$))\S/i.test(masked)) return true
  for (const match of masked.matchAll(/(?:^|[?&;,\s{"'])([\w.-]{1,80})["']?\s*[:=]\s*["']?([^"'&\s,;}]*)/g)) {
    if (sensitive.test(match[1]) && match[2] && match[2] !== '\0' && !/^(?:basic|bearer)$/i.test(match[2])) return true
  }
  return false
}

function hasKnownSecret(text: string, project?: Context) {
  if (!project) return false
  return Object.values(project.variables).some(variables =>
    Object.entries(variables ?? {}).some(([key, value]) =>
      sensitive.test(key) && value.length >= 4 && text.includes(value)))
}

function responseSecrets(project: Context | undefined, fields: [string, string][]) {
  const values = new Set<string>()
  for (const [name, value] of fields) {
    if (!sensitive.test(name)) continue
    if (value) values.add(value)
    const secret = value.replace(/^(?:basic|bearer|token|apikey)\s+/i, '')
    if (secret) values.add(secret)
  }
  for (const variables of Object.values(project?.variables ?? {})) {
    for (const [key, value] of Object.entries(variables ?? {})) {
      if (sensitive.test(key) && value.length >= 4) values.add(value)
    }
  }
  return values
}

function scanResponse(text: string, secrets: Set<string>) {
  const echoes = new Set<string>()
  for (const value of secrets) if (text.includes(value)) echoes.add(value)
  const escaped = /\\(?:u[\da-fA-F]{4}|["\\/bfnrt])/g
  if (!text.includes('\\')) return { concealed: !!echoes.size || secretAssignment(text), echoes: [...echoes] }
  if (text.length > 512 * 1024 && secrets.size) return { concealed: true, echoes: null }
  if (!secrets.size) {
    const plain = text.replace(/\\u([\da-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    return { concealed: secretAssignment(text) || secretAssignment(plain), echoes: [] }
  }
  const offsets = new Uint32Array(text.length + 1)
  let removed = 0
  const plain = text.replace(escaped, (literal, index) => {
    removed += literal.length - 1
    offsets[index + literal.length - removed] = removed
    return JSON.parse(`"${literal}"`)
  })
  if (removed) {
    for (let index = 1; index <= plain.length; index++) offsets[index] ||= offsets[index - 1]
    let matches = 0
    for (const value of secrets) {
      for (let start = plain.indexOf(value); start >= 0; start = plain.indexOf(value, start + 1)) {
        if (++matches > 16384) return { concealed: true, echoes: null }
        const end = start + value.length
        if (offsets[start] !== offsets[end]) echoes.add(text.slice(start + offsets[start], end + offsets[end]))
        if (echoes.size > 512) return { concealed: true, echoes: null }
      }
    }
  }
  return { concealed: !!echoes.size || secretAssignment(text) || secretAssignment(plain), echoes: [...echoes] }
}

export function protectResponse(text: string, project: Context | undefined, fields: [string, string][]) {
  return scanResponse(text, responseSecrets(project, fields)).concealed
}

export function displayResponse(response: HttpResponse, project: Context | undefined, request: ReturnType<typeof prepareRequest>): DisplayResponse {
  const fields: [string, string][] = []
  const collect = (name: string, value: unknown) => {
    if (fields.length <= credentialScanLimit && typeof value === 'string' && value && sensitive.test(name)) fields.push([name, value])
    return value
  }
  for (const [name, value] of request.headers) collect(name, value)
  for (const [name, value] of new URL(request.url).searchParams) collect(name, value)
  if (request.body) {
    if (/^\s*(?:\[|\{)/.test(request.body)) {
      try { JSON.parse(request.body, collect) } catch {}
    } else if (request.body.includes('=')) {
      for (const [name, value] of new URLSearchParams(request.body)) collect(name, value)
    }
  }
  const secrets = responseSecrets(project, fields)
  const exceeded = fields.length > credentialScanLimit || secrets.size > 512
  const headers = response.headers.map(([name, value]): [string, string] =>
    [name, sensitive.test(name) || exceeded || scanResponse(value, secrets).concealed ? '••••••' : value])
  const protection = exceeded ? { concealed: true, echoes: null } : scanResponse(response.body, secrets)
  return { ...response, headers, ...protection }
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
  return url
}

function profileBase(raw: string) {
  if (raw.length > urlLimit || /[?{}]/.test(raw) || secretAssignment(raw)) throw new RequestError(baseError)
  try { return validateUrl(raw) } catch { throw new RequestError(baseError) }
}

export function baseOrigin(raw: string) {
  try { return profileBase(raw).origin } catch { return '' }
}

function target(raw: string, profile?: HttpProfile) {
  const relative = raw.startsWith('/')
  if (raw.startsWith('//')) throw new RequestError(urlError)
  const base = profile && profileBase(profile.baseUrl)
  if (relative && !base) throw new RequestError('使用相对地址前，请先在当前环境设置 Base URL。')
  const url = relative && base ? base.href.replace(/\/+$/, '') + raw : raw
  const parsed = validateUrl(url)
  if (relative && base && !parsed.pathname.startsWith(base.pathname.replace(/\/+$/, '') + '/')) {
    throw new RequestError('相对地址不能跳出 Base URL 的路径前缀。')
  }
  return { url, sameOrigin: parsed.origin === base?.origin }
}

export function requestScope(raw: string, project: Context) {
  const profile = project.httpProfiles?.[project.env]
  if (!profile) return 'none'
  if (!raw) return 'empty'
  try {
    return target(expand(raw, project, urlLimit, 'url'), profile).sameOrigin ? 'same' : 'cross'
  } catch { return 'invalid' }
}

function cleanPairs(pairs: Pair[]) {
  return pairs.filter(pair => pair.name.trim()).map(({ name, value, enabled }) => ({ name: name.trim(), value, enabled }))
}

export function savedTemplate(draft: SavedRequest, project: Context): SavedRequest {
  validateFields(draft)
  const name = draft.name.trim()
  if (!name || name.length > 100) throw new RequestError('请填写请求名称，最多 100 个字符。')
  target(draft.url.replace(tokens, (_, _dollar, _braces, offset) => offset === 0 ? 'https://localhost' : '1'),
    project.httpProfiles?.[project.env])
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
  return {
    id: draft.id, name, method: draft.method, url: draft.url, query, headers, bodyType, body, timeoutMs: draft.timeoutMs,
    ...(draft.inheritProfile === false && { inheritProfile: false }),
  }
}

function resolve(key: string, project?: Context) {
  if (!project) throw new RequestError('临时请求无法引用项目或环境变量，请填写实际值。')
  if (key === 'env' || key === 'env.name') return project.env
  if (key === 'project.name') return project.name
  if (key === 'project.id') return project.id
  const variable = /^env[.:]([A-Za-z_]\w*)$/.exec(key)?.[1]
  const values = project.variables[project.env]
  if (!variable || !values || !Object.hasOwn(values, variable)) throw new RequestError(variableError)
  return values[variable]
}

function expand(text: string, project: Context | undefined, limit: number, mode: 'url' | 'json' | 'text' = 'text') {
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

function validateHeader(name: string, value: string, seen: Set<string>) {
  const key = name.toLowerCase()
  if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(name) || /[\x00-\x08\x0a-\x1f\x7f]/.test(value)) {
    throw new RequestError(describeFailure('invalidHeader'))
  }
  if (reserved.test(key) || seen.has(key)) throw new RequestError(describeFailure('reservedHeader'))
  seen.add(key)
}

type ProfileForm = {
  baseUrl: string
  headers: (Pair & { originalName?: string })[]
  token: string
  forgetToken: boolean
}

export function prepareProfile(project: Context, form: ProfileForm) {
  const previous = project.httpProfiles?.[project.env]
  const base = profileBase(form.baseUrl)
  if (hasKnownSecret(form.baseUrl, project)) throw new RequestError(baseError)
  const reuse = previous && baseOrigin(previous.baseUrl) === base.origin ? previous : undefined
  const raw = form.token.replace(/^Bearer +/i, '')
  if (!form.forgetToken && (/[^\x21-\x7e]/.test(raw) || (form.token && !raw))) {
    throw new RequestError('请输入不含空白的 ASCII 裸 Token。')
  }
  if (previous?.hasToken && !reuse && !form.forgetToken && !raw) {
    throw new RequestError('Base URL 已跨源，请重新输入 Token 或选择忘记。')
  }
  const token = form.forgetToken ? '' : raw || (reuse ? null : '')
  const hasToken = token === null ? reuse?.hasToken : !!token
  const seen = new Set<string>()
  if (hasToken) seen.add('authorization')
  let bytes = hasToken ? encoder.encode(`Authorization: Bearer ${token ?? ''}\r\n`).length : 0
  if (form.headers.length + seen.size > 96) throw new RequestError(describeFailure('headerLimit'))
  const headers = form.headers.map(row => {
    const name = row.name.trim()
    if (hasToken && name.toLowerCase() === 'authorization') {
      throw new RequestError('Bearer Token 与公共 Authorization 只能选一项。（reservedHeader）')
    }
    validateHeader(name, row.value, seen)
    const keep = name === row.originalName && reuse?.headers.some(header => header.name === name)
    if (row.value.includes('••••••') || (!keep && !row.value)) {
      throw new RequestError('新增、改名或跨源的公共请求头需重新填写值，或移除该行。')
    }
    bytes += name.length + encoder.encode(row.value).length + 4
    return { name, enabled: row.enabled, value: row.value || null }
  })
  if (bytes > headerLimit) throw new RequestError(describeFailure('headerLimit'))
  return { projectId: project.id, environment: project.env, previousId: reuse?.id ?? null, baseUrl: form.baseUrl, headers, token }
}

export function prepareRequest(draft: SavedRequest, project: Context | undefined, id: string) {
  validateFields(draft)
  const profile = project?.httpProfiles?.[project.env]
  const address = expand(draft.url, project, urlLimit, 'url')
  if (!project && !/^https?:\/\//i.test(address)) throw new RequestError('临时请求需要完整的 HTTP 或 HTTPS 地址。')
  const query = new URLSearchParams()
  for (const pair of cleanPairs(draft.query)) {
    if (pair.enabled) query.append(pair.name, expand(pair.value, project, urlLimit))
  }
  const separator = address.includes('?') ? /[?&]$/.test(address) ? '' : '&' : '?'
  const { url, sameOrigin } = target(query.size ? address + separator + query.toString() : address, profile)
  const headers: [string, string][] = []
  const seen = new Set<string>()
  for (const pair of cleanPairs(draft.headers)) {
    if (!pair.enabled) continue
    const value = expand(pair.value, project, headerLimit)
    validateHeader(pair.name, value, seen)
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
  return {
    id, projectId: project?.id ?? null, environment: project?.env ?? 'Local', method: draft.method, url, headers, body, timeoutMs: draft.timeoutMs,
    ...(sameOrigin && profile && draft.inheritProfile !== false && { profileId: profile.id }),
  }
}

const failures: Record<string, string> = {
  invalidId: '请求标识无效。', busy: '已有请求在处理中，请稍后再试。', cancelled: '请求已取消。',
  expired: '确认已过期，请重新发送。', invalidUrl: urlError, invalidMethod: '不支持该请求方法。',
  invalidTimeout: '超时应为 100 到 120000 毫秒。', invalidBody: 'GET 和 HEAD 不支持请求体。',
  invalidHeader: '请求头名称无效或值含控制字符。', reservedHeader: '请移除重复或由传输层管理的请求头。',
  headerLimit: '请求头超过 96 行或 64 KiB。', bodyLimit: '请求体超过 1 MiB。',
  responseLimit: '响应超过 4 MiB，已停止读取。', responseHeaders: '响应头超过 96 行或 64 KiB。',
  timeout: '请求超时。检查服务响应时间或调整超时设置。', connect: '连接失败，请检查主机、端口和服务是否可用。', read: '读取响应失败，请检查网络和服务日志。',
  tls: 'TLS 握手失败，请检查证书信任链、有效期和主机名。', dns: 'DNS 解析失败，请检查域名、网络和 DNS 设置。',
  profileMissing: '找不到当前环境凭证，请清除配置并重新录入 Base URL 和凭证。',
  profileScope: '配置与当前项目、环境或目标源不符，请检查 Base URL。',
  profileInvalid: '环境配置无效，请检查 Base URL、公共请求头和 Token。',
  profileStorage: '无法读写本机凭证，请检查系统账户和存储权限。',
  transport: 'HTTP 传输失败。', client: '无法初始化 HTTP 客户端。',
}

export function describeFailure(error: unknown) {
  if (error instanceof RequestError) return error.message
  if (typeof error === 'string' && Object.hasOwn(failures, error)) return `${failures[error]}（${error}）`
  return '请求未完成，请检查桌面应用与请求设置。'
}
