import { memo, useEffect, useState } from 'react'
import {
  Activity, Box, Boxes, CircleStop, FileSearch, Layers, ListChecks, Network, Play, RefreshCw, Scaling,
  ScrollText, Server, Share2, SquareTerminal, TriangleAlert, Unplug, Workflow, X,
} from 'lucide-react'
import type { Project } from '../model'
import { openMcp } from '../store'
import { Empty } from '../ui'
import ActionDialog, { actions, type Action } from './ActionDialog'
import { commandHint, parseCommand } from './commands'
import ConnectForm from './ConnectForm'
import Connections from './Connections'
import { errorMessage, productionRisk, resources, scopeFor, validNamespace, type Connection } from './model'
import Output from './Output'
import { useKubeSession } from './session'
import { useKube } from './useKube'
import { VersionStatus } from './Versions'
import '../connection-layout.css'
import './kube.css'

const icons = {
  pods: Box, deployments: Layers, services: Network, events: Activity, namespaces: Boxes, nodes: Server,
  statefulsets: Layers, daemonsets: Boxes, replicasets: Layers, jobs: ListChecks, ingresses: Workflow,
}
const shortcuts = { describe: FileSearch, logs: ScrollText, status: Activity, restart: RefreshCw, scale: Scaling }
type Props = { project?: Project; active: boolean }
type WorkspaceProps = { kube: ReturnType<typeof useKube>; connection: Connection; active: boolean; production: boolean }

