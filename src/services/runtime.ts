import { Channel, invoke } from '@tauri-apps/api/core'
import { confirmAction, failure, notify } from '../bridge'
import { uid } from '../model'
import { get, set, update } from '../store'
import { appendRun, type Context, type Task } from '../runner/model'
import { planRuns, type compile, type ServicePlan } from './model'

type Launch = ReturnType<typeof compile>

export function clearPlanMessage(id: string) {
  set(state => {
    const planMessages = { ...state.planMessages }
    delete planMessages[id]
    return { planMessages }
  })
}

export async function startPlan(plan: ServicePlan, context: Context, steps: Launch) {
  const { id } = plan
  const { projectId, env } = context
  if (get().starting[id] || planRuns(get().data.runner.history, projectId, id).some(run => run.status === 'running')) return
  const batchId = uid()
  const progress = { projectId, environment: env, step: -1, batchId }
  set(state => ({ starting: { ...state.starting, [id]: progress } }))
  let failed = false
  let text = `已完成启动检查 · ${env}`
  try {
    const channel = new Channel<{ index: number; task: Task }>(({ index, task }) => {
      const { script, payload } = steps[index]
      if (get().starting[id]?.batchId === batchId) set(state => ({
        starting: { ...state.starting, [id]: { ...progress, step: index } },
      }))
      update(data => ({
        runner: appendRun(data.runner, {
          id: task.id, status: task.status, code: task.code, started: task.started, ended: task.ended,
          projectId, name: script.name, command: script.command, shell: script.shell,
          cwd: payload.request.cwd, environment: env, planId: id, scriptId: script.id, stepIndex: index, batchId,
        }, context.vars),
      }))
    })
    await invoke('start_services', { id, steps: steps.map(step => step.payload), channel })
  } catch (error) {
    text = String(error)
    failed = !text.startsWith('已取消启动')
  } finally {
    set(state => {
      const starting = { ...state.starting }
      delete starting[id]
      return { starting, planMessages: { ...state.planMessages, [id]: { failed, text } } }
    })
    notify(`${context.name} · ${plan.name} · ${text}`)
  }
}

export async function stopPlan(plan: ServicePlan, projectId: string) {
  const running = planRuns(get().data.runner.history, projectId, plan.id).filter(run => run.status === 'running')
  try {
    if (get().starting[plan.id]) {
      if (await confirmAction(`取消「${plan.name}」并停止本次已启动的进程树？`)) await invoke('cancel_services', { id: plan.id })
      return
    }
    if (!running.length || !await confirmAction(`停止「${plan.name}」中的 ${running.length} 个任务及其子进程？未保存的内容可能丢失。`)) return
    const failures: string[] = []
    for (const run of running) {
      try { await invoke('runner_stop', { id: run.id }) }
      catch { failures.push(run.name) }
    }
    if (failures.length) failure(`未能停止 ${failures.join('、')}，请查看运行中心`)
  } catch (error) { failure(error) }
}
