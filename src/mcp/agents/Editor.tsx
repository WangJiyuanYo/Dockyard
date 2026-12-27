import { useState, type Ref } from 'react'
import { Boxes, Check, LoaderCircle, Search } from 'lucide-react'
import { maxSharePort, minSharePort } from '../share/model'
import { maxNameLength, maxProjects, prepareAgent, type Agent, type AgentDraft, type AgentProject } from './model'
import type { useAgents } from './useAgents'

type Props = Pick<ReturnType<typeof useAgents>, 'busy' | 'edit' | 'save'> & {
  draft: AgentDraft
  agents: Agent[]
  projects: AgentProject[]
  current?: AgentProject
  nameRef: Ref<HTMLInputElement>
}

export default function AgentEditor({ draft, projects, current, agents, nameRef, busy, edit, save }: Props) {
  const [query, search] = useState('')
  const { config, projectIds, error, nameError, portError } = prepareAgent(draft, projects, agents)
  const change = (patch: Partial<AgentDraft>) => edit({ ...draft, projectIds, ...patch })
  const filter = query.trim().toLowerCase()
  const visible = projects.filter(project => project.name.toLowerCase().includes(filter))
  const creating = draft.id === null
  return <form className="agent-editor" onSubmit={event => {
    event.preventDefault()
    if (config && !busy) void save(config)
  }}>
    <div className="row mh-wrap">
      <h2 className="grow">{creating ? '新建 Agent' : '编辑 Agent'}</h2>
      <label className="row">
        <input type="checkbox" data-testid="agent-enabled" checked={draft.enabled} disabled={busy}
          onChange={event => change({ enabled: event.target.checked })} />
        随 Dockyard 启动
      </label>
    </div>
    <div className="agent-fields">
      <label>名称
        <input ref={nameRef} data-testid="agent-name" autoComplete="off" disabled={busy} required
          placeholder={`最多 ${maxNameLength} 个字符`} value={draft.name} aria-invalid={!!nameError}
          onChange={event => change({ name: event.target.value })} />
      </label>
      <label>固定端口
        <input type="number" inputMode="numeric" data-testid="agent-port" min={minSharePort} max={maxSharePort}
          step={1} autoComplete="off" value={draft.port} disabled={busy} required aria-invalid={!!portError}
          onChange={event => change({ port: event.target.value })} />
      </label>
    </div>
    {error && <p role="alert">{error}</p>}
    <section aria-label="项目摘要权限">
      <div className="row mh-wrap">
        <h3 className="row grow"><Boxes />项目摘要<small>跨项目只读</small></h3>
        <small>至少选 1 个 · 已选 {projectIds.length} / {maxProjects}</small>
      </div>
      {(projects.length > 8 || query) && <label className="row mh-search">
        <Search /><input type="search" placeholder="搜索项目" aria-label="搜索项目" value={query}
          onChange={event => search(event.target.value)} />
      </label>}
      <div className="agent-projects">
        {visible.map(project => {
          const checked = projectIds.includes(project.id)
          return <label className="row" key={project.id} title={`${project.name} · ${project.id}`}>
            <input type="checkbox" data-testid={`agent-project-${project.id}`} checked={checked}
              disabled={busy || (!checked && projectIds.length >= maxProjects)}
              onChange={event => change({ projectIds: event.target.checked
                ? [...projectIds, project.id] : projectIds.filter(id => id !== project.id) })} />
            <span className="grow">{project.name}</span>
            <small>{current?.id === project.id && '当前 · '}{project.env}</small>
          </label>
        })}
        {!visible.length && <small>{projects.length ? '没有匹配的项目' : '请先在项目栏添加项目'}</small>}
      </div>
    </section>
    <label className="row mh-wrap">
      <input type="checkbox" data-testid="agent-ports" checked={draft.ports} disabled={busy}
        onChange={event => change({ ports: event.target.checked })} />
      本机端口查询<small>允许查询监听地址、PID 和进程名</small>
    </label>
    <div className="agent-submit row mh-wrap">
      <small className="grow">{creating ? '仅限本机访问' : '保存后令牌不变'}</small>
      {!!agents.length && <button type="button" disabled={busy} onClick={() => edit()}>取消</button>}
      <button type="submit" className="primary" data-testid="agent-save" disabled={busy || !config}>
        {busy ? <LoaderCircle className="mh-spin" /> : <Check />}
        {draft.enabled ? '保存并启动' : creating ? '仅保存' : '保存并停用'}
      </button>
    </div>
  </form>
}
