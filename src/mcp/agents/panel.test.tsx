import { invoke } from '@tauri-apps/api/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copy } from '../../bridge'
import { get, set } from '../../store'
import McpHub from '../index'
import { emptyMcp } from '../model'
import { clientConfig } from '../share/model'
import Agents from './index'
import { editDraft, prepareAgent, type Agent, type AgentProject } from './model'
import { useAgents, watchAgents } from './useAgents'

const projects: AgentProject[] = [
  { id: 'current', name: '当前工程', env: 'Dev' },
  { id: 'other', name: '其他工程', env: 'Test' },
]
const first: Agent = {
  id: 'first', name: '调试助手', port: 18643, enabled: true, running: true, ports: false, projectIds: ['current'],
  url: 'http://127.0.0.1:18643/mcp', tools: ['dockyard_projects', 'dockyard_workspace'], linked: false, error: '', calls: [],
}
const second: Agent = {
  ...first, id: 'second', name: '测试助手', port: 18644, enabled: false, running: false, projectIds: ['other'],
  url: 'http://127.0.0.1:18644/mcp', tools: [],
}
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }))
vi.mock('../../bridge', () => ({ copy: vi.fn(), notify: vi.fn() }))
vi.mock('../../store', () => ({
  current: () => undefined,
  get: vi.fn(() => ({})), set: vi.fn(),
  useStore: (select: (state: { data: { projects: AgentProject[]; current: string } }) => unknown) =>
    select({ data: { projects, current: 'current' } }),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

function controller() {
  let result!: ReturnType<typeof useAgents>
  function Probe() {
    result = useAgents(false)
    return null
  }
  renderToStaticMarkup(<Probe />)
  return result
}

function render(patch: Partial<Parameters<typeof Agents>[0]> = {}) {
  return renderToStaticMarkup(<Agents {...controller()} agents={[first, second]} sharingBusy={false}
    authorization={{ project: '当前工程', env: 'Dev', choices: [], kube: [], published: null, busy: false,
      error: '', start: vi.fn(), stop: vi.fn(), authorize: vi.fn() }} {...patch} />)
}

describe('常驻 Agent 面板', () => {
  it('常驻 Agent 与对外共享并列，支持直接打开，普通 MCP 首页不显示面板', () => {
    const props = {
      data: emptyMcp, active: true, update: vi.fn(),
      context: { projectId: 'current', name: '当前工程', env: 'Dev', path: '', branch: '', commit: '', vars: {} },
    }
    const home = renderToStaticMarkup(<McpHub {...props} openRequest={null} />)
    expect(home).toMatch(/对外共享.*data-testid="agents-tab".*常驻 Agent/)
    expect(home).not.toContain('agents-page')
    const openRequest = { id: 'dockyard:agents', seq: 1 }
    const direct = renderToStaticMarkup(<McpHub {...props} openRequest={openRequest} />)
    expect(direct).toContain('data-testid="agents-tab" aria-pressed="true"')
    expect(direct).toContain('data-testid="agents-page"')
    expect(direct).not.toContain('添加服务')
    const shared = renderToStaticMarkup(<McpHub {...props} openRequest={{ id: 'dockyard:share', seq: 2 }} />)
    expect(shared).toContain('data-testid="share-page"')
    expect(shared).not.toContain('agents-page')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('空列表直接创建，编辑草稿不被新列表覆盖，丢失全部授权后禁止保存', () => {
    const initial = render({ agents: [] })
    expect(initial).toMatch(/data-testid="agent-add"(?![^>]*disabled)/)
    expect(initial).toMatch(/data-testid="agent-port"[^>]*value="18643"/)
    expect(initial).toMatch(/data-testid="agent-enabled"[^>]*checked/)
    expect(initial).not.toMatch(/data-testid="agent-(ports|project-current)"[^>]*checked/)
    expect(initial).toMatch(/data-testid="agent-save"[^>]*disabled/)
    const draft = { ...editDraft(first, projects), name: '未保存', port: '31234', ports: true }
    const editing = render({ draft, agents: [second, { ...first, name: '旧名称' }] })
    expect(editing).toMatch(/data-testid="agent-name"[^>]*value="未保存"/)
    expect(editing).toMatch(/data-testid="agent-port"[^>]*value="31234"/)
    expect(editing).toMatch(/data-testid="agent-project-current"[^>]*checked/)
    expect(editing).toMatch(/data-testid="agent-ports"[^>]*checked/)
    expect(editing).not.toMatch(/data-testid="agent-save"[^>]*disabled/)
    const invalid = render({ draft: { ...draft, projectIds: ['deleted'] } })
    expect(invalid).not.toContain('agent-project-deleted')
    expect(invalid).toMatch(/data-testid="agent-save"[^>]*disabled/)
  })

  it('只给选中项显示一组操作，启动失败时允许关闭自启', () => {
    const markup = render({ selectedId: second.id })
    expect(markup.match(/data-testid="agent-row"/g)).toHaveLength(2)
    expect(markup).toContain(second.url)
    expect(markup).not.toContain(first.url)
    for (const name of ['start', 'copy-token', 'copy-config', 'edit', 'rotate', 'remove']) {
      expect(markup.split(`data-testid="agent-${name}"`)).toHaveLength(2)
    }
    expect(markup).not.toContain('agent-stop')
    const failed = render({ agents: [{ ...second, enabled: true, error: '端口已占用' }] })
    expect(failed).toContain('端口已占用')
    expect(failed).toContain('agent-stop')
    expect(failed).toContain('关闭自启')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('临时权限需逐项满足条件，接入后可撤销并查看工具和调用记录', () => {
    const sharedTools = ['dockyard_ssh_java']
    expect(render()).toMatch(/data-testid="agent-grant"(?![^>]*disabled)/)
    expect(render()).not.toContain('data-testid="agent-link"')
    expect(render({ selectedId: second.id })).toMatch(/data-testid="agent-grant"[^>]*disabled/)
    expect(render({ sharedTools, selectedId: second.id })).toMatch(/data-testid="agent-link"[^>]*disabled/)
    expect(render({ sharedTools, sharingBusy: true })).toMatch(/data-testid="agent-link"[^>]*disabled/)
    const ready = render({ sharedTools })
    expect(ready).toContain('当前工程 · Dev')
    expect(ready).toContain('接入本次共享')
    expect(ready).not.toMatch(/data-testid="agent-link"[^>]*disabled/)
    const calls = [
      { time: 100, tool: 'earlier', ok: true, durationMs: 2 },
      { time: 200, tool: 'later', ok: false, durationMs: 12, target: 'k2', namespace: 'apps' },
    ]
    const linked = render({ sharedTools, agents: [{ ...first, linked: true, tools: sharedTools, calls, error: 'Bearer private' }] })
    expect(linked).toContain('agent-unlink')
    expect(linked).not.toContain('agent-link"')
    expect(linked).toContain('临时 · ')
    expect(linked).toContain('dockyard_ssh_java')
    expect(linked).toMatch(/later.*目标 k2 · 命名空间 apps.*失败.*12 ms.*earlier.*成功/)
    expect(linked).not.toContain('private')
  })
})

describe('Agent 命令与刷新', () => {
  it('仅在用户复制时获取所选令牌，每次重新读取，不使用缓存', async () => {
    const panel = controller()
    const config = prepareAgent(editDraft(first, projects), projects, [first]).config!
    vi.mocked(invoke).mockResolvedValueOnce(first)
    await panel.save(config)
    expect(invoke).toHaveBeenCalledWith('agent_save', { config })
    for (const action of ['start', 'stop', 'rotate', 'link', 'unlink', 'remove'] as const) {
      await panel.act(second.id, action)
      expect(invoke).toHaveBeenLastCalledWith('agent_action', { id: second.id, action })
    }
    expect(invoke).toHaveBeenCalledTimes(7)
    expect(copy).not.toHaveBeenCalled()
    vi.mocked(invoke).mockResolvedValueOnce('fake-first').mockResolvedValueOnce('fake-rotated')
    await panel.copyClient(first, 'config')
    expect(invoke).toHaveBeenLastCalledWith('agent_token', { id: first.id })
    expect(copy).toHaveBeenLastCalledWith(clientConfig(first.url, 'fake-first'))
    await panel.copyClient(first, 'token')
    expect(invoke).toHaveBeenCalledTimes(9)
    expect(copy).toHaveBeenLastCalledWith('fake-rotated')
    expect(render()).not.toContain('fake-')
  })

  it('刷新按运行和错误分别计数，失败保留上次计数，退出后停止轮询', async () => {
    vi.useFakeTimers()
    const update = vi.fn()
    const report = vi.fn()
    const agents = [first, { ...second, error: '端口冲突' }]
    vi.mocked(invoke).mockResolvedValueOnce(agents).mockRejectedValueOnce('读取失败').mockResolvedValueOnce([second])
    const watcher = watchAgents(update, report)
    await vi.advanceTimersByTimeAsync(0)
    expect(invoke).toHaveBeenCalledWith('agent_list')
    expect(update).toHaveBeenCalledWith(agents)
    expect(set).toHaveBeenLastCalledWith({ agentCount: 1, agentIssues: 1 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(report).toHaveBeenLastCalledWith('读取失败')
    expect(set).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(report).toHaveBeenLastCalledWith('')
    expect(set).toHaveBeenLastCalledWith({ agentCount: 0, agentIssues: 0 })
    watcher.dispose()
    await vi.advanceTimersByTimeAsync(6000)
    expect(invoke).toHaveBeenCalledTimes(3)
  })

  it('旧请求和离开页面后才返回的结果不覆盖新状态', async () => {
    vi.useFakeTimers()
    const update = vi.fn()
    let finish!: (agents: Agent[]) => void
    vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce([second])
    const watcher = watchAgents(update, vi.fn())
    await watcher.refresh()
    finish([first])
    await vi.advanceTimersByTimeAsync(0)
    expect(update).toHaveBeenCalledExactlyOnceWith([second])
    vi.mocked(invoke).mockResolvedValueOnce([first])
    const pending = watcher.refresh()
    watcher.dispose()
    await pending
    expect(set).toHaveBeenCalledExactlyOnceWith({ agentCount: 0, agentIssues: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('计数不变时只刷新列表和调用记录，不触发工作台更新', async () => {
    vi.useFakeTimers()
    vi.mocked(get).mockReturnValue({ ...get(), agentCount: 1, agentIssues: 0 })
    const update = vi.fn()
    const calls = [{ time: 10, tool: 'dockyard_projects', ok: true, durationMs: 1 }]
    vi.mocked(invoke).mockResolvedValueOnce([first]).mockResolvedValueOnce([{ ...first, calls }])
    const watcher = watchAgents(update, vi.fn())
    await vi.advanceTimersByTimeAsync(3000)
    expect(update).toHaveBeenLastCalledWith([{ ...first, calls }])
    expect(set).not.toHaveBeenCalled()
    watcher.dispose()
  })
})
