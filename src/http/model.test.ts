import { describe, expect, it } from 'vitest'
import {
  describeFailure, emptyPair, newRequest, prepareRequest, protectResponse, savedTemplate,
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
  })
})
