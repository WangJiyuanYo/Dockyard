import { describe, expect, it } from 'vitest'
import {
  describeFailure, displayResponse, duplicateRequest, emptyPair, newRequest, prepareRequest, protectResponse, requestScope, savedTemplate,
  type Method, type SavedRequest,
} from './model'

const project = {
  id: 'sample', name: '示例', env: 'Local' as const,
  variables: {
    Local: {
      BASE: 'http://127.0.0.1:9988', TOKEN: 'sensitive-value', TERM: '安 & B+#',
      NOTE: 'a"b\nc\\d', LITERAL: '${env.TOKEN}', BAD: 'text\r\nHost: other',
    },
    Production: { TOKEN: 'another-value' },
  },
}
const pair = (name: string, value: string, enabled = true) => ({ name, value, enabled })
const request = (patch: Partial<SavedRequest> = {}): SavedRequest => ({
  ...newRequest('template', '${env.BASE}/demo'), name: '接口测试', ...patch,
})

describe('临时 HTTP 请求', () => {
  it('无需项目即可发送完整地址，保留查询与正文且不继承配置', () => {
    const draft = request({
      url: 'https://example.test/users', method: 'POST', inheritProfile: true,
      query: [pair('q', '安 & B+#')], bodyType: 'json', body: '{"name":"demo"}',
    })
    const sent = prepareRequest(draft, undefined, 'once')
    expect(sent).toMatchObject({
      projectId: null, environment: 'Local', method: 'POST', body: draft.body,
      headers: [['Content-Type', 'application/json']],
    })
    expect(new URL(sent.url).searchParams.get('q')).toBe('安 & B+#')
    expect(sent).not.toHaveProperty('profileId')
    expect(sent).not.toHaveProperty('variables')
  })

  it('拒绝相对路径和项目、环境变量', () => {
    const url = 'http://127.0.0.1:8080/health'
    const send = (patch: Partial<SavedRequest>) => prepareRequest(request({ url, ...patch }), undefined, 'once')
    expect(() => send({ url: '/health' })).toThrow(/完整/)
    expect(() => send({ url: `${url}/\${project.name}` })).toThrow(/变量/)
    expect(() => send({ headers: [pair('Authorization', 'Bearer ${env.TOKEN}')] })).toThrow(/变量/)
    expect(() => send({ query: [pair('env', '{{env.name}}')] })).toThrow(/变量/)
  })

  it('默认隐藏临时请求中手工填写的凭据回显', () => {
    const sent = prepareRequest(request({
      url: 'https://example.test/', headers: [pair('Authorization', 'Bearer once-only')],
    }), undefined, 'once')
    const shown = displayResponse({
      status: 200, reason: 'OK', size: 9, elapsedMs: 10, lossy: false,
      headers: [['X-Echo', 'once-only'], ['X-Other', 'public']], body: 'once-only',
    }, undefined, sent)
    expect(shown.concealed).toBe(true)
    expect(shown.headers).toEqual([['X-Echo', '••••••'], ['X-Other', 'public']])
    expect(shown.echoes).toEqual(['once-only'])
  })

  it('脱敏仅使用响应中实际回显的值，保留 JSON 转义写法', () => {
    const sent = prepareRequest(request({
      url: 'https://example.test/?token=query-value',
      headers: [pair('Authorization', 'ApiKey header-value'), pair('X-Secret', 'unused-value')],
    }), project, 'echo')
    const shown = displayResponse({
      status: 200, reason: 'OK', size: 106, elapsedMs: 1, lossy: false, headers: [],
      body: '{"note":"head\\u0065r-value","other":"query-value","actual":"another-value","also":"header-value"}',
    }, project, sent)
    expect(shown.concealed).toBe(true)
    expect(shown.echoes?.sort()).toEqual(['another-value', 'head\\u0065r-value', 'header-value', 'query-value'].sort())
  })

  it('凭据数量超限时禁止不完整的脱敏预览', () => {
    const sent = prepareRequest(request({
      url: 'https://example.test/', method: 'POST', bodyType: 'json',
      body: JSON.stringify(Array.from({ length: 193 }, (_, index) => ({ token: `v${index}` }))),
    }), undefined, 'limit')
    const shown = displayResponse({
      status: 200, reason: 'OK', size: 4, elapsedMs: 1, lossy: false, headers: [], body: 'v192',
    }, undefined, sent)
    expect(shown.concealed).toBe(true)
    expect(shown.echoes).toBeNull()
  })

  it('响应中的转义符、非 BMP 字符和重复值仍可准确匹配', () => {
    const sent = prepareRequest(request({
      url: 'https://example.test/', query: [pair('token', '订单/42'), pair('apiKey', '密钥"甲')],
    }), undefined, 'escaped')
    const shown = displayResponse({
      status: 200, reason: 'OK', size: 98, elapsedMs: 1, lossy: false, headers: [],
      body: String.raw`{"trace":"𠀀","a":"\u8ba2单\/42","b":"密钥\"甲","c":"订单/42"}`,
    }, undefined, sent)
    expect(shown.echoes?.sort()).toEqual(['订单/42', String.raw`\u8ba2单\/42`, String.raw`密钥\"甲`].sort())
  })
})

