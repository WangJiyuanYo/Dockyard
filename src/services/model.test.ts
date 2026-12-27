import { describe, expect, it } from 'vitest'
import type { Context, Run, Script } from '../runner/model'
import { compile, newStep, planRuns, validatePlan, type ServicePlan } from './model'

const context: Context = { projectId: 'project', env: 'Test', name: 'app', path: 'D:\\work', branch: 'main', commit: '', scripts: [], vars: { TOKEN: 'private' } }
const scripts: Script[] = [
  { id: 'init', name: 'prepare', projectId: '*', shell: 'cmd', command: 'echo init', group: '', favorite: false, cwd: '' },
  { id: 'api', name: 'backend', projectId: 'project', shell: 'powershell', command: 'start-api {{port=8000}} {{env.TOKEN}}', group: '', favorite: false, cwd: 'api' },
]
const plan: ServicePlan = { id: 'plan', name: '开发', steps: [
  { ...newStep('init'), wait: 'exit' }, { ...newStep('api'), wait: 'port', port: 8010 },
] }

describe('多服务编排', () => {
  it('按顺序解析每步的命令、目录和环境，临时值不写入配置或预览中的凭证位置', () => {
    const steps = compile(plan, scripts, context, { 1: { port: '8010' } })
    expect(steps.map(step => step.payload.wait)).toEqual(['exit', 'port'])
    expect(steps[0].payload.port).toBeNull()
    expect(steps[1].payload.request).toMatchObject({
      cwd: 'D:\\work\\api', environment: 'Test', variables: { DOCKYARD_VAR_PARAM_port: '8010', DOCKYARD_VAR_TOKEN: 'private' },
    })
    expect(steps[1].preview).toBe('start-api 8010 {{env.TOKEN}}')
    expect(scripts[1].command).toContain('8000')
    expect(JSON.stringify(plan)).not.toContain('private')
  })
  it('无脚本、已删除或跨项目的脚本不会启动', () => {
    expect(() => compile(plan, [], context, {})).toThrow(/第 1 步/)
    expect(() => compile(plan, scripts.slice(0, 1), context, {})).toThrow(/第 2 步/)
    expect(() => compile(plan, scripts, { ...context, projectId: 'other' }, {})).toThrow(/当前项目/)
    expect(() => compile(plan, scripts, context, { 1: { port: '1&2' } })).toThrow(/第 2 步/)
  })
  it('校验步骤数量、超时和端口冲突', () => {
    expect(validatePlan({ ...plan, steps: [] }, scripts)).toContain('12')
    expect(validatePlan({ ...plan, steps: Array(13).fill(plan.steps[0]) }, scripts)).toContain('12')
    expect(validatePlan({ ...plan, steps: [...plan.steps, plan.steps[1]] }, scripts)).toContain('重复')
    for (const port of [0, 0.1, 65536]) {
      expect(validatePlan({ ...plan, steps: [{ ...plan.steps[1], port }] }, scripts)).toContain('TCP')
    }
    expect(validatePlan({ ...plan, steps: [{ ...plan.steps[1], timeout: 601 }] }, scripts)).toContain('超时')
  })
  it('停止范围必须同时匹配项目和服务组', () => {
    const run: Run = { id: 'a', projectId: 'project', name: '', status: 'running', code: null, started: 0, ended: null, shell: 'cmd', command: '', cwd: '', environment: 'Test', planId: 'plan' }
    expect(planRuns([run, { ...run, projectId: 'other' }, { ...run, planId: undefined }], 'project', 'plan')).toEqual([run])
  })
})
