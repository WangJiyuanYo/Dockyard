import type { KubeTarget } from '../../kube/session'
import type { SshTarget } from '../../ssh/target'
import { mask, pretty } from '../config'
import type { McpContext } from '../model'

export function workspaceSummary(context: McpContext) {
  const { name, env, branch, commit, changes = 0, stack = [] } = context
  return { name, env, stack, branch, commit, changes }
}

const kubeBaseTools = ['dockyard_kube_get', 'dockyard_kube_targets', 'dockyard_kube_overview']
export const kubePermissions = [
  {
    key: 'diagnostics', label: '诊断', detail: '日志、资源详情、事件、镜像、发布状态和更多工作负载',
    tools: ['dockyard_kube_describe', 'dockyard_kube_logs', 'dockyard_kube_events', 'dockyard_kube_images', 'dockyard_kube_rollout_status'],
  },
  {
    key: 'clusterRead', label: '集群级读取', detail: '列出整个集群的命名空间和节点',
    tools: ['dockyard_kube_namespaces', 'dockyard_kube_nodes'],
  },
  {
    key: 'changes', label: '变更', detail: '重启、扩缩容。每次在系统窗口确认，生产环境需二次确认',
    tools: ['dockyard_kube_restart', 'dockyard_kube_scale'],
  },
] as const

export type KubePermissions = Record<typeof kubePermissions[number]['key'], boolean>
type KubeScope = Pick<KubeTarget, 'session' | 'context' | 'namespace'>
export type KubeGrant = KubeScope & Pick<KubeTarget, 'label'> & KubePermissions
export const kubeKey = ({ session, context, namespace }: KubeScope) => JSON.stringify([session, context, namespace])

export function kubeTools(grants: KubeGrant[]) {
  if (!grants.length) return []
  const tools = new Set(kubeBaseTools)
  for (const { key, tools: names } of kubePermissions) {
    if (grants.some(grant => grant[key])) names.forEach(name => tools.add(name))
  }
  return [...tools]
}

export function coversKube(targets: KubeTarget[], grants: KubeGrant[]) {
  const verified = new Set(targets.map(kubeKey))
  return grants.every(grant => verified.has(kubeKey(grant)))
}

export type Published = {
  url: string
  token: string
  tools: string[]
  calls: { time: number; tool: string; ok: boolean; durationMs: number; target?: string; namespace?: string }[]
}

export type Choice = { session: string; server: string; name: string; description?: string }
export type SshGrant = { session: string; java: boolean; paths: boolean; docker: boolean }
export type HttpChoice = { id: string; name: string; method: string }
type HttpGrant = HttpChoice & { includeBody: boolean }

export function sshGrant(target?: SshTarget | null, selected?: SshGrant): SshGrant | undefined {
  if (!target || !selected || selected.session !== target.session || !(selected.java || selected.docker)) return
  const { java, docker, paths } = selected
  return { session: target.session, java, docker, paths: java && paths }
}

export type Options = {
  port: number
  workspace: boolean
  ports: boolean
  kube: KubeGrant[]
  ssh?: SshGrant
  ssh_servers?: SshGrant[]
  http?: HttpGrant[]
  tools: Choice[]
}

export type ShareProps = {
  project: string
  env: string
  kube: KubeTarget[]
  ssh?: SshTarget | null
  sshTargets?: SshTarget[]
  httpChoices?: HttpChoice[]
  choices: Choice[]
  published: (Published & Pick<Options, 'kube' | 'ssh' | 'ssh_servers' | 'http'>) | null
  busy: boolean
  error: string
  openServices?: () => void
  start: (options: Options) => void
  stop: () => void
}

export type Draft = Omit<Options, 'port' | 'tools' | 'kube' | 'ssh' | 'ssh_servers' | 'http'> & {
  port: string
  tools: Set<string>
  kube: Map<string, KubePermissions>
  ssh: Map<string, SshGrant>
  http: Map<string, boolean>
}

export const minSharePort = 1024
export const maxSharePort = 65535
export const maxUpstreamTools = 24

