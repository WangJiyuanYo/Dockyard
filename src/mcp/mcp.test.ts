import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReconnectPlan, unchangedServer } from './connections'
import { endpoint, exportServers, importServers, interpolate, mask, newServer, resolveInput, safeInput } from './config'
import { emptyMcp, mcpEntries, mcpHistory, parseTarget, targetId, type McpData } from './model'
import { initialInput, requestFor, schemaFor } from './schema'
import { checkInput } from './validate'

const context = { name: '工作区', projectId: 'one', path: 'D:\\代码 仓库', branch: 'feat', commit: 'abc', env: 'Dev', vars: { KEY: 'A"B' } }
const server = { ...newServer(), name: '示例', command: 'node', args: ['{{project.path}}/index.mjs'], env: { KEY: '{{env.KEY}}' } }
const target = { serverId: server.id, kind: 'tool' as const, key: 'echo / 中文' }

describe('MCP 自动重连', () => {
  afterEach(() => { vi.useRealTimers() })

  it('默认关闭，导入配置不能授予信任或开启重连', () => {
    expect(server.autoReconnect).toBe(false)
    const [entry] = importServers(JSON.stringify({ servers: [{ ...server, trusted: true, autoReconnect: true }] }))
    expect(entry.autoReconnect).toBe(false)
    expect(entry.enabled).toBe(false)
  })

  it('以 2、4、8 秒退避，每轮只允许一个待处理计时器', () => {
    vi.useFakeTimers()
    const plan = new ReconnectPlan()
    const resume = vi.fn()
    for (const [index, seconds] of [2, 4, 8].entries()) {
      expect(plan.schedule(resume)).toEqual({ attempt: index + 1, seconds })
      expect(plan.schedule(resume)).toBeUndefined()
      vi.advanceTimersByTime(seconds * 1000 - 1)
      expect(resume).toHaveBeenCalledTimes(index)
      vi.advanceTimersByTime(1)
      expect(resume).toHaveBeenCalledTimes(index + 1)
    }
    expect(plan.schedule(resume)).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('停止后旧计划无法触发或再次排队', () => {
    vi.useFakeTimers()
    const plan = new ReconnectPlan()
    const resume = vi.fn()
    plan.schedule(resume)
    plan.cancel()
    vi.runAllTimers()
    expect(resume).not.toHaveBeenCalled()
    expect(plan.schedule(resume)).toBeUndefined()
  })

  it('相同服务 ID 不能跨项目、环境、绑定或凭证变化继续重连', () => {
    const entry = { ...server, autoReconnect: true }
    const before = { servers: [entry], context }
    expect(unchangedServer(before, before, entry.id)).toBe(true)
    for (const patch of [{ projectId: 'two' }, { env: 'Production' }, { vars: { KEY: 'changed' } }]) {
      expect(unchangedServer(before, { ...before, context: { ...context, ...patch } }, entry.id)).toBe(false)
    }
    for (const servers of [[], [{ ...entry, enabled: false }], [{ ...entry, autoReconnect: false }], [{ ...entry, args: [] }]]) {
      expect(unchangedServer(before, { servers, context }, entry.id)).toBe(false)
    }
  })

  it('环境名优先于同名变量，仍可显式读取 name 变量', () => {
    const local = { ...context, vars: { name: 'custom' } }
    expect(interpolate('${env.name}/{{env.name}}/${env:name}', local)).toBe('Dev/Dev/custom')
    expect(endpoint({ ...server, args: ['${env.name}'], env: {} }, local)).toMatchObject({ args: ['Dev'] })
  })
})

describe('MCP 项目边界', () => {
  it('按项目过滤配置、收藏和快捷方式，保留任意名称的定位能力', () => {
    const data: McpData = {
      ...emptyMcp, servers: [server], favorites: [targetId(target)], bindings: { [server.id]: ['one'] },
      templates: [{ ...target, projectId: 'one', id: 'shortcut', name: '回显', input: '{}', shortcut: true }],
    }
    expect(parseTarget(targetId(target))).toEqual(target)
    expect(mcpEntries(data, 'one').filter(item => item.favorite)).toHaveLength(2)
    expect(mcpEntries(data, 'other')).toEqual([])
    expect(mcpEntries({ ...data, bindings: {} }, 'other')).toHaveLength(2)
  })
  it('最近五条快照不带输入、名称、响应或历史摘要原文', () => {
    const history = Array.from({ length: 8 }, (_, index) => ({
      ...target, key: 'secret', id: String(index), projectId: index ? 'one' : 'other', input: 'secret', summary: 'secret',
      duration: index, time: 100 - index, ok: true,
    }))
    const lines = mcpHistory({ ...emptyMcp, history }, 'one')
    expect(lines).toHaveLength(5)
    expect(lines.join('')).not.toContain('secret')
    expect(lines[0]).toContain('1 ms')
  })
  it('只替换值，保留 JSON 类型和带空格的独立进程参数', () => {
    expect(endpoint(server, context)).toMatchObject({ args: ['D:\\代码 仓库/index.mjs'], env: { KEY: 'A"B' } })
    expect(resolveInput({ '{{branch}}': ['${env:KEY}', 1, true] }, context)).toEqual({ '{{branch}}': ['A"B', 1, true] })
    expect(() => interpolate('{{env.MISSING}}', context)).toThrow()
    expect(() => interpolate(mask, context)).toThrow()
  })
})

describe('MCP 配置安全', () => {
  it('导入重新生成标识、默认禁用，不接受伪造的信任标记', () => {
    const [entry] = importServers(JSON.stringify({ mcpServers: { example: { ...server, trusted: true } } }))
    expect(entry.id).not.toBe(server.id)
    expect(entry.enabled).toBe(false)
    expect(entry).not.toHaveProperty('trusted')
    expect(() => endpoint(entry, context)).toThrow()
    expect(() => importServers('{"mcpServers":{"x":{"type":"sse","url":"https://example.org"}}}')).toThrow()
  })
  it('拒绝明文远程地址与 URL 凭证', () => {
    for (const url of ['http://example.com', 'https://user@example.org', 'https://example.org/?key=1']) {
      expect(() => endpoint({ ...server, transport: 'http', url }, context)).toThrow()
    }
  })
  it('导出遮盖请求头、环境变量、敏感参数和嵌套凭证', () => {
    const local = { ...server, args: ['--token', 'value123'], env: { FOO: 'value123' } }
    const remote = { ...newServer('http'), name: '远程', url: 'https://example.org', headers: { Authorization: 'value123' } }
    expect(exportServers([local, remote])).not.toContain('value123')
    expect(safeInput({ data: [{ apiKey: 'value123' }], token: '{{env.KEY}}' })).toEqual({ data: [{ apiKey: mask }], token: '{{env.KEY}}' })
  })
})

describe('MCP Schema 与请求', () => {
  it('检查嵌套类型、必填、枚举、边界和本地引用', () => {
    const schema = {
      type: 'object', additionalProperties: false, required: ['items'],
      properties: { items: { type: 'array', minItems: 1, items: { $ref: '#/$defs/count' } } },
      $defs: { count: { type: 'integer', enum: [1, 2], minimum: 2 } },
    }
    expect(checkInput(schema, { items: [2] })).toBe('')
    for (const input of [{}, { items: [] }, { items: ['1'] }, { items: [1] }, { items: [3] }, { items: [2], extra: true }]) {
      expect(checkInput(schema, input)).not.toBe('')
    }
  })
  it('服务端默认值不得自动读取环境变量', () => {
    expect(initialInput({ properties: { secret: { default: '{{env.KEY}}' }, flag: { default: false } } })).toEqual({ flag: false })
  })
  it('编码资源参数，提示词必填项不允许空串', () => {
    expect(requestFor('template', 'demo://notes/{topic}', { topic: 'a/b' })).toEqual({ method: 'resources/read', uri: 'demo://notes/a%2Fb' })
    const schema = schemaFor({ name: 'review', arguments: [{ name: 'branch', required: true }] }, 'prompt')
    expect(checkInput(schema, { branch: '' })).toContain('branch')
    expect(checkInput(schema, { branch: 'main' })).toBe('')
  })
})
