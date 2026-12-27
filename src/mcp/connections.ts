import { invoke } from '@tauri-apps/api/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { describeError, endpoint, uid, type Json } from './config'
import { kindLabels, targetId, type Kind, type McpContext, type Server } from './model'
import { emptyCatalog, type Catalog, type Item } from './schema'

type Identity = {
  serverInfo?: { name: string; version: string }
  protocolVersion: string
  capabilities: { tools?: object; resources?: object; prompts?: object }
  instructions?: string
}
type Connection = {
  id: string
  status: 'connecting' | 'ready' | 'offline' | 'error' | 'waiting'
  retry?: { attempt: number; seconds: number }
  identity?: Identity
  catalog: Catalog
  busy?: 'request' | 'refresh'
  message?: string
  latency?: number
}

const lists: [Kind, keyof Identity['capabilities'], string][] = [
  ['tool', 'tools', 'tools/list'], ['resource', 'resources', 'resources/list'],
  ['template', 'resources', 'resources/templates/list'], ['prompt', 'prompts', 'prompts/list'],
]

const terminate = (id: string) => invoke('mcp_disconnect', { id }).catch(() => undefined)
const status = (id: string) => invoke<boolean>('mcp_status', { id }).catch(() => false)

type Scope = { servers: Server[]; context: McpContext }
const delays = [2, 4, 8]

export function unchangedServer(before: Scope, after: Scope, serverId: string) {
  if (before.context.projectId !== after.context.projectId || before.context.env !== after.context.env) return false
  const prior = before.servers.find(item => item.id === serverId)
  const next = after.servers.find(item => item.id === serverId)
  if (!prior?.enabled || !next?.enabled || prior.autoReconnect !== next.autoReconnect || prior.timeout !== next.timeout) return false
  try {
    return JSON.stringify(endpoint(prior, before.context)) === JSON.stringify(endpoint(next, after.context))
  } catch { return false }
}

export class ReconnectPlan {
  private attempts = 0
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false

  schedule(resume: () => void) {
    if (this.stopped || this.timer !== undefined || this.attempts >= delays.length) return
    const seconds = delays[this.attempts++]
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.stopped) resume()
    }, seconds * 1000)
    return { attempt: this.attempts, seconds }
  }

  cancel() {
    this.stopped = true
    clearTimeout(this.timer)
  }
}

type View = 'active' | 'inactive' | 'hidden'