export function initialDraft(project: string, ssh?: SshTarget | null): Draft {
  const workspace = !!project.trim()
  return { port: '18642', workspace: !ssh && workspace, ports: !ssh && !workspace,
    kube: new Map(), ssh: new Map(), http: new Map(), tools: new Set() }
}

export function toggleKube(selected: Draft['kube'], key: string, checked: boolean, permission?: keyof KubePermissions) {
  const next = new Map(selected)
  if (permission) {
    const current = selected.get(key)
    if (current) next.set(key, { ...current, [permission]: checked })
  } else if (checked) {
    next.set(key, { diagnostics: false, clusterRead: false, changes: false })
  } else {
    next.delete(key)
  }
  return next
}

export function retainVerified(draft: Draft, targets: KubeTarget[]): Draft {
  if (!draft.kube.size) return draft
  const verified = new Set(targets.map(kubeKey))
  const kube = new Map([...draft.kube].filter(([key]) => verified.has(key)))
  return kube.size === draft.kube.size ? draft : { ...draft, kube }
}

export const choiceKey = ({ session, server, name }: Choice) => JSON.stringify([session, server, name])

export function searchChoices(choices: Choice[], query: string) {
  const term = query.trim().toLowerCase()
  return choices.filter(({ server, name, description }) =>
    [server, name, description].some(text => text?.toLowerCase().includes(term)))
}

export function prepareShare(draft: Draft, { project, kube, ssh, sshTargets, choices, httpChoices }: Pick<ShareProps, 'project' | 'kube' | 'ssh' | 'sshTargets' | 'choices' | 'httpChoices'>) {
  const port = Number(draft.port)
  const invalidPort = !/^\d+$/.test(draft.port) || (port !== 0 && port < minSharePort) || port > maxSharePort
  const workspace = draft.workspace && !!project.trim()
  const grants = kube.flatMap(target => {
    const permissions = draft.kube.get(kubeKey(target))
    if (!permissions) return []
    const { session, context, namespace, label } = target
    const { diagnostics, clusterRead, changes } = permissions
    return [{ session, context, namespace, label, diagnostics, clusterRead, changes }]
  })
  const tools = choices.filter(choice => draft.tools.has(choiceKey(choice)))
  const selected = (sshTargets ?? (ssh ? [ssh] : [])).flatMap(target => {
    const grant = sshGrant(target, draft.ssh.get(target.session))
    return grant ? [grant] : []
  })
  const http = (httpChoices ?? []).flatMap(choice => draft.http.has(choice.id)
    ? [{ ...choice, includeBody: draft.http.get(choice.id) === true }] : [])
  const sshCount = selected.length ? 2 + Number(selected.some(item => item.java)) + Number(selected.some(item => item.docker)) : 0
  const count = Number(workspace) + Number(draft.ports) + kubeTools(grants).length + tools.length + sshCount + (http.length ? 2 : 0)
  const error = invalidPort ? `请使用 ${minSharePort}–${maxSharePort} 的整数端口，或填 0 自动分配。`
    : tools.length > maxUpstreamTools ? `每次最多共享 ${maxUpstreamTools} 个上游工具，请取消部分勾选。`
      : http.length > 12 ? '每次最多共享 12 个 HTTP 请求。' : ''
  const options: Options | null = error || !count ? null : { port, workspace, ports: draft.ports, kube: grants, tools }
  if (options && selected.length) {
    options.ssh = selected[0]
    if (selected.length > 1) options.ssh_servers = selected.slice(1)
  }
  if (options && http.length) options.http = http
  return { workspace, grants, selected, tools, count, invalidPort, error, options }
}

export function clientConfig(url: string, token = mask) {
  return pretty({ mcpServers: { dockyard: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } })
}

export function publicText(text: string, token?: string) {
  const hidden = token ? text.replaceAll(token, mask) : text
  return hidden.replace(/\bBearer\s+[^\s"']+/gi, `Bearer ${mask}`)
}
