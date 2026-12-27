import { inspectTemplate, prepare, type Context, type Run, type Script } from '../runner/model'

export const waits = { started: '进程启动', port: 'TCP 监听', exit: '成功退出' }
export type Step = { scriptId: string; wait: keyof typeof waits; port: number; timeout: number }
export type ServicePlan = { id: string; name: string; steps: Step[] }
export type Inputs = Record<number, Record<string, string>>
export const newStep = (scriptId = ''): Step => ({ scriptId, wait: 'started', port: 0, timeout: 60 })

export function validatePlan(plan: ServicePlan, scripts: Script[]) {
  if (!plan.name.trim()) return '请填写服务组名称'
  if (plan.steps.length < 1 || plan.steps.length > 12) return '每个服务组需包含 1–12 个步骤'
  const ports = new Set<number>()
  for (const [index, step] of plan.steps.entries()) {
    const prefix = `第 ${index + 1} 步`
    if (!scripts.some(script => script.id === step.scriptId)) return `${prefix}请选择可用的脚本`
    if (!Object.hasOwn(waits, step.wait)) return `${prefix}就绪条件无效`
    if (step.wait === 'port') {
      if (!Number.isInteger(step.port) || step.port < 1 || step.port > 65535) return `${prefix}请输入 1–65535 的 TCP 端口`
      if (ports.has(step.port)) return `${prefix}与前面的监听端口重复`
      ports.add(step.port)
    }
    if (!Number.isInteger(step.timeout) || step.timeout < 1 || step.timeout > 600) return `${prefix}超时须在 1–600 秒之间`
  }
  return ''
}

export function compile(plan: ServicePlan, scripts: Script[], context: Context, inputs: Inputs) {
  const error = validatePlan(plan, scripts)
  if (error) throw new Error(error)
  return plan.steps.map((step, index) => {
    const script = scripts.find(item => item.id === step.scriptId)!
    if (script.projectId !== '*' && script.projectId !== context.projectId) throw new Error('当前项目无法使用该脚本')
    const params = inputs[index] ?? {}
    const template = inspectTemplate(script.command, context.vars, params)
    try {
      const request = prepare(script, context, params)
      return {
        script, preview: template.preview,
        payload: { request, wait: step.wait, port: step.wait === 'port' ? step.port : null, timeout: step.timeout },
      }
    } catch (reason) {
      throw new Error(`第 ${index + 1} 步 · ${reason instanceof Error ? reason.message : String(reason)}`)
    }
  })
}

export function planRuns(history: Run[], projectId: string, planId: string) {
  return history.filter(run => run.projectId === projectId && run.planId === planId)
}