describe('HTTP 请求模板', () => {
  it('项目中仅保存原模板字段，发送值只包含本次使用的变量', () => {
    const template = request({
      method: 'POST', url: '${env.BASE}/demo?token=${env.TOKEN}',
      headers: [pair('Authorization', 'Bearer {{env.TOKEN}}'), emptyPair()],
      query: [pair('q', '${env.TERM}'), pair('key', '${env:TOKEN}')],
      bodyType: 'json', body: '{"token":"${env.TOKEN}","note":"${env.NOTE}"}',
    })
    const before = structuredClone(template)
    const extra = { ...template, response: { body: 'previous' }, elapsedMs: 12 }
    const saved = savedTemplate(extra, project)
    const sent = prepareRequest(saved, project, 'attempt')
    expect(template).toEqual(before)
    expect(saved).toEqual({ ...before, headers: [before.headers[0]] })
    expect(JSON.stringify(saved)).not.toContain('sensitive-value')
    expect(sent.id).toBe('attempt')
    expect(sent.environment).toBe('Local')
    expect(sent.headers).toEqual([['Authorization', 'Bearer sensitive-value'], ['Content-Type', 'application/json']])
    expect(JSON.parse(sent.body!)).toEqual({ token: 'sensitive-value', note: 'a"b\nc\\d' })
    expect(sent).not.toHaveProperty('variables')
    expect(JSON.stringify(sent)).not.toContain('another-value')
  })

  it('查询编码保留已有参数、重复值、空值和顺序，跳过停用行', () => {
    const sent = prepareRequest(request({
      url: '{{env.BASE}}/check?old=%20&q=${env.TERM}',
      query: [pair('q', 'a+b'), pair('skip', '${env.MISSING}', false), pair('q', ''), emptyPair()],
    }), project, 'get')
    expect(sent.url).toMatch(/^http:\/\/127\.0\.0\.1:9988\/check\?old=%20&/)
    expect([...new URL(sent.url).searchParams]).toEqual([['old', ' '], ['q', '安 & B+#'], ['q', 'a+b'], ['q', '']])
    expect(sent.body).toBeNull()
    expect(sent.headers).toEqual([])
  })

  it('文本只替换一轮，允许显式指定内容类型', () => {
    const sent = prepareRequest(request({
      method: 'PATCH', headers: [pair('content-TYPE', 'application/xml')],
      bodyType: 'text', body: '${env.LITERAL} ${project.name} ${project.id} {{env.name}}',
    }), project, 'patch')
    expect(sent.body).toBe('${env.TOKEN} 示例 sample Local')
    expect(sent.headers).toEqual([['content-TYPE', 'application/xml']])
  })

  it('保存可复用的跨环境模板，发送时缺失、继承或损坏的变量一律失败', () => {
    for (const token of ['${env.MISSING}', '{{env.toString}}', '${env.constructor}', '${env.KEY', '${env.}']) {
      const draft = request({ query: [pair('q', token)] })
      expect(() => savedTemplate(draft, project)).not.toThrow()
      expect(() => prepareRequest(draft, project, 'bad')).toThrow(/变量/)
    }
    const prod = prepareRequest(request({ url: 'https://example.test', headers: [pair('X-Test', '${env.TOKEN}')] }),
      { ...project, env: 'Production' }, 'prod')
    expect(prod.environment).toBe('Production')
    expect(prod.headers[0][1]).toBe('another-value')
  })

  it('GET 和 HEAD 不携带遗留请求体', () => {
    for (const method of ['GET', 'HEAD'] as Method[]) {
      const draft = request({ method, body: 'leftover', bodyType: 'json' })
      expect(prepareRequest(draft, project, 'get').body).toBeNull()
      expect(savedTemplate(draft, project).body).toBe('')
    }
  })

  it.each([
    { headers: [pair('Authorization', 'Bearer raw-value')] },
    { headers: [pair('cookie', 'session=raw-value', false)] },
    { headers: [pair('X-Api-Key', '${env.TOKEN} trailing')] },
    { query: [pair('access_token', 'raw-value')] },
    { url: 'https://example.test/?api%5Fkey=raw-value' },
    { name: 'Bearer raw-value' },
    { name: 'another-value' },
    { method: 'POST' as const, bodyType: 'json' as const, body: '{"nested":{"secret":"raw-value"}}' },
    { method: 'POST' as const, bodyType: 'text' as const, body: 'user=test&password=raw-value' },
  ])('阻止明显凭证明文写入模板 %#', patch => {
    expect(() => savedTemplate(request(patch), project)).toThrow(/明文凭证/)
  })

  it('敏感头允许单次发送，响应回显凭证默认隐藏', () => {
    const sent = prepareRequest(request({ headers: [pair('Authorization', 'Bearer one-off')] }), project, 'once')
    expect(protectResponse('echo one-off', project, sent.headers)).toBe(true)
    expect(protectResponse('echo sensitive-value', project, [])).toBe(true)
    expect(protectResponse('{"access_token":"server-value"}', project, [])).toBe(true)
    expect(protectResponse('{"ok":true}', project, [])).toBe(false)
  })
})

