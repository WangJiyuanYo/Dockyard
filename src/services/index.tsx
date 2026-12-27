import { useState } from 'react'
import { Check, ChevronRight, CircleAlert, Network, Pencil, Play, Plus, Square, SquareTerminal, Trash2, Workflow } from 'lucide-react'
import { confirmAction, failure } from '../bridge'
import { uid, type Project } from '../model'
import { editProject, focusItem, navigate, openRun, useStore } from '../store'
import { Empty, Title } from '../ui'
import { inspectTemplate, statusText, visibleScripts, type Context, type Script } from '../runner/model'
import { Editor } from './Editor'
import { compile, newStep, planRuns, waits, type Inputs, type ServicePlan } from './model'
import { clearPlanMessage, startPlan, stopPlan } from './runtime'
import './services.css'

function Plan({ plan, scripts, context, edit, remove }: {
  plan: ServicePlan; scripts: Script[]; context: Context; edit: () => void; remove: () => void
}) {
  const [inputs, fill] = useState<Inputs>({})
  const { data, starting, planMessages } = useStore()
  const message = planMessages[plan.id]
  const pending = starting[plan.id]
  const runs = planRuns(data.runner.history, context.projectId, plan.id)
  const batch = pending?.batchId ?? runs[0]?.batchId
  const live = runs.filter(run => run.status === 'running')
  const active = !!pending || !!live.length
  const env = pending?.environment ?? live[0]?.environment ?? context.env
  const launch = () => {
    try { void startPlan(plan, context, compile(plan, scripts, context, inputs)) }
    catch (error) { failure(error) }
  }
  return <section className="sv-plan">
    <div className="row flex-wrap">
      <h2 className="grow truncate" title={plan.name}>{plan.name}</h2>
      <span className={env === 'Production' ? 'danger' : 'muted'}>{active ? '启动环境 · ' : ''}{env}</span>
      <button className="icon" title="编辑服务组" disabled={active} onClick={edit}><Pencil /></button>
      <button className="icon" title="删除服务组" disabled={active} onClick={remove}><Trash2 /></button>
      {active ? <button className="outline danger" onClick={() => void stopPlan(plan, context.projectId)}><Square size={14} />{pending ? '取消启动' : '停止整组'}</button>
        : <button className="primary" onClick={launch}><Play size={14} />启动服务组</button>}
    </div>
    {active && context.env !== env && <p className="sv-note muted">当前项目已切换到 {context.env}。本次服务仍使用启动时的 {env} 环境。</p>}
    {pending ? <p className="sv-note accent" role="status">{pending.step < 0 ? '正在检查配置和授权…' : `等待第 ${pending.step + 1} 步就绪…`}</p>
      : message && <p className={`sv-note row ${message.failed ? 'danger' : 'accent'}`} role="status">
        {message.failed ? <CircleAlert size={14} /> : <Check size={14} />}{message.text}
      </p>}
    {plan.steps.map((step, index) => {
      const script = scripts.find(item => item.id === step.scriptId)
      const template = script && inspectTemplate(script.command, context.vars, inputs[index])
      const run = runs.find(item => item.batchId === batch && item.stepIndex === index && item.scriptId === step.scriptId)
      const error = template?.problem || [...(template?.fields.values() ?? [])].find(field => field.error)?.error
      return <div key={index} className="sv-step">
        <span className={`sv-index mono ${pending?.step === index ? 'accent' : ''}`}>{String(index + 1).padStart(2, '0')}</span>
        <div className="stack">
          <div className="row flex-wrap">
            <strong className="grow truncate">{(active && run ? run.name : script?.name) ?? '脚本已失效，请重新选择'}</strong>
            {run && <button className={`sv-log ${run.status === 'failed' ? 'danger' : 'accent'}`} onClick={() => openRun(run.id)}>
              {!active && `上次 · ${run.environment} · `}{statusText[run.status]} · 日志<ChevronRight size={13} /></button>}
          </div>
          <pre className="sv-line">{active ? run?.command ?? script?.command : template?.preview}</pre>
          <div className="row flex-wrap muted">
            {step.wait === 'port'
              ? <button className="sv-port" title={`检查端口 ${step.port} 占用`} onClick={() => focusItem('ports', `port:${step.port}`)}>
                <Network size={13} />TCP 监听 {step.port}<ChevronRight size={13} />
              </button>
              : <span>{waits[step.wait]}</span>}
            {step.wait !== 'started' && <span>· {step.timeout} 秒内</span>}
            {script && <button className="sv-log" onClick={() => openRun(script.id)}><SquareTerminal size={13} />查看命令</button>}
          </div>
          {!!template?.fields.size && !active && <div className="row flex-wrap">
            {[...template.fields.values()].map(field => <label key={field.name} className="row">{field.name}
              <input value={field.value} placeholder="必填" autoComplete="off" aria-invalid={!!field.error} onChange={event => fill({
                ...inputs, [index]: { ...inputs[index], [field.name]: event.target.value },
              })} /></label>)}
          </div>}
          {!active && error && <small className="danger" role="alert">{error}</small>}
        </div>
      </div>
    })}
    <p className="sv-note muted">启动前需确认全部命令。失败时停止本次启动的进程，已写入的文件和数据不会自动回退。</p>
  </section>
}

