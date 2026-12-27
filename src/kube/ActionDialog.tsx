import { useState } from 'react'
import { Modal } from '../ui'
import { parseCommand, validCount, validName } from './commands'
import { errorMessage, resources, validNamespace, type Scope } from './model'

export const actions = {
  describe: '资源详情', logs: '查看日志', status: '发布状态', restart: '重启部署', scale: '扩缩容',
}
export type Action = { action: keyof typeof actions; name?: string; replicas?: string; resource?: string }
type Props = {
  initial: Action; target: Scope; cluster: string; production: boolean
  close: () => void; submit: (command: string, run: boolean) => void
}

export default function ActionDialog({ initial, target, cluster, production, close, submit }: Props) {
  const { action } = initial
  const [name, setName] = useState(initial.name ?? '')
  const [kind, setKind] = useState(initial.resource ?? 'pods')
  const [replicas, setReplicas] = useState(initial.replicas ?? '')
  const [tail, setTail] = useState('200')
  const [container, setContainer] = useState('')
  const [previous, setPrevious] = useState(false)
  const [timestamps, setTimestamps] = useState(false)
  const logs = action === 'logs'
  const change = action === 'restart' || action === 'scale'
  const label = logs ? 'Pod 名称' : action === 'describe' ? '资源名称' : '部署名称'
  const object = name.trim()
  const options = [tail && `--tail=${tail}`, container.trim() && `-c ${container.trim()}`,
    previous && '--previous', timestamps && '--timestamps'].filter(Boolean)
  const command = {
    describe: `describe ${kind} ${object}`,
    logs: ['logs', object, ...options].join(' '),
    status: `rollout status deployment/${object} --watch=false`,
    restart: `rollout restart deployment/${object}`,
    scale: `scale deployment/${object} --replicas=${replicas}`,
  }[action]
  let warning = ''
  if (!object) warning = `请输入${label}`
  else if (!validName(object)) warning = '请填写有效的资源名称'
  else if (logs && container.trim() && !validNamespace(container.trim())) warning = '请填写有效的容器名称'
  else if (logs && tail && !validCount(tail)) warning = '行数应为 0 至 2147483647 之间的整数'
  else if (action === 'scale' && !validCount(replicas)) warning = '目标副本数应为 0 至 2147483647 之间的整数'
  else {
    try { parseCommand(command) } catch (reason) { warning = errorMessage(reason) }
  }

  return <Modal title={actions[action]} close={close}>
    <form className="kube-dialog stack" onSubmit={event => { event.preventDefault(); if (!warning) submit(command, true) }}>
      <div className="kube-destination">
        {production && <strong className="danger">Production · </strong>}
        集群 <bdi>{cluster}</bdi> · 上下文 <bdi>{target.context}</bdi> · 命名空间 <bdi>{target.namespace}</bdi>
      </div>
      {action === 'describe' && <label>资源类型
        <select value={kind} onChange={event => setKind(event.target.value)}>
          {resources.map(([type, title]) => <option key={type} value={type}>{title} · {type}</option>)}
        </select>
      </label>}
      <label>{label}
        <input autoFocus className="mono" required value={name} data-testid="kube-name" autoComplete="off"
          spellCheck={false} placeholder={logs ? '例如 api-0' : '例如 api'} onChange={event => setName(event.target.value)} />
      </label>
      {logs && <>
        <div className="row">
          <label className="grow">容器名称（可选）
            <input className="mono" value={container} spellCheck={false} onChange={event => setContainer(event.target.value)} />
          </label>
          <label className="grow">末尾行数（可选）
            <input className="mono" inputMode="numeric" value={tail} onChange={event => setTail(event.target.value)} />
          </label>
        </div>
        <div className="row">
          <label className="row"><input type="checkbox" checked={previous}
            onChange={event => setPrevious(event.target.checked)} />上一次运行</label>
          <label className="row"><input type="checkbox" checked={timestamps}
            onChange={event => setTimestamps(event.target.checked)} />显示时间戳</label>
        </div>
      </>}
      {action === 'scale' && <label>目标副本数
        <input required inputMode="numeric" className="mono" value={replicas} data-testid="kube-replicas"
          placeholder="非负整数" onChange={event => setReplicas(event.target.value)} />
      </label>}
      <code className="kube-preview" aria-live="polite">{warning || `kubectl ${command}`}</code>
      {change && <p className={production || (action === 'scale' && /^0+$/.test(replicas)) ? 'danger' : 'kube-warn'}>
        {action === 'scale' && /^0+$/.test(replicas) ? '缩至 0 将停止该部署的全部副本。' : '此操作将变更部署。'}
        提交后还需在系统窗口确认。
      </p>}
      <div className="row">
        <button type="button" onClick={close}>取消</button><span className="grow" />
        <button type="button" className="outline" disabled={!!warning} onClick={() => submit(command, false)}>填入命令</button>
        <button type="submit" className="primary" data-testid="kube-confirm" disabled={!!warning}>{change ? '确认变更' : '运行'}</button>
      </div>
    </form>
  </Modal>
}