describe('HTTP 输入和诊断', () => {
  it.each(['file:///etc/hosts', 'ws://localhost', 'https://user@localhost', 'http://@localhost', 'http:///localhost',
    '/relative', 'https://host/#private', 'https://host\\@elsewhere', 'https://host/\nsecret'])('拒绝无效地址 %#', url => {
    expect(() => prepareRequest(request({ url }), project, 'bad')).toThrow(/地址/)
    expect(() => savedTemplate(request({ url }), project)).toThrow(/地址/)
  })

  it('展开变量后重新验证地址与请求头', () => {
    const context = { ...project, variables: { Local: { BASE: 'file:///C:/outside' } } }
    expect(() => prepareRequest(request(), context, 'bad')).toThrow(/地址/)
    for (const headers of [
      [pair('X-Test', '${env.BAD}')], [pair('Host', 'localhost')], [pair('x-ap', '1'), pair('X-Ap', '2')],
      [pair('Proxy-Authorization', 'x')], [pair('Bad Header', 'x')], [pair('Transfer-Encoding', 'chunked')],
    ]) {
      expect(() => prepareRequest(request({ headers }), project, 'bad')).toThrow(/请求头/)
    }
  })

  it('拦截无效 JSON、越界超时、超长 UTF-8 请求体和替换膨胀', () => {
    const post = request({ method: 'POST', bodyType: 'json', body: '{"bad":${env.TOKEN}}' })
    expect(() => prepareRequest(post, project, 'bad')).toThrow(/JSON/)
    for (const timeoutMs of [0, 1.5, NaN, 120001]) {
      expect(() => prepareRequest(request({ timeoutMs }), project, 'bad')).toThrow(/毫秒/)
    }
    expect(() => prepareRequest({ ...post, bodyType: 'text', body: '测'.repeat(350_000) }, project, 'bad')).toThrow(/过大/)
    const context = { ...project, variables: { Local: { BIG: 'a'.repeat(8193) } } }
    expect(() => prepareRequest(request({ url: 'https://a/${env.BIG}${env.BIG}' }), context, 'bad')).toThrow(/过大/)
  })

  it('忽略未识别的原生错误文本和反序列化详情', () => {
    for (const error of [new Error('hidden'), 'https://localhost/?token=hidden', { message: 'hidden' }, 'constructor']) {
      expect(describeFailure(error)).not.toContain('hidden')
      expect(typeof describeFailure(error)).toBe('string')
    }
    expect(describeFailure('timeout')).toContain('超时')
    for (const code of ['tls', 'dns', 'profileMissing', 'profileScope', 'profileInvalid', 'profileStorage']) {
      expect(describeFailure(code)).toContain(code)
      expect(describeFailure(`${code}: hidden`)).not.toContain('hidden')
    }
  })
})