export function useConnections(servers: Server[], context: McpContext, view: View) {
  const sessions = useRef(new Map<string, string>())
  const retries = useRef(new Map<string, ReconnectPlan>())
  const sharing = useStore(state => state.sharing)
  const previousView = useRef(view)
  const scope = useRef({ servers, context })
  const [connections, setConnections] = useState<Record<string, Connection>>({})
  const change = (serverId: string, id: string, patch: Partial<Connection>) => {
    setConnections(old => old[serverId]?.id !== id ? old : { ...old, [serverId]: { ...old[serverId], ...patch } })
  }
  const disconnect = (serverId: string, message?: string) => {
    const id = sessions.current.get(serverId)
    retries.current.get(serverId)?.cancel()
    retries.current.delete(serverId)
    sessions.current.delete(serverId)
    setConnections(old => ({
      ...old, [serverId]: { id: id ?? '', status: message ? 'error' : 'offline', catalog: emptyCatalog, message },
    }))
    if (id) return terminate(id)
  }
  const lost = (serverId: string, id: string, message: string) => {
    if (sessions.current.get(serverId) !== id) return
    const plan = retries.current.get(serverId)
    const retry = plan?.schedule(() => {
      if (retries.current.get(serverId) !== plan) return
      const next = scope.current.servers.find(item => item.id === serverId)
      if (!next?.enabled || !next.autoReconnect) return void disconnect(serverId)
      void connect(next, plan)
    })
    if (!retry) {
      void disconnect(serverId, plan ? `${message}。已达到自动重连上限，请手动连接` : message)
      return
    }
    sessions.current.delete(serverId)
    void terminate(id)
    change(serverId, id, {
      status: 'waiting', retry, catalog: emptyCatalog, busy: undefined, identity: undefined, message,
    })
  }
  useLayoutEffect(() => {
    const before = scope.current
    scope.current = { servers, context }
    for (const serverId of new Set([...sessions.current.keys(), ...retries.current.keys()])) {
      if (!unchangedServer(before, scope.current, serverId)) {
        void disconnect(serverId, '连接范围、配置或引用的变量已变化，请重新授权连接')
      }
    }
  }, [servers, context])
  useLayoutEffect(() => {
    function closeAll() {
      for (const plan of retries.current.values()) plan.cancel()
      retries.current.clear()
      for (const id of sessions.current.values()) void terminate(id)
      sessions.current.clear()
      window.dispatchEvent(new CustomEvent('dockyard-mcp-tools', { detail: [] }))
      window.dispatchEvent(new CustomEvent('dockyard-mcp-online', { detail: [] }))
    }
    window.addEventListener('pagehide', closeAll)
    return () => {
      window.removeEventListener('pagehide', closeAll)
      closeAll()
    }
  }, [])
  useEffect(() => {
    const detail = servers.flatMap(server => {
      const active = connections[server.id]
      if (active?.status !== 'ready' || !server.enabled) return []
      return active.catalog.tool.map(tool => ({
        id: targetId({ serverId: server.id, kind: 'tool', key: tool.name }), name: tool.name, detail: server.name,
      }))
    })
    window.dispatchEvent(new CustomEvent('dockyard-mcp-tools', { detail }))
    window.dispatchEvent(new CustomEvent('dockyard-mcp-online', {
      detail: servers.filter(server => connections[server.id]?.status === 'ready' && server.enabled).map(server => server.id),
    }))
  }, [connections, servers])
  useEffect(() => {
    const previous = previousView.current
    previousView.current = view
    const watched = [...sessions.current].filter(([serverId]) =>
      connections[serverId]?.status === 'ready' && (view !== 'hidden' || sharing || retries.current.has(serverId)))
    if (!watched.length) return
    const check = () => {
      for (const [serverId, id] of watched) {
        if (sessions.current.get(serverId) !== id) continue
        void status(id).then(connected => {
          if (!connected) lost(serverId, id, '服务已断开')
        })
      }
    }
    if (previous !== view && (previous === 'hidden' || view === 'active')) check()
    const slow = view === 'inactive' && !sharing && !retries.current.size
    const timer = window.setInterval(check, slow ? 15000 : 5000)
    return () => window.clearInterval(timer)
  }, [connections, view, sharing])

  const discover = async (serverId: string, id: string, identity: Identity) => {
    change(serverId, id, { busy: 'refresh', message: undefined })
    const catalog = { ...emptyCatalog }
    const errors: string[] = []
    for (const [kind, capability, method] of lists) {
      if (!identity.capabilities[capability]) continue
      if (sessions.current.get(serverId) !== id) return
      try {
        catalog[kind] = await invoke<Item[]>('mcp_request', { id, request: { method } })
      } catch (error) {
        if (!await status(id)) {
          lost(serverId, id, describeError(error))
          return
        }
        errors.push(`${kindLabels[kind]} · ${describeError(error)}`)
      }
    }
    if (sessions.current.get(serverId) === id) change(serverId, id, {
      catalog, busy: undefined, message: errors.join('\n') || undefined,
    })
  }
  const connect = async (server: Server, plan?: ReconnectPlan) => {
    if (sessions.current.has(server.id) || retries.current.get(server.id) !== plan) return
    if (!server.enabled || !scope.current.servers.includes(server)) return
    const id = uid()
    sessions.current.set(server.id, id)
    setConnections(old => ({ ...old, [server.id]: { id, status: 'connecting', catalog: emptyCatalog } }))
    try {
      const before = performance.now()
      const identity = await invoke<Identity>('mcp_connect', { id, endpoint: endpoint(server, scope.current.context), seconds: server.timeout })
      if (sessions.current.get(server.id) !== id) return void terminate(id)
      if (!plan && server.autoReconnect === true) retries.current.set(server.id, new ReconnectPlan())
      change(server.id, id, { identity, status: 'ready', latency: Math.round(performance.now() - before) })
      await discover(server.id, id, identity)
    } catch (error) {
      if (sessions.current.get(server.id) !== id) return
      const message = describeError(error)
      if (plan && /^(MCP 初始化失败|MCP 初始化超时|启动程序失败|请先处理已打开的授权窗口)/.test(message)) {
        lost(server.id, id, message)
      } else {
        void disconnect(server.id, message)
      }
    }
  }
  const request = async (serverId: string, request: Json) => {
    const current = connections[serverId]
    const id = current?.id
    if (!id || sessions.current.get(serverId) !== id || current.status !== 'ready' || current.busy) throw new Error('服务忙或已断开')
    change(serverId, id, { busy: 'request' })
    try {
      return await invoke('mcp_request', { id, request })
    } catch (error) {
      if (!await status(id)) lost(serverId, id, describeError(error))
      throw error
    } finally {
      if (sessions.current.get(serverId) === id) change(serverId, id, { busy: undefined })
    }
  }
  return { connections, connect, disconnect, request, discover }
}
