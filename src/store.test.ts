import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initial, newProject, type Data, type Inspection } from './model'

const { invoke, notify, failure, pickPath } = vi.hoisted(() => ({
  invoke: vi.fn(), notify: vi.fn(), failure: vi.fn(), pickPath: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('./bridge', () => ({ desktop: true, notify, failure, pickPath }))

function info(name: string): Inspection {
  return { name, path: `D:\\工作区\\${name}`, git: null, stack: ['Rust'], scripts: [] }
}
function state(): Data {
  const projects = ['alpha', 'beta'].map(name => ({ ...newProject(info(name)), id: name }))
  return { ...initial, projects, current: 'alpha' }
}
function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
let store: typeof import('./store')
beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers()
  invoke.mockResolvedValue(undefined)
  store = await import('./store')
  store.set({ data: state() })
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('项目切换与发现', () => {
  it.each(['成功', '失败'])('忽略过期的项目请求，即使旧请求最后才%s', async outcome => {
    const slow = pending<Inspection>()
    invoke.mockImplementation(async (command, args) => {
      if (command !== 'inspect') return
      return args.path === info('alpha').path ? slow.promise : info('beta')
    })
    const first = store.refresh()
    store.switchProject('beta')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().info?.name).toBe('beta')
    if (outcome === '成功') slow.resolve({ ...info('alpha'), stack: ['Maven'] })
    else slow.reject(new Error('旧目录已删除'))
    await first
    expect(store.get()).toMatchObject({ info: info('beta'), error: '', loading: false })
    expect(store.current(store.get().data)?.stack).toEqual(['Rust'])
  })
  it('切换时记录离开的项目，清除选中的命令与工具，不重放任何操作', async () => {
    invoke.mockImplementation(async command => command === 'inspect' ? info('beta') : undefined)
    const work = { ...store.get().data.projects[0].work, task: '复查构建' }
    store.editProject({ work, env: 'Test' })
    store.openRun('build')
    store.openMcp('query')
    store.switchProject('beta')
    await vi.advanceTimersByTimeAsync(0)
    const { data, panel, runRequest, mcpRequest } = store.get()
    expect(data.projects[0].snapshots[0]).toMatchObject({ work, env: 'Test', auto: true })
    expect(data.projects[1].snapshots).toHaveLength(0)
    expect(store.current(data)?.work.task).toBe('')
    expect([panel, runRequest, mcpRequest]).toEqual(['runs', null, null])
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['watch', 'inspect'])
  })
  it('批量导入中遇到无效路径仍保留有效目录，并按 Windows 路径去重', async () => {
    invoke.mockImplementation(async (command, args) => {
      if (command !== 'inspect') return
      if (args.path === 'broken') throw new Error('无权限')
      return { ...info('gamma'), path: args.path }
    })
    await store.addPaths(['broken', 'D:\\工作区\\gamma', 'd:/工作区/GAMMA/', 'd:/工作区/Alpha'])
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().data.projects).toHaveLength(3)
    expect(store.current(store.get().data)?.name).toBe('gamma')
    expect(store.get().busy).toBe('')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('1 个目录导入失败'))
  })
  it('取消目录选择不扫描、不改变当前项目', async () => {
    pickPath.mockResolvedValue(null)
    const previous = store.get().data
    await store.discover(true)
    expect(store.get().data).toBe(previous)
    expect(invoke).not.toHaveBeenCalled()
  })
  it('扫描只产生候选项，不自动导入', async () => {
    pickPath.mockResolvedValue('D:\\工作区')
    invoke.mockResolvedValue(['D:\\工作区\\gamma'])
    await store.discover(true)
    expect(store.get().candidates).toEqual(['D:\\工作区\\gamma'])
    expect(store.get().data.projects).toHaveLength(2)
    expect(invoke.mock.calls).toEqual([['scan', { path: 'D:\\工作区' }]])
  })
  it('项目级 IDEA 路径优先，清除后继承全局路径', async () => {
    store.editProject({ idea: 'D:\\IDE\\idea64.exe' })
    await store.launch('idea', 'src/main.rs', 18)
    expect(invoke).toHaveBeenLastCalledWith('launch', {
      kind: 'idea', path: info('alpha').path, target: 'src/main.rs', line: 18, idea: 'D:\\IDE\\idea64.exe',
    })
    store.editProject({ idea: '' })
    await store.launch('idea')
    expect(invoke).toHaveBeenLastCalledWith('launch', expect.objectContaining({ idea: initial.idea }))
  })
})

describe('工作区写入与恢复', () => {
  it('连续编辑只写最后一次状态，保存过的同一状态不重复写入', async () => {
    store.set({ ready: true })
    store.editProject({ description: 'first' })
    await vi.advanceTimersByTimeAsync(300)
    store.editProject({ description: 'last' })
    await vi.advanceTimersByTimeAsync(379)
    expect(invoke).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await store.flush()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(JSON.parse(invoke.mock.calls[0][1].payload).projects[0].description).toBe('last')
    expect(store.get().saved).toBe('本地已保存')
  })
  it('第二次保存等待前一次完成，旧响应不会提前显示最新数据已保存', async () => {
    const first = pending<void>()
    const second = pending<void>()
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    store.set({ ready: true })
    store.update({ theme: 'light' })
    const oldSave = store.flush()
    store.update({ theme: 'system' })
    const newSave = store.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(invoke).toHaveBeenCalledTimes(1)
    first.resolve()
    await oldSave
    expect(store.get().saved).toBe('保存中…')
    second.resolve()
    await newSave
    expect(invoke.mock.calls.map(([, args]) => JSON.parse(args.payload).theme)).toEqual(['light', 'system'])
    expect(store.get().saved).toBe('本地已保存')
  })
  it('磁盘故障保留待写数据，重试成功后清除错误', async () => {
    store.set({ ready: true })
    invoke.mockRejectedValueOnce(new Error('磁盘已满'))
    store.update({ theme: 'light' })
    expect(await store.flush()).toBe(false)
    expect(store.get().saved).toContain('重试')
    expect(await store.flush()).toBe(true)
    expect(invoke.mock.calls[0]).toEqual(invoke.mock.calls[1])
    expect(store.get().saved).toBe('本地已保存')
  })
  it.each(['{', '{"version":2,"projects":[]}', '{"version":1,"projects":null}'])('数据损坏或版本不兼容时不覆盖数据库 %s', async raw => {
    invoke.mockResolvedValueOnce(raw)
    await store.hydrate()
    expect(store.get().ready).toBe(false)
    expect(store.get().fatal).toBeTruthy()
    await store.flush()
    expect(invoke.mock.calls).toEqual([['load_state']])
  })
})