export default function Services({ project, context, focus }: { project: Project; context: Context; focus: string }) {
  const { data } = useStore()
  const [selected, select] = useState(focus)
  const [draft, edit] = useState<ServicePlan>()
  const plans = project.servicePlans ?? []
  const plan = plans.find(item => item.id === selected) ?? plans[0]
  const scripts = [...visibleScripts(data.runner, project.id), ...(context.suggestions ?? [])]
  const save = (value: ServicePlan) => {
    editProject({ servicePlans: [value, ...plans.filter(item => item.id !== value.id)] }, project.id)
    clearPlanMessage(value.id)
    select(value.id)
    edit(undefined)
  }
  const remove = async () => {
    if (await confirmAction(`删除服务组「${plan.name}」？原始命令及运行记录会保留。`)) {
      editProject({ servicePlans: plans.filter(item => item.id !== plan.id) }, project.id)
      clearPlanMessage(plan.id)
    }
  }
  return <div className="dy-page sv-page">
    <Title title="服务编排" sub={project.name}>
      <button className="outline" onClick={() => navigate('ports')}><Network size={14} />端口管理</button>
      <button className="primary" disabled={!scripts.length} onClick={() => edit({ name: '', id: uid(), steps: [newStep()] })}><Plus size={14} />新建服务组</button>
    </Title>
    <div className="sv-layout">
      <nav className="stack" aria-label="服务组列表">
        {plans.map(item => <button key={item.id} className={item === plan ? 'selected' : ''} onClick={() => select(item.id)}>
          <Workflow size={15} /><span className="grow truncate">{item.name}</span><small>{item.steps.length} 步</small>
        </button>)}
        <button className="muted" onClick={() => openRun()}><SquareTerminal size={14} />管理脚本</button>
      </nav>
      {plan ? <Plan key={JSON.stringify([plan, context.env])} plan={plan} scripts={scripts}
        context={context} edit={() => edit(plan)} remove={() => void remove().catch(failure)} />
        : <Empty icon={Workflow}><strong>{scripts.length ? '把多个启动命令组合成一个服务组' : '先在运行中心保存一条命令'}</strong>
          <span>例如先等数据库开始监听，再启动后端和前端。</span>
          {!scripts.length && <button className="outline" onClick={() => openRun()}>打开运行中心</button>}
        </Empty>}
    </div>
    {draft && <Editor initial={draft} scripts={scripts} save={save} close={() => edit(undefined)} />}
  </div>
}
