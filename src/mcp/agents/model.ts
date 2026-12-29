import type { Project } from '../../model'
import { maxSharePort, minSharePort, type Published } from '../share/model'

export type AgentProject = Pick<Project, 'id' | 'name' | 'env'>
export type AgentConfig = {
  id: string | null
  name: string
  port: number
  projectIds: string[]
  ports: boolean
  enabled: boolean
}
export type Agent = AgentConfig & Pick<Published, 'url' | 'tools' | 'calls'> & {
  id: string
  running: boolean
  error: string
  linked: boolean
}
export type AgentDraft = Omit<AgentConfig, 'port'> & { port: string }
export type AgentAction = 'start' | 'stop' | 'rotate' | 'remove' | 'link' | 'unlink'

export const maxAgents = 16
export const maxProjects = 24
export const maxNameLength = 48

export function newDraft(agents: Agent[]): AgentDraft {
  const used = new Set(agents.map(agent => agent.port))
  let port = 18643
  while (used.has(port)) port++
  return { id: null, name: '', port: String(port), projectIds: [], ports: false, enabled: true }
}

function validProjects(ids: string[], projects: AgentProject[]) {
  const available = new Set(projects.map(project => project.id))
  return [...new Set(ids)].filter(id => available.has(id))
}

export function editDraft(agent: Agent, projects: AgentProject[]): AgentDraft {
  const { id, name, port, projectIds, ports, enabled } = agent
  return { id, name, port: String(port), projectIds: validProjects(projectIds, projects), ports, enabled }
}

export function prepareAgent(draft: AgentDraft, projects: AgentProject[], agents: Agent[]) {
  const { id, ports, enabled } = draft
  const name = draft.name.trim()
  const port = Number(draft.port)
  const projectIds = validProjects(draft.projectIds, projects)
  const nameError = [...name].length > maxNameLength || /[\p{Cc}\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(name)
    ? `名称需要 1–${maxNameLength} 个可见字符` : ''
  const portError = !/^\d+$/.test(draft.port) || port < minSharePort || port > maxSharePort
    ? `请输入 ${minSharePort}–${maxSharePort} 的整数端口`
    : agents.some(agent => agent.id !== id && agent.port === port) ? '此端口已分配给其他 Agent' : ''
  const error = id === null && agents.length >= maxAgents ? `最多创建 ${maxAgents} 个 Agent`
    : id !== null && !agents.some(agent => agent.id === id) ? '此 Agent 已删除，请取消编辑'
    : nameError || portError || (projectIds.length > maxProjects ? `最多选择 ${maxProjects} 个项目` : '')
  const config: AgentConfig | null = !error && name && projectIds.length
    ? { id, name, port, projectIds, ports, enabled } : null
  return { config, projectIds, error, nameError, portError }
}

export function agentCounts(agents: Agent[]) {
  return {
    agentCount: agents.filter(agent => agent.running).length,
    agentIssues: agents.filter(agent => agent.error).length,
  }
}

export function linkOptions(agent: Agent, current: AgentProject | undefined, sharedTools?: string[]) {
  const tools = sharedTools?.filter(tool => /^(dockyard_ssh_|dockyard_kube_|dockyard_http_|upstream_)/.test(tool)) ?? []
  const reason = !agent.running ? '请先启动此 Agent'
    : !current ? '请先选择当前项目'
    : !agent.projectIds.includes(current.id) ? '请先在编辑中勾选当前项目'
    : !sharedTools ? '请先在「对外共享」开启临时共享'
    : !tools.length ? '本次共享未授权 SSH、Kubernetes、HTTP 或上游工具' : ''
  return { tools, reason }
}
