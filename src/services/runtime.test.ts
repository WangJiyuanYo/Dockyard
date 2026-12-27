import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initial } from '../model'
import { get, set, update } from '../store'
import type { Context, Script } from '../runner/model'
import { compile, newStep } from './model'
import { clearPlanMessage, startPlan, stopPlan } from './runtime'

const { invoke, confirmAction, failure } = vi.hoisted(() => ({
  invoke: vi.fn(), confirmAction: vi.fn(), failure: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    constructor(public onmessage: (message: unknown) => void) {}
  },
}))
vi.mock('../bridge', () => ({ desktop: false, confirmAction, failure, notify: vi.fn() }))

const context: Context = { projectId: 'alpha', name: 'Alpha', env: 'Dev', path: 'D:\\alpha', branch: '', commit: '', scripts: [], vars: {} }
const scripts: Script[] = ['db', 'api'].map(id => ({
  id, projectId: 'alpha', name: id, command: `echo ${id} {{port=9000}}`, shell: 'cmd', cwd: '', group: '', favorite: false,
}))
const plan = { id: 'stack', name: '开发', steps: scripts.map(script => newStep(script.id)) }
const launch = () => startPlan(plan, context, compile(plan, scripts, context, { 0: { port: '9988' } }))
const task = (index: number) => ({
  index, task: { id: `run-${index}`, status: 'running', code: null, started: 30 + index, ended: null },
})

beforeEach(() => {
  vi.resetAllMocks()
  set({ data: { ...initial, current: 'alpha' }, starting: {}, planMessages: {} })
})

describe('服务组与运行中心', () => {
  it('启动期间保留初始环境与项目，阻止重复启动，历史中仅保留模板', async () => {
    invoke.mockImplementationOnce(async (_, { channel }) => {
      channel.onmessage(task(0))
      expect(get().starting.stack).toMatchObject({ projectId: 'alpha', step: 0, environment: 'Dev' })
      update({ current: 'other' })
      await launch()
      channel.onmessage(task(1))
    })
    await launch()
    await launch()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(get().starting).toEqual({})
    const { history } = get().data.runner
    expect(history.map(run => run.scriptId)).toEqual(['api', 'db'])
    expect(history.every(run => run.environment === 'Dev' && run.projectId === 'alpha' && run.batchId === history[0].batchId)).toBe(true)
    expect(JSON.stringify(history)).not.toContain('9988')
    expect(get().planMessages.stack.failed).toBe(false)
  })
  it('确认整组停止后只逆序处理本组任务，个别失败继续清理', async () => {
    invoke.mockImplementationOnce(async (_, { channel }) => {
      channel.onmessage(task(0))
      channel.onmessage(task(1))
    })
    await launch()
    const runner = get().data.runner
    update({ runner: { ...runner, history: [...runner.history, { ...runner.history[0], id: 'foreign', projectId: 'other' }] } })
    confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await stopPlan(plan, 'alpha')
    expect(invoke).toHaveBeenCalledTimes(1)
    invoke.mockRejectedValueOnce(new Error('stopped'))
    await stopPlan(plan, 'alpha')
    expect(invoke.mock.calls.slice(1)).toEqual([['runner_stop', { id: 'run-1' }], ['runner_stop', { id: 'run-0' }]])
    expect(failure).toHaveBeenCalledWith(expect.stringContaining('api'))
  })
  it('正在等待就绪时只发送取消编排，结束后可清除消息并重试', async () => {
    confirmAction.mockResolvedValue(true)
    invoke.mockImplementationOnce(async () => {
      await stopPlan(plan, 'alpha')
      throw '已取消启动，未执行任何命令'
    })
    await launch()
    expect(invoke).toHaveBeenLastCalledWith('cancel_services', { id: plan.id })
    expect(get().planMessages.stack.failed).toBe(false)
    expect(get().data.runner.history).toEqual([])
    clearPlanMessage(plan.id)
    expect(get().planMessages).toEqual({})
    invoke.mockRejectedValueOnce('端口已被占用')
    await launch()
    expect(get().planMessages.stack).toEqual({ failed: true, text: '端口已被占用' })
  })
})
