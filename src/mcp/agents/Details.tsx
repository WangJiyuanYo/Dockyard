import { useState } from 'react'
import {
  CircleStop, Copy, History, KeyRound, Link2, Pencil, Play, RotateCw, Trash2, Unlink, Wrench,
} from 'lucide-react'
import { describeError } from '../config'
import { Setup } from '../share'
import { publicText, type Options, type ShareProps } from '../share/model'
import { editDraft, linkOptions, type Agent, type AgentProject } from './model'
import type { useAgents } from './useAgents'

export type Sharing = {
  sharedTools?: string[]
  sharingBusy: boolean
  authorization: ShareProps & { authorize: (id: string, options: Options) => Promise<void> }
}
type Props = Sharing & Pick<ReturnType<typeof useAgents>, 'busy' | 'edit' | 'act' | 'copyClient' | 'refresh'> & {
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
  const { agent, projects, current, sharedTools, sharingBusy, authorization, busy, edit, act, copyClient, refresh } = props
  const { id, name, enabled, running, linked, error } = agent
  const allowed = projects.filter(project => agent.projectIds.includes(project.id))
  const { reason } = linkOptions(agent, current, sharedTools)
  const [selecting, select] = useState(false)
  const [granting, setGranting] = useState(false)
  const [grantError, setGrantError] = useState('')
  const canGrant = running && !!current && agent.projectIds.includes(current.id)
  const grant = async (options: Options) => {
    setGranting(true)
    setGrantError('')
    try {
      await authorization.authorize(id, options)
      await refresh()
      select(false)
    } catch (error) {
      setGrantError(describeError(error))
    } finally {
      setGranting(false)
    }
  }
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
        <h3 className="grow">工具授权</h3>
        {linked ? <button className="outline" data-testid="agent-unlink" disabled={busy}
          onClick={() => act(id, 'unlink')}><Unlink />撤销授权</button> : <>
          {!selecting && <button className="accent" data-testid="agent-grant" disabled={busy || !canGrant}
            onClick={() => { setGrantError(''); select(true) }}><Wrench />授权工具</button>}
          {!!sharedTools && !selecting && <button className="outline" data-testid="agent-link" disabled={busy || sharingBusy || !!reason}
            onClick={() => act(id, 'link')}><Link2 />接入本次共享</button>}
        </>}
      </div>
      <small>{current && `${current.name} · ${current.env} · `}
        {linked ? '已授权 · 切换项目或环境后撤销'
          : !running ? '启动 Agent 后可授权'
          : !canGrant ? '当前项目未加入白名单'
          : 'SSH、Kubernetes、HTTP 和上游工具'}</small>
      {selecting && !linked && canGrant && <div className="mh-share agent-grant-setup">
        <div className="share-content"><Setup {...authorization} agent={name} busy={busy || granting} error={grantError} start={grant}
          cancel={() => select(false)} />
        </div>
      </div>}
    </section>
    <section>
      <h3 className="row"><Wrench />工具列表<small>{agent.tools.length}</small></h3>
      <div className="agent-tags row mh-wrap" data-testid="agent-tools">
        {agent.tools.map(tool => <code key={tool} className="mh-tag">
          {linked && /^(dockyard_ssh_|dockyard_kube_|dockyard_http_|upstream_)/.test(tool)
            && <span className="accent">临时 · </span>}{publicText(tool)}</code>)}
        {!agent.tools.length && <small>暂无可用工具</small>}
      </div>
    </section>
    <Calls calls={agent.calls} />
  </div>
}
