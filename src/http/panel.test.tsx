import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { newProject } from '../model'
import HttpClient from './index'
import { draftsFor, forgetDraft, rememberDraft } from './drafts'
import { newRequest, type HttpResponse } from './model'
import ResponsePanel, { responseView } from './ResponsePanel'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))

const project = newProject({ name: '演示', path: 'D:/demo', git: null, stack: [], scripts: [] })
project.variables.Local = { TOKEN: 'sensitive-value' }
project.requests = [{ ...newRequest('saved', 'https://example.test/?token=${env.TOKEN}'), name: '已保存' }]
const result: HttpResponse = {
  status: 200, reason: 'OK', size: 30, elapsedMs: 5, lossy: false,
  body: '{"id":9007199254740993}', headers: [['x-part', 'one'], ['x-part', 'two']],
}

describe('HTTP 面板', () => {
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
    expect(hidden).not.toContain('example.test')
  })
})
