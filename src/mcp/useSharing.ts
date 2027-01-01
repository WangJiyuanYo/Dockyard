import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useKubeSession } from '../kube/session'
import { useSshTarget } from '../ssh/target'
import { notify } from '../bridge'
import { current, set, useStore } from '../store'
import { prepareRequest } from '../http/model'
import type { Project } from '../model'
import { describeError } from './config'
import type { McpContext, Server } from './model'
import type { useConnections } from './connections'
import { coversKube, workspaceSummary, type Options, type Published, type ShareProps } from './share/model'

type Connections = ReturnType<typeof useConnections>['connections']
type Grant = { scope: string; options: Options; name: string; http: ReturnType<typeof prepareHttp> }
const revoke = (scope: string) => invoke<void>('share_stop', { scope })
const revokeAgent = (id: string, scope: string) => invoke<void>('agent_revoke', { id, scope })

export function prepareHttp(project: Project | undefined, selected: Options['http'] = []) {
  return selected.map(({ id, name, method, includeBody }) => {
    const template = project?.requests?.find(item => item.id === id)
    if (!template || template.name !== name || template.method !== method) {
      throw new Error('已选 HTTP 请求发生变化，请重新选择。')
    }
    const request = prepareRequest(template, project, id)
    return { name, method, includeBody, request: { ...request, timeoutMs: Math.min(request.timeoutMs, 30_000) } }
  })
}

function retainsHttp(project: Project | undefined, grant: Grant) {
  if (!grant.http.length) return true
  try {
    return JSON.stringify(prepareHttp(project, grant.options.http)) === JSON.stringify(grant.http)
  } catch {
    return false
  }
}

