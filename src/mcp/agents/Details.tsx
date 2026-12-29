import {
  ArrowUpRight, CircleStop, Copy, History, KeyRound, Link2, Pencil, Play, RotateCw, Trash2, Unlink, Wrench,
} from 'lucide-react'
import { publicText } from '../share/model'
import { editDraft, linkOptions, type Agent, type AgentProject } from './model'
import type { useAgents } from './useAgents'

export type Sharing = { sharedTools?: string[]; sharingBusy: boolean; openShare: () => void }
type Props = Sharing & Pick<ReturnType<typeof useAgents>, 'busy' | 'edit' | 'act' | 'copyClient'> & {
  agent: Agent
  projects: AgentProject[]
  current?: AgentProject
}

function Calls({ calls }: Pick<Agent, 'calls'>) {
  return <section>
    <h3 className="row"><History />本次调用记录<small>{calls.length}</small></h3>
    <ol data-testid="agent-calls">
      {[...calls].sort((left, right) => right.time - left.time).map((call, index) =>
        <li className="agent-call" key={`${call.time}-${index}`}>
          <time>{new Date(call.time).toLocaleTimeString('zh-CN', { hour12: false })}</time>
          <div>
            <code>{publicText(call.tool)}</code>
            {(call.target || call.namespace) && <small>{[
              call.target && `目标 ${publicText(call.target)}`,
              call.namespace && `命名空间 ${publicText(call.namespace)}`,
            ].filter(Boolean).join(' · ')}</small>}
          </div>
          <span className={call.ok ? 'mh-good' : 'mh-error'}>{call.ok ? '成功' : '失败'}</span>
          <span>{call.durationMs} ms</span>
        </li>)}
      {!calls.length && <li className="muted">本次暂无调用记录</li>}
    </ol>
  </section>
}

export default function AgentDetails(props: Props) {
  const { agent, projects, current, sharedTools, sharingBusy, openShare, busy, edit, act, copyClient } = props
  const { id, name, enabled, running, linked, error } = agent
  const allowed = projects.filter(project => agent.projectIds.includes(project.id))
  const { reason, tools } = linkOptions(agent, current, sharedTools)
  return <div className="agent-details">
    <header>
      <div className="agent-actions row mh-wrap">
        <h2 className="grow">{name}</h2>
        {!running && <button className="primary" data-testid="agent-start" disabled={busy} title="启动并开启自启"
          onClick={() => act(id, 'start')}><Play />启动</button>}
        {(running || enabled) && <button className="outline" data-testid="agent-stop" disabled={busy}
          title="停止并关闭自动启动" onClick={() => act(id, 'stop')}>
          <CircleStop />{running ? '停止' : '关闭自启'}</button>}
        <button data-testid="agent-edit" disabled={busy} onClick={() => edit(editDraft(agent, projects))}><Pencil />编辑</button>
        <button className="danger" data-testid="agent-remove" disabled={busy} onClick={() => act(id, 'remove')}><Trash2 />删除</button>
      </div>
      <div className="row mh-wrap">
        <span className={running ? 'mh-good' : 'muted'}>{running ? '运行中' : '已停止'}</span>
        <small>{enabled ? '随 Dockyard 启动' : '自启已关闭'}{running && enabled && ' · 停止时关闭自启'}</small>
      </div>
      {running && enabled && <small>下次用 <code>Dockyard.exe --tray</code> 启动，仅运行 MCP，打开工作台时再加载界面。</small>}
      {error && <p role="alert">{publicText(error)}</p>}
    </header>
    <section className="agent-client">
      <code>{publicText(agent.url)}</code>
      <div className="agent-actions row mh-wrap">
        <button className="outline" data-testid="agent-copy-config" disabled={busy || !agent.url}
          onClick={() => copyClient(agent, 'config')}><Copy />复制配置</button>
        <button data-testid="agent-copy-token" disabled={busy} onClick={() => copyClient(agent, 'token')}>
          <KeyRound />复制令牌</button>
        <button data-testid="agent-rotate" disabled={busy} onClick={() => act(id, 'rotate')}><RotateCw />重置令牌</button>
        <small>配置含令牌，仅交给可信客户端</small>
      </div>
    </section>
    <section>
      <div className="row mh-wrap">
        <h3>项目摘要<small> · 只读</small></h3>
        <small>本机端口查询{agent.ports ? '已开启' : '已关闭'}</small>
      </div>
      <div className="agent-tags row mh-wrap">
        {allowed.map(project => <span className="mh-tag" key={project.id} title={project.id}>{project.name}</span>)}
        {allowed.length < agent.projectIds.length && <small className="mh-warning">已删除的项目不再授权，请编辑白名单</small>}
      </div>
    </section>
    <section>
      <div className="agent-actions row mh-wrap">
        <h3 className="grow">临时授权</h3>
        <button className="accent" data-testid="agent-open-share" disabled={busy || sharingBusy} onClick={openShare}>
          {sharedTools ? '查看共享' : '开启临时共享'}<ArrowUpRight /></button>
        {linked ? <button className="outline" data-testid="agent-unlink" disabled={busy}
          onClick={() => act(id, 'unlink')}><Unlink />撤销接入</button>
          : <button className="outline" data-testid="agent-link" disabled={busy || sharingBusy || !!reason}
            onClick={() => act(id, 'link')}><Link2 />接入本次共享</button>}
      </div>
      <small>{current && `${current.name} · ${current.env} · `}
        {linked ? '已接入，停止共享时自动撤销' : reason || `可临时接入 ${tools.length} 个工具`}</small>
      {!linked && <small>可接入本次共享的 SSH、Kubernetes、HTTP 和上游工具。</small>}
    </section>
    <section>
      <h3 className="row"><Wrench />工具列表<small>{agent.tools.length}</small></h3>
      <div className="agent-tags row mh-wrap" data-testid="agent-tools">
        {agent.tools.map(tool => <code key={tool} className="mh-tag">
          {linked && tools.includes(tool) && <span className="accent">临时 · </span>}{publicText(tool)}</code>)}
        {!agent.tools.length && <small>暂无可用工具</small>}
      </div>
    </section>
    <Calls calls={agent.calls} />
  </div>
}
