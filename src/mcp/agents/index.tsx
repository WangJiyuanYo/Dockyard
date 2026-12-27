import { useRef } from 'react'
import { Link2, PanelBottomClose, Plus, RefreshCw } from 'lucide-react'
import { useStore } from '../../store'
import AgentDetails, { type Sharing } from './Details'
import AgentEditor from './Editor'
import { maxAgents, newDraft } from './model'
import type { useAgents } from './useAgents'
import './agents.css'

type Props = ReturnType<typeof useAgents> & Sharing

export default function Agents(props: Props) {
  const { agents, selectedId, busy, error, loadError, show, edit, refresh } = props
  const projects = useStore(state => state.data.projects)
  const currentId = useStore(state => state.data.current)
  const current = projects.find(project => project.id === currentId)
  const nameRef = useRef<HTMLInputElement>(null)
  const selected = agents?.find(agent => agent.id === selectedId) ?? agents?.[0]
  const draft = props.draft ?? (agents && !agents.length ? newDraft(agents) : undefined)
  const full = !!agents && agents.length >= maxAgents
  const add = () => {
    if (draft?.id === null) nameRef.current?.focus()
    else if (agents) edit(newDraft(agents))
  }
  return <section className="mh-agents" data-testid="agents-page" aria-label="常驻 Agent" aria-busy={busy}>
    <aside className="agents-sidebar">
      <div className="row">
        <button className="outline grow" data-testid="agent-add" onClick={add} disabled={!agents || busy || full}>
          <Plus />新增 Agent</button>
        <button className="icon" onClick={refresh} disabled={busy} aria-label="刷新 Agent 列表" title="刷新列表">
          <RefreshCw /></button>
      </div>
      {agents && <small>{agents.length} / {maxAgents} 个 Agent{full && ' · 已达上限'}</small>}
      <div className="agents-list">
        {agents?.map(agent => <button key={agent.id} data-testid="agent-row" className="mh-option" disabled={busy}
          aria-pressed={agent.id === (draft ? draft.id : selected?.id)} title={agent.name} onClick={() => show(agent.id)}>
          <span className={`mh-dot ${agent.error ? 'error' : agent.running ? 'ready' : ''}`} />
          <span className="grow">
            <strong>{agent.name}</strong>
            <small>{agent.port} · {agent.error ? '出错' : agent.running ? '运行中' : '已停止'}</small>
          </span>
          {agent.linked && <Link2 aria-label="已接入共享" />}
        </button>)}
        {agents && !agents.length && <small>每个 Agent 使用独立的固定端口、令牌和项目权限。</small>}
      </div>
      {agents?.some(agent => agent.running) && <button className="outline agent-tray" data-testid="agent-background"
        title="隐藏窗口并保持 MCP 运行，点击系统托盘图标恢复" disabled={busy} onClick={props.background}>
        <PanelBottomClose />收起到托盘
      </button>}
    </aside>
    <div className="agents-work" key={draft ? `draft-${draft.id}` : selected?.id}>
      {loadError && <p role="alert">刷新失败，正在重试。{loadError}</p>}
      {error && <p role="alert">{error}</p>}
      {!agents && !loadError && <p className="muted">正在读取 Agent…</p>}
      {draft && agents ? <AgentEditor draft={draft} agents={agents} projects={projects} current={current}
        nameRef={nameRef} busy={busy} edit={edit} save={props.save} />
        : selected && <AgentDetails {...props} agent={selected} projects={projects} current={current} />}
    </div>
  </section>
}
