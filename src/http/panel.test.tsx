import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { newProject } from '../model'
import HttpClient, { requestShortcut } from './index'
import { clearDrafts, draftsFor, forgetDraft, rememberDraft } from './drafts'
import { newRequest, type HttpResponse } from './model'
import ResponsePanel, { responseView, selectFields } from './ResponsePanel'
import { createJsonQuery } from '../toolbox/jsonPath'
import { diagnose } from './diagnostics'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))

const project = newProject({ name: '演示', path: 'D:/demo', git: null, stack: [], scripts: [] })
project.variables.Local = { TOKEN: 'sensitive-value' }
project.requests = [{ ...newRequest('saved', 'https://example.test/?token=${env.TOKEN}'), name: '已保存' }]
const result: HttpResponse = {
  status: 200, reason: 'OK', size: 30, elapsedMs: 5, lossy: false,
  body: '{"id":9007199254740993}', headers: [['x-part', 'one'], ['x-part', 'two']],
}

describe('HTTP 面板', () => {
  it('无项目时呈现可发送的临时请求，不显示模板和环境设置', () => {
    const html = renderToStaticMarkup(<HttpClient />)
    expect(html).toContain('HTTP 调试器')
    expect(html).toContain('临时请求')
    for (const name of ['method', 'url', 'query-name-0', 'send', 'response']) {
      expect(html).toContain(`data-testid="http-${name}"`)
    }
    for (const name of ['saved', 'save', 'name', 'duplicate', 'delete', 'profile-toggle']) {
      expect(html).not.toContain(`data-testid="http-${name}"`)
    }
    expect(html).not.toContain('Ctrl+S')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('临时模式只保留最近一份内存草稿，不带入项目', () => {
    const temporary = newRequest('temporary', 'https://example.test/temporary')
    rememberDraft('', newRequest('previous'))
    rememberDraft('', temporary)
    try {
      expect(draftsFor('')).toEqual([temporary])
      expect(renderToStaticMarkup(<HttpClient />)).toContain(temporary.url)
      expect(renderToStaticMarkup(<HttpClient project={project} />)).not.toContain(temporary.url)
      expect(draftsFor(project.id)).toHaveLength(0)
    } finally {
      clearDrafts('')
    }
  })

  it('仅预填本机 GET 或指定的命名模板，初始渲染不调用 Tauri', () => {
    const local = renderToStaticMarkup(<HttpClient project={project} initialUrl="http://127.0.0.1:8123/check" />)
    expect(local).toContain('value="http://127.0.0.1:8123/check"')
    for (const name of ['method', 'url', 'name', 'saved', 'save', 'send', 'query-name-0', 'response']) {
      expect(local).toContain(`data-testid="http-${name}"`)
    }
    const saved = renderToStaticMarkup(<HttpClient project={project} requestId="saved" />)
    expect(saved).toContain('value="已保存"')
    expect(saved).toContain('https://example.test/?token=${env.TOKEN}')
    expect(saved).not.toContain('sensitive-value')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('切页后按项目恢复草稿，指定地址和其他请求仍优先，清除后无残留', () => {
    const draft = { ...project.requests![0], url: 'https://example.test/draft' }
    rememberDraft(project.id, draft)
    try {
      expect(renderToStaticMarkup(<HttpClient project={project} />)).toContain('value="https://example.test/draft"')
      expect(renderToStaticMarkup(<HttpClient project={{ ...project, id: 'other' }} />)).not.toContain('/draft')
      const opened = renderToStaticMarkup(<HttpClient project={project} requestId="saved" />)
      expect(opened).toContain('value="https://example.test/?token=${env.TOKEN}"')
      expect(opened).toContain('value="draft:0"')
      expect(renderToStaticMarkup(<HttpClient project={project} initialUrl="http://localhost" />)).toContain('value="http://localhost"')
      expect(project.requests).toHaveLength(1)
      expect(invoke).not.toHaveBeenCalled()
    } finally {
      forgetDraft(project.id, draft)
    }
    expect(draftsFor(project.id)).toEqual([])
  })

  it('JSON 格式化保留大整数，原文和重复响应头可独立复制', () => {
    expect(responseView(result, 'pretty').text).toBe('{\n  "id": 9007199254740993\n}')
    expect(responseView(result, 'raw').text).toBe(result.body)
    expect(responseView(result, 'headers').text).toBe('x-part: one\nx-part: two')
    expect(responseView({ ...result, body: 'not json' }, 'pretty').text).toBe('not json')
  })

  it('响应内容以纯文本展示，隐藏状态不输出正文', () => {
    const unsafe = { ...result, body: '<img src="https://example.test/x">' }
    const markup = renderToStaticMarkup(<ResponsePanel result={{ ...unsafe, concealed: false }} busy={false} />)
    expect(markup).toContain('&lt;img')
    expect(markup).not.toContain('<img')
    const hidden = renderToStaticMarkup(<ResponsePanel result={{ ...unsafe, concealed: true }} busy={false} />)
    expect(hidden).toContain('http-reveal')
    expect(hidden).toMatch(/aria-label="脱敏预览当前视图"[^>]*disabled/)
    expect(hidden).not.toContain('http-filter')
    expect(hidden).not.toContain('example.test')
  })

  it('仅可见且可格式化的 JSON 能筛选，路径错误不能复制上次结果', () => {
    const render = (body: string, size: number) => renderToStaticMarkup(<ResponsePanel
      result={{ ...result, body, size, concealed: false }} busy={false} />)
    expect(render(result.body, 30)).toContain('http-filter')
    expect(render(result.body, 524289)).not.toContain('http-filter')
    expect(render('not json', 8)).not.toContain('http-filter')
    const query = createJsonQuery(result.body)
    expect(selectFields(query, '$.id')).toMatchObject({ text: '9007199254740993', hint: '匹配 1 项' })
    expect(selectFields(query, '$.missing')).toMatchObject({ text: '', failed: true })
  })

  it('按当前环境显示继承状态，不展开地址变量或显示其他环境的配置', () => {
    const profile = { id: 'local', baseUrl: 'https://example.test/v1', headers: [], hasToken: true }
    const configured = { ...project, httpProfiles: { Local: profile, Dev: { ...profile, baseUrl: 'https://other.test' } } }
    const same = renderToStaticMarkup(<HttpClient project={configured} requestId="saved" />)
    expect(same).toContain('已保存 Token')
    expect(same).toContain('data-testid="http-duplicate"')
    expect(same).toContain('data-testid="http-profile-toggle"')
    expect(same).toMatch(/data-testid="http-inherit"[^>]*checked/)
    expect(same).not.toMatch(/sensitive-value|other\.test/)
    const cross = renderToStaticMarkup(<HttpClient project={configured} initialUrl="https://elsewhere.test" />)
    expect(cross).toContain('跨源请求，不继承')
    expect(cross).toMatch(/data-testid="http-inherit"[^>]*disabled/)
    expect(cross).not.toMatch(/data-testid="http-inherit"[^>]*checked/)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('快捷键只响应未被拦截且不在输入法组合中的 Ctrl+S 和 Ctrl+Enter', () => {
    const event = { key: 's', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false }
    expect(requestShortcut(event)).toBe('save')
    expect(requestShortcut({ ...event, key: 'Enter' })).toBe('send')
    for (const change of [{ ctrlKey: false }, { shiftKey: true }, { altKey: true }, { metaKey: true },
      { isComposing: true }, { defaultPrevented: true }, { key: 'k' }]) {
      expect(requestShortcut({ ...event, ...change })).toBeUndefined()
    }
  })

  it('401 显示固定诊断、业务错误码及响应头追踪 ID，兼容嵌套错误和正文追踪字段', () => {
    const denied = {
      ...result, status: 401, reason: 'Unauthorized', concealed: false,
      body: '{"code":"AUTH_EXPIRED","message":"登录状态已失效"}', headers: [['X-Request-Id', 'qa-trace-937']] as [string, string][],
    }
    const markup = renderToStaticMarkup(<ResponsePanel result={denied} busy={false} />)
    expect(markup).toContain('data-testid="http-diagnosis"')
    expect(markup).toContain('身份验证失败')
    expect(markup).toContain('登录状态已失效')
    expect(markup).toContain('data-testid="http-trace">qa-trace-937')
    expect(diagnose(denied)).toMatchObject({ code: 'AUTH_EXPIRED', message: '登录状态已失效', trace: 'qa-trace-937' })
    expect(diagnose({ ...denied, headers: [], body: '{"error":{"code":422,"detail":"参数错误","trace_id":"abc-123"}}' }))
      .toMatchObject({ code: '422', message: '参数错误', trace: 'abc-123' })
    expect(diagnose({ ...denied, status: 429, body: 'not json' }).hint).toContain('Retry-After')
  })

  it('隐藏、过大或解码损坏的正文不提取诊断，危险追踪 ID 与敏感消息也不回显', () => {
    const error = {
      ...result, status: 403, concealed: false, body: '{"message":"private-value","traceId":"private-id"}',
      headers: [['X-Trace-Id', 'https://example.test/?token=private']] as [string, string][],
    }
    for (const changed of [{ concealed: true }, { size: 512 * 1024 + 1 }, { lossy: true }]) {
      expect(JSON.stringify(diagnose({ ...error, ...changed }))).not.toContain('private')
    }
    const hidden = renderToStaticMarkup(<ResponsePanel result={{ ...error, concealed: true }} busy={false} />)
    expect(hidden).not.toContain('private')
    expect(hidden).toContain('http-reveal')
    expect(JSON.stringify(diagnose({ ...error, body: '{"message":"Bearer private","requestId":"token=private"}' })))
      .not.toContain('private')
  })
})