export function useSharing(context: McpContext, servers: Server[], connections: Connections, visible: boolean) {
  const kube = useKubeSession(state => state.targets)
  const ssh = useSshTarget(state => state.target)
  const sshTargets = useSshTarget(state => state.targets)
  const project = useStore(state => current(state.data))
  const httpProject = project?.id === context.projectId && project.env === context.env ? project : undefined
  const httpChoices = useMemo(() => httpProject && (httpProject.requests ?? []).map(({ id, name, method }) => ({ id, name, method })), [httpProject])
  const [published, publish] = useState<ShareProps['published']>(null)
  const [busy, pending] = useState(false)
  const [error, failure] = useState('')
  const grant = useRef<Grant | null>(null)
  const agentGrants = useRef(new Map<string, Grant>())
  const choices = useMemo(() => servers.flatMap(server => {
    const live = connections[server.id]
    return server.enabled && live?.status === 'ready' ? live.catalog.tool.map(tool => ({
      server: server.name, session: live.id, name: tool.name, description: tool.description,
    })) : []
  }), [servers, connections])
  const summary = useMemo(() => workspaceSummary(context), [context.name, context.env, context.stack, context.branch, context.commit, context.changes])
  const clear = useCallback(() => {
    grant.current = null
    set({ sharing: false })
    publish(null)
    pending(false)
  }, [])
  const stop = useCallback(async (message = '') => {
    const current = grant.current
    if (!current) return
    pending(true)
    try {
      await revoke(current.scope)
      if (grant.current !== current) return
      clear()
      failure('')
      if (message) notify(message)
    } catch (error) {
      if (grant.current === current) {
        failure(`未能确认共享已停止，请重试或退出工作台。${describeError(error)}`)
        pending(false)
      }
    }
  }, [clear])
  const start: ShareProps['start'] = async (options) => {
    if (grant.current) return
    let http: ReturnType<typeof prepareHttp>
    try {
      http = prepareHttp(httpProject, options.http)
    } catch (error) {
      failure(describeError(error))
      return
    }
    const current = { scope: crypto.randomUUID(), options, name: context.name, http }
    grant.current = current
    pending(true)
    failure('')
    try {
      const result = await invoke<Published>('share_start', {
        scope: current.scope, options: {
          ...options, workspace: options.workspace ? summary : null,
          tools: options.tools.map(({ session, name }) => ({ session, name })),
          ...(http.length && { http }),
        },
      })
      if (grant.current !== current) {
        await revoke(current.scope)
        return
      }
      publish({ ...result, kube: options.kube, ssh: options.ssh, ssh_servers: options.ssh_servers, http: options.http })
      set({ sharing: true })
      pending(false)
    } catch (error) {
      if (grant.current === current) {
        clear()
        failure(describeError(error))
      }
    }
  }

  const authorize = async (id: string, options: Options) => {
    const http = prepareHttp(httpProject, options.http)
    const current = { scope: crypto.randomUUID(), options, name: context.name, http }
    agentGrants.current.set(id, current)
    try {
      await invoke('agent_authorize', {
        id, scope: current.scope, project: context.projectId, environment: context.env,
        options: { ...options, port: 0, workspace: null, ports: false, http,
          tools: options.tools.map(({ session, name }) => ({ session, name })) },
      })
      if (agentGrants.current.get(id) !== current) await revokeAgent(id, current.scope)
    } catch (error) {
      if (agentGrants.current.get(id) === current) agentGrants.current.delete(id)
      throw error
    }
  }

  useLayoutEffect(() => {
    const close = () => {
      for (const [id, item] of agentGrants.current) {
        void revokeAgent(id, item.scope).catch(() => notify('无法确认 Agent 授权已撤销，请停止对应 Agent'))
      }
      agentGrants.current.clear()
      const current = grant.current
      if (!current) return
      grant.current = null
      set({ sharing: false })
      void revoke(current.scope).catch(() => notify('无法确认共享已停止，请退出工作台'))
    }
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('pagehide', close)
      close()
    }
  }, [])
  useLayoutEffect(() => {
    const valid = ({ options, ...item }: Grant) => coversKube(kube, options.kube)
      && [options.ssh, ...options.ssh_servers ?? []].every(grant => !grant || sshTargets.some(target => target.session === grant.session))
      && retainsHttp(httpProject, { ...item, options })
      && options.tools.every(tool => choices.some(item => item.session === tool.session && item.name === tool.name))
    for (const [id, item] of agentGrants.current) {
      if (valid(item)) continue
      agentGrants.current.delete(id)
      void revokeAgent(id, item.scope).catch(() => notify('无法确认 Agent 授权已撤销，请停止对应 Agent'))
    }
    const current = grant.current
    if (!current) return
    if (!valid(current) || (current.options.workspace && current.name !== context.name)) {
      void stop('共享范围已变化，已停止 MCP 共享')
    }
  }, [kube, sshTargets, choices, context.name, httpProject, stop])
  const url = published?.url
  useEffect(() => {
    const current = grant.current
    if (!url || !current?.options.workspace) return
    void invoke('share_summary', { scope: current.scope, summary }).catch(() => {
      if (grant.current === current) void stop('摘要更新失败，已停止 MCP 共享')
    })
  }, [url, summary, stop])
  useEffect(() => {
    const current = grant.current
    if (!url || !current || !visible) return
    let disposed = false
    let timer: number
    const tick = async () => {
      try {
        const latest = await invoke<Published | null>('share_status', { scope: current.scope })
        if (disposed || current !== grant.current) return
        if (!latest) {
          clear()
          failure('共享已停止，请重新开启')
          return
        }
        const { kube, ssh, ssh_servers, http } = current.options
        publish({ ...latest, kube, ssh, ssh_servers, http })
      } catch (error) {
        if (!disposed && current === grant.current) failure(describeError(error))
      }
      if (!disposed && current === grant.current) timer = window.setTimeout(tick, 2000)
    }
    void tick()
    return () => { disposed = true; window.clearTimeout(timer) }
  }, [url, visible, clear])
  const shared = published?.ssh
  return {
    project: context.name, env: context.env, kube,
    ssh: shared ? sshTargets.find(target => target.session === shared.session) : ssh, sshTargets, httpChoices,
    choices, published, busy, error, start, stop: () => void stop(), authorize,
  }
}
