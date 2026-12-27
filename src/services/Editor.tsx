import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { Script } from '../runner/model'
import { Modal } from '../ui'
import { newStep, validatePlan, waits, type ServicePlan, type Step } from './model'

export function Editor({ initial, scripts, save, close }: {
  initial: ServicePlan; scripts: Script[]; save: (plan: ServicePlan) => void; close: () => void
}) {
  const [name, rename] = useState(initial.name)
  const [steps, change] = useState(initial.steps)
  const plan = { ...initial, name: name.trim(), steps }
  const error = validatePlan(plan, scripts)
  function patch(index: number, values: Partial<Step>) {
    change(steps.map((item, position) => position === index ? { ...item, ...values } : item))
  }
  function move(index: number, offset: number) {
    const reordered = [...steps]
    reordered.splice(index + offset, 0, ...reordered.splice(index, 1))
    change(reordered)
  }
  const saved = scripts.filter(script => !script.id.startsWith('suggested:'))
  const choices = (items: Script[]) => items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)
  return <Modal title={initial.name ? '编辑服务组' : '新建服务组'} wide close={close}>
    <form className="stack sv-edit" onSubmit={event => { event.preventDefault(); if (!error) save(plan) }}>
      <input autoFocus aria-label="服务组名称" maxLength={64} value={name} onChange={event => rename(event.target.value)} placeholder="服务组名称，例如 本地联调" />
      <p className="muted">按顺序执行。每一步满足就绪条件后，才会启动下一步。</p>
      <div className="sv-edit-steps dy-scroll">
        {steps.map((step, index) => {
          const script = scripts.find(item => item.id === step.scriptId)
          return <div key={index} className="sv-edit-step stack">
            <div className="row">
              <strong className="sv-index mono">{String(index + 1).padStart(2, '0')}</strong>
              <select className="grow" aria-label={`步骤 ${index + 1} 脚本`} value={step.scriptId} onChange={event => patch(index, { scriptId: event.target.value })}>
                <option value="">请选择脚本</option>
                {!script && step.scriptId && <option value={step.scriptId} disabled>脚本已失效，请重新选择</option>}
                {!!saved.length && <optgroup label="已保存命令">{choices(saved)}</optgroup>}
                {scripts.length > saved.length && <optgroup label="项目建议 · 使用前请审查">{choices(scripts.filter(item => item.id.startsWith('suggested:')))}</optgroup>}
              </select>
              <button type="button" className="icon" title="上移" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp /></button>
              <button type="button" className="icon" title="下移" disabled={index === steps.length - 1} onClick={() => move(index, 1)}><ArrowDown /></button>
              <button type="button" className="icon" title="移除步骤" disabled={steps.length === 1} onClick={() => change(steps.filter((_, position) => position !== index))}><Trash2 /></button>
            </div>
            {script && <pre className="sv-line" title={script.command}>{script.command}</pre>}
            <div className="row flex-wrap">
              <label className="row">就绪条件<select aria-label={`步骤 ${index + 1} 就绪条件`} value={step.wait} onChange={event => patch(index, { wait: event.target.value as Step['wait'] })}>
                {Object.entries(waits).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
              {step.wait === 'port' && <label>端口<input aria-label={`步骤 ${index + 1} 端口`} type="number" min={1} max={65535} value={step.port || ''} onChange={event => patch(index, { port: Number(event.target.value) })} /></label>}
              {step.wait !== 'started' && <label>超时（秒）<input aria-label={`步骤 ${index + 1} 超时`} type="number" min={1} max={600} value={step.timeout || ''} onChange={event => patch(index, { timeout: Number(event.target.value) })} /></label>}
            </div>
          </div>
        })}
      </div>
      <div className="row"><button type="button" className="outline" disabled={steps.length >= 12} onClick={() => {
        change([...steps, newStep()])
        requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('.sv-edit-step:last-child select')?.focus())
      }}><Plus size={14} />添加步骤</button>
        <small className="grow">{error || '保存后可填参数并启动'}</small>
        <button className="primary" disabled={!!error}>保存服务组</button>
      </div>
    </form>
  </Modal>
}
