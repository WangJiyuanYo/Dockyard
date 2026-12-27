import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Run, Task } from './model'
import { watchTasks, type TaskSource } from './tasks'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const run: Run = {
  id: 'one', name: '开发服务', status: 'running', projectId: 'app', environment: 'Dev',
  command: 'serve', cwd: '', shell: 'cmd', started: 1, ended: null, code: null,
}
const task: Task = { ...run, processes: 1, stopping: false, pid: 42 }
const done = { ...task, status: 'ok', ended: 10, code: 0 }

function monitor(...history: Run[]) {
  const source: TaskSource = {
    data: { scripts: [], history },
    update: transform => { source.data = transform(source.data) },
  }
  return { current: () => source, show: vi.fn(), report: vi.fn() }
}

beforeEach(() => {
  vi.useFakeTimers()
  invoke.mockReset().mockResolvedValue([])
})
afterEach(() => { vi.useRealTimers() })

describe('运行中心任务同步', () => {
  it('空闲时只在打开面板时查一次，收起或隐藏不查询', async () => {
    const observer = monitor()
    watchTasks({ ...observer, mode: 'hidden' })
    watchTasks({ ...observer, mode: 'collapsed' })
    expect(invoke).not.toHaveBeenCalled()
    const stop = watchTasks({ ...observer, mode: 'open' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('runner_list')
    expect(vi.getTimerCount()).toBe(0)
    stop?.()
  })

  it.each([['collapsed', 1500], ['hidden', 5000]] as const)('%s 下仅同步运行状态，结束后停表', async (mode, delay) => {
    const observer = monitor(run)
    invoke.mockResolvedValueOnce([task]).mockResolvedValueOnce([done])
    watchTasks({ ...observer, mode })
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(invoke).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(observer.show).not.toHaveBeenCalled()
    expect(observer.current().data.history[0]).toMatchObject({ status: 'ok', ended: 10, code: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('前台发现未关联的活动进程后仍跟踪，晚到的后台结果不覆盖恢复后的状态', async () => {
    const observer = monitor(run)
    let finish!: (items: Task[]) => void
    invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([done, { ...task, id: 'unlinked' }]).mockResolvedValueOnce([done])
    const stop = watchTasks({ ...observer, mode: 'hidden' })
    stop?.()
    watchTasks({ ...observer, mode: 'open' })
    expect(invoke).toHaveBeenCalledTimes(2)
    finish([task])
    await vi.advanceTimersByTimeAsync(600)
    expect(observer.show).toHaveBeenCalledTimes(2)
    expect(observer.show).toHaveBeenLastCalledWith([done])
    expect(observer.current().data.history[0].status).toBe('ok')
    expect(vi.getTimerCount()).toBe(0)
  })
})