export function Workspace({ kube, connection, active, production }: WorkspaceProps) {
  const { settings, target, namespaces, switchScope, execution, error, setError, run, cancel } = kube
  const selected = target ?? settings
  const [namespace, setNamespace] = useState(selected.namespace)
  const [command, setCommand] = useState(execution?.command ?? 'get pods')
  const [dialog, setDialog] = useState<Action>()
  const context = connection.contexts.find(item => item.name === selected.context && item.name.trim())
  const dirty = !!target && namespace !== target.namespace
  const busy = !!execution?.pending
  const locked = !active || busy || dirty || !target
  const [verb, resource] = execution?.command.split(' ') ?? []
  const kind = verb === 'get' || verb === 'describe' ? resource : undefined
  const suggestions = new Set(['default', ...namespaces, context?.namespace].filter(value => value && validNamespace(value)))

  useEffect(() => { if (!active) setDialog(undefined) }, [active])

  function execute(input: string) {
    if (locked) return
    try {
      const parsed = parseCommand(input)
      setError('')
      if (parsed.change) setDialog(parsed.change)
      else void run(parsed.command)
    } catch (reason) { setError(errorMessage(reason)) }
  }

  return <>
    <div className="kube-scope">
      <label>上下文
        <select value={context?.name ?? ''} data-testid="kube-context" disabled={!active || busy}
          onChange={event => {
            const next = connection.contexts.find(item => item.name === event.target.value)
            if (next) switchScope(scopeFor(next))
          }}>
          {!context && <option value="" disabled>选择上下文</option>}
          {connection.contexts.filter(item => item.name.trim()).map(item =>
            <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
      </label>
      <form onSubmit={event => {
        event.preventDefault()
        if (target && dirty && validNamespace(namespace)) switchScope({ context: target.context, namespace })
      }}>
        <label htmlFor="kube-namespace">命名空间{dirty && <small> · 当前为 {target.namespace}</small>}</label>
        <div className="row">
          <input id="kube-namespace" data-testid="kube-namespace" className="grow mono" value={namespace}
            list="kube-namespaces" placeholder="输入名称后按 Enter 切换" spellCheck={false} autoComplete="off"
            disabled={!active || busy || !target} aria-invalid={dirty && !validNamespace(namespace)}
            onChange={event => setNamespace(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape' && target) setNamespace(target.namespace) }} />
          <datalist id="kube-namespaces">{[...suggestions].map(name => <option key={name} value={name} />)}</datalist>
          {dirty && <>
            <button className="outline" data-testid="kube-switch" disabled={!validNamespace(namespace)}>切换</button>
            <button type="button" className="icon" aria-label="放弃切换" onClick={() => setNamespace(target.namespace)}><X /></button>
          </>}
        </div>
      </form>
      <div className="kube-cluster muted">
        <span>集群</span>
        <div className="row"><Server size={14} /><bdi className="mono" title={context?.cluster}>{context?.cluster || '—'}</bdi></div>
      </div>
    </div>
    <VersionStatus kube={kube} active={active} />
    {dirty && !validNamespace(namespace) && <p className="kube-error danger" role="alert">
      命名空间须为 1 至 63 个小写字母、数字或连字符，首尾不能是连字符。
    </p>}
    {!context ? <Empty icon={Boxes}>当前配置没有选中的上下文，请先选择。</Empty> : target &&
      <div className="kube-workspace grow">
        <nav className="kube-resources" aria-label="常用资源">
          <h3>资源查询</h3>
          {resources.map(([type, label]) => {
            const Icon = icons[type]
            const query = `get ${type}`
            return <button key={type} title={`kubectl ${query}`} aria-pressed={kind === type}
              className={kind === type ? 'selected' : ''} data-testid={`kube-get-${type}`} disabled={locked}
              onClick={() => { setCommand(query); execute(query) }}><Icon size={15} />{label}</button>
          })}
        </nav>
        <div className="kube-console stack">
          <div className="kube-actions row">
            {(Object.keys(shortcuts) as Action['action'][]).map(action => {
              const Icon = shortcuts[action]
              return <button key={action} data-testid={`kube-${action}`} disabled={locked}
                onClick={() => setDialog({ action, resource: kind })}><Icon size={14} />{actions[action]}</button>
            })}
          </div>
          <form className="kube-command row" onSubmit={event => { event.preventDefault(); execute(command) }}>
            <div className="row grow">
              <SquareTerminal size={16} />
              <input className="mono grow" aria-label="kubectl 命令" data-testid="kube-command" value={command}
                placeholder="get pods -o wide" spellCheck={false} autoComplete="off" disabled={locked}
                onPaste={event => {
                  if (/[\r\n]/.test(event.clipboardData.getData('text'))) {
                    event.preventDefault()
                    setError('每次只能粘贴一条单行命令。')
                  }
                }}
                onChange={event => setCommand(event.target.value)} />
            </div>
            {busy ? <button type="button" className="outline danger" data-testid="kube-cancel"
              disabled={execution?.pending === 'cancelling'} onClick={() => void cancel()}><CircleStop size={15} />取消</button>
              : <button className="primary" data-testid="kube-run" disabled={locked || !command.trim()}><Play size={14} />运行</button>}
          </form>
          <small className="kube-help"><code>{commandHint(command)}</code> · 可省略 kubectl 前缀，按 Enter 运行</small>
          <Output key={busy ? 'pending' : 'result'} active={active} execution={execution} error={error} />
        </div>
        {active && dialog && <ActionDialog initial={dialog} target={target} cluster={context.cluster}
          production={production} close={() => setDialog(undefined)} submit={(value, immediately) => {
            setDialog(undefined)
            setCommand(value)
            setError('')
            if (immediately && !locked) void run(value)
          }} />}
      </div>}
  </>
}

export default memo(function Kubernetes({ project, active }: Props) {
  return <KubePanel key={`${project?.id}/${project?.env}`} project={project} active={active} />
})

function KubePanel({ project, active }: Props) {
  const kube = useKube(project, active)
  const { selected, settings, connection, task, disconnecting, disconnect, versionError } = kube
  const production = project?.env === 'Production' || !!settings.production || productionRisk(
    settings.context, settings.namespace, connection?.contexts.find(item => item.name === settings.context)?.cluster,
  )
  const verified = useKubeSession(state => state.targets.some(item => item.session === connection?.session))
  const hasTargets = useKubeSession(state => state.targets.length > 0)
  const status = disconnecting ? '断开中…' : task?.kind === 'connect' ? '连接中…'
    : task?.kind === 'match' ? '检测版本中…' : versionError.includes('取消') ? '已取消检测' : versionError ? '版本检测失败'
    : !connection ? '未连接' : verified ? '已连接' : '已载入配置'
  return <section className="connection-page" data-testid="kube-page" aria-label="Kubernetes 工作区" hidden={!active}>
    <div className="connection-layout with-connections">
      <Connections kube={kube} active={active} productionEnvironment={project?.env === 'Production'} />
      <div className="dy-kube connection-content">
        <div className="kube-wrap stack">
          <header className="kube-title row">
            <h1>Kubernetes</h1>
            <span className="kube-project muted grow" title={project?.name}>{project?.name ?? '独立连接'}</span>
            {(project || production) && <span className={`kube-env row ${production ? 'danger' : 'accent'}`} data-testid="kube-env">
              {production && <TriangleAlert size={14} />}{production ? 'Production' : project?.env}
            </span>}
            <span className={`kube-state row ${verified ? 'accent' : 'muted'}`} role="status">
              {status}
            </span>
            {hasTargets && <button className="outline" data-testid="kube-share" title="配置 MCP 对外共享"
              onClick={() => openMcp('dockyard:share')}><Share2 size={14} />MCP 共享</button>}
            {connection && <button className="outline" data-testid="kube-disconnect" onClick={() => void disconnect()}>
              <Unplug size={14} />断开连接
            </button>}
          </header>
          <div className="kube-panel stack grow" id="kube-current" role="tabpanel" aria-labelledby={`kube-tab-${selected.id}`} key={selected.id}>
            {connection ? <Workspace key={`${settings.context}/${settings.namespace}`} active={active} production={production}
              connection={connection} kube={kube} /> : <ConnectForm active={active} project={!!project} production={project?.env === 'Production'} kube={kube} />}
          </div>
        </div>
      </div>
    </div>
  </section>
}