describe('按项目和环境复用 HTTP 请求', () => {
  const local = {
    id: 'local-profile', baseUrl: 'https://api.test/root/v1/', hasToken: true,
    headers: [{ name: 'X-Tenant', enabled: true }],
  }
  const context = { ...project, httpProfiles: { Local: local, Production: { ...local, id: 'prod', baseUrl: 'https://api.prod/v2' } } }

  it('相对地址按当前环境拼接前缀，保留原模板、查询顺序和请求自带的头', () => {
    const draft = request({ url: '/api/${env.name}?first=${env.TERM}', query: [pair('a', 'b')], headers: [pair('x-tenant', 'override')] })
    expect(savedTemplate(draft, context)).toEqual(draft)
    const sent = prepareRequest(draft, context, 'attempt')
    expect(sent.url).toBe(`https://api.test/root/v1/api/Local?first=${encodeURIComponent(project.variables.Local.TERM)}&a=b`)
    expect(sent).toMatchObject({ projectId: project.id, profileId: local.id, headers: [['x-tenant', 'override']] })
    expect(sent).not.toHaveProperty('httpProfiles')
    const prod = prepareRequest({ ...draft, url: '/api' }, { ...context, env: 'Production' }, 'other')
    expect(prod).toMatchObject({ url: 'https://api.prod/v2/api?a=b', environment: 'Production', profileId: 'prod' })
  })

  it('绝对地址按展开后的协议、主机及有效端口决定继承，无配置仍可发送', () => {
    for (const url of ['https://API.test:443/outside', '/api']) {
      expect(requestScope(url, context)).toBe('same')
      expect(prepareRequest(request({ url }), context, 'same').profileId).toBe(local.id)
    }
    for (const url of ['http://api.test', 'https://api.test:444', 'https://api.test.attacker.test/', '${env.BASE}/api']) {
      expect(requestScope(url, context)).toBe('cross')
      expect(prepareRequest(request({ url }), context, 'cross')).not.toHaveProperty('profileId')
    }
    expect(prepareRequest(request(), project, 'plain')).toMatchObject({ projectId: project.id })
    expect(prepareRequest(request(), project, 'plain')).not.toHaveProperty('profileId')
  })

  it('停用继承后保存与复制均保留开关，相对路径仍使用 Base URL', () => {
    const saved = savedTemplate(request({ url: '/api', query: [pair('q', 'v')], inheritProfile: false }), context)
    const copy = duplicateRequest(saved, 'copy')
    expect(copy).toMatchObject({ id: 'copy', inheritProfile: false, url: '/api' })
    expect(copy.name).toContain('副本')
    copy.query[0].value = 'new'
    expect(saved.query[0].value).toBe('v')
    expect(prepareRequest(saved, context, 'send').url).toBe('https://api.test/root/v1/api?q=v')
    expect(prepareRequest(saved, context, 'send')).not.toHaveProperty('profileId')
    expect(prepareRequest({ ...copy, url: 'https://api.test/' }, context, 'copy')).not.toHaveProperty('profileId')
  })

  it.each(['//other.test', '/\\other.test', '/api#fragment', '/../outside', '/%2e%2e/escape', '/bad path'])(
    '拒绝歧义路径和跳出路径前缀的地址 %#', url => {
      expect(requestScope(url, context)).toBe('invalid')
      expect(() => prepareRequest(request({ url }), context, 'bad')).toThrow(/地址/)
      expect(() => savedTemplate(request({ url }), context)).toThrow(/地址/)
    })

  it('请求头、查询参数回显和敏感响应头不会进入诊断或可复制响应头', () => {
    const sent = prepareRequest(request({ url: '/api?token=one-off', headers: [pair('Authorization', 'Bearer other-credential')] }), context, 'echo')
    const result = displayResponse({
      status: 401, reason: 'Unauthorized', body: '{"message":"one-off"}', size: 21, lossy: false, elapsedMs: 3,
      headers: [['x-request-id', 'other-credential'], ['set-cookie', 'private'], ['x-safe', 'yes']],
    }, context, sent)
    expect(result.concealed).toBe(true)
    expect(result.headers).toEqual([['x-request-id', '••••••'], ['set-cookie', '••••••'], ['x-safe', 'yes']])
  })

  it.each(['{"login":{"token":"one-off"}}', 'user=demo&api_key=one-off'])('隐藏换字段名或转义后回显的请求体凭证 %#', body => {
    const sent = prepareRequest(request({ url: '/login', method: 'POST', bodyType: 'text', body }), context, 'login')
    const result = displayResponse({
      status: 400, reason: 'Bad Request', size: 36, elapsedMs: 4, lossy: false,
      body: '{"message":"one-\\u006fff"}', headers: [['X-Trace-Id', 'one-off']],
    }, context, sent)
    expect(result.concealed).toBe(true)
    expect(result.headers).toEqual([['X-Trace-Id', '••••••']])
    expect(result.echoes).toEqual(['one-\\u006fff'])
  })
})
