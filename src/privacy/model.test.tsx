import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import Privacy, { Library } from './index'
import MaskPanel from './MaskPanel'
import { MaskButton } from './MaskButton'
import { changes, errorText, fieldError, filterEntries, request, scopeFor, splitSummaries, type Entry } from './model'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))

const login: Entry = { id: 'local', favorite: false, global: false, kind: 'login', name: '订单服务', hasLink: true }
const key: Entry = { ...login, id: 'key', kind: 'key', name: 'CI 构建', hasLink: false, global: true }
const link: Entry = { ...key, id: 'link', kind: 'connection', name: '只读库', favorite: true }
const unavailable = { status: 'unavailable' } as const

describe('私密空间', () => {
  it('无项目时只用全局范围，指定项目时严格区分环境', async () => {
    expect(scopeFor()).toEqual({ projectId: null, environment: 'Local' })
    const previous = scopeFor({ id: 'past', env: 'Production' })
    expect(previous).toEqual({ projectId: 'past', environment: 'Production' })
    await expect(request(previous, 'list')).rejects.toMatch(/切换/)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('按收藏和项目优先排序，搜索包含类型、范围和名称', () => {
    const items = [key, login, link]
    expect(filterEntries(items, '', '', false)).toEqual([link, login, key])
    expect(filterEntries(items, ' ci ', '', false)).toEqual([key])
    expect(filterEntries(items, '全局', 'key', false)).toEqual([key])
    expect(filterEntries(items, '当前项目', '', false)).toEqual([login])
    expect(filterEntries(items, '连接信息', '', true)).toEqual([link])
    expect(filterEntries(items, '', 'login', true)).toEqual([])
    expect(items).toEqual([key, login, link])
  })

  it('损坏项独立提示，正常凭据仍可筛选和操作', () => {
    const rows = [key, unavailable, login]
    const { items, unavailable: count } = splitSummaries(rows)
    expect(count).toBe(1)
    expect(filterEntries(items, '', '', false)).toEqual([login, key])
    const scope = scopeFor({ id: 'project', env: 'Dev' })
    const markup = renderToStaticMarkup(<Library scope={scope} initial={rows} />)
    expect(markup).toContain('凭据暂不可用')
    expect(markup).toContain('>重试</button>')
    expect(markup).toContain(login.name)
    expect(markup).toContain(key.name)
    expect(markup).toContain('复制密码')
  })

  it('仅有不可用凭据时不显示假条目、字段或操作入口，只提供重试', () => {
    const damaged = { ...unavailable, ...key, value: 'synthetic-secret' }
    const markup = renderToStaticMarkup(<Library scope={scopeFor()} initial={[damaged, unavailable]} />)
    expect(markup).toContain('role="status"')
    expect(markup).toContain('凭据暂不可用')
    expect(markup).toContain('2 条')
    expect(markup).toContain('>重试</button>')
    expect(markup).not.toContain(damaged.name)
    expect(markup).not.toContain(damaged.value)
    expect(markup).not.toMatch(/凭据列表|还没有凭据|复制|编辑|删除|收藏凭据|加密保存/)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('留空保留已存字段，移除连接地址需明确勾选', () => {
    const form = { ...login, name: '  新名字 ', value: '', user: '', link: '' }
    const patch = changes(login, form, false)
    expect(patch).toEqual({ name: '新名字', id: 'local', global: false, favorite: false, kind: 'login' })
    expect(changes(login, form, true)).toEqual({ ...patch, link: '' })
    expect(changes(login, { ...form, user: ' next ' }, false)).toEqual({ ...patch, user: ' next ' })
  })

  it('密钥保留空白与换行，切换类型后排除账号和地址', () => {
    const value = '  第一行\n第二行  \n'
    const change = changes(undefined, { ...key, user: '残留', link: '旧地址', value }, false)
    expect(change.value).toBe(value)
    for (const field of ['user', 'link', 'hasLink']) expect(change).not.toHaveProperty(field)
  })

  it('不回显异常对象、反序列化输入和未知错误负载', () => {
    const input = crypto.randomUUID()
    for (const error of [new Error(input), `invalid argument: ${input}`, `解析失败 ${input}`, { message: input }, null]) {
      expect(errorText(error)).not.toContain(input)
    }
    expect(errorText('没有本次可还原的占位符')).toBe('没有本次可还原的占位符')
  })

  it('按 UTF-8 字节限制检查整段内容，防止粘贴后静默截断', () => {
    expect(fieldError({ ...login, user: '中'.repeat(342) })).toContain('用户名超过 1 KiB')
    expect(fieldError({ ...login, link: 'a'.repeat(8193) })).toContain('连接地址超过 8 KiB')
    expect(fieldError({ ...key, value: 'a'.repeat(65536) })).toBeUndefined()
    expect(fieldError({ ...key, value: 'a'.repeat(65537) })).toContain('密钥超过 64 KiB')
    expect(fieldError({ ...key, value: 'a\0b' })).toContain('空字符')
    expect(fieldError({ ...login, link: '' })).toBeUndefined()
  })

  it('初始界面不索取或注入任何凭据正文', () => {
    const markup = renderToStaticMarkup(<Privacy masking={false} />)
    expect(markup).toContain('正在读取本机凭据')
    expect(markup).not.toContain('复制密码')
    const read = vi.fn(() => '不应在渲染时读取')
    const button = renderToStaticMarkup(<MaskButton title="脱敏预览" disabled getText={read} />)
    expect(button).toMatch(/aria-label="脱敏预览"[^>]*disabled/)
    expect(read).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('未替换时禁止直接复制，不将不可信内容作为 HTML 解释', () => {
    const entry = { text: '<img src="x">', hits: 0, distinct: 0, session: null }
    const markup = renderToStaticMarkup(<MaskPanel scope={scopeFor()} initial={entry} />)
    expect(markup).toContain('&lt;img')
    expect(markup).not.toContain('<img')
    expect(markup).toMatch(/class="primary" disabled=""/)
    expect(markup).not.toContain('还原回复')
    expect(markup).toContain('脱敏选中内容')
  })

  it('有效映射提供还原入口和去重后的计数', () => {
    const entry = { text: '已替换', hits: 5, distinct: 2, session: crypto.randomUUID() }
    const markup = renderToStaticMarkup(<MaskPanel scope={scopeFor()} initial={entry} />)
    expect(markup).toContain('5 处已替换 · 2 个不同值')
    expect(markup).toContain('还原回复')
    expect(markup).not.toContain(entry.session)
    expect(markup).not.toMatch(/class="primary" disabled/)
  })
})
