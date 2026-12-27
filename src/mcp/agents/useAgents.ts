import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { copy, notify } from '../../bridge'
import { get, set } from '../../store'
import { describeError } from '../config'
import { clientConfig, publicText } from '../share/model'
import { agentCounts, type Agent, type AgentAction, type AgentConfig, type AgentDraft } from './model'

export function watchAgents(update: (agents: Agent[]) => void, report: (error: string) => void) {
  let generation = 0
  let timer: ReturnType<typeof setTimeout>
  const refresh = async () => {
    const request = ++generation
    clearTimeout(timer)
    try {
      const agents = await invoke<Agent[]>('agent_list')
      if (request !== generation) return
      const counts = agentCounts(agents)
      const state = get()
      if (state.agentCount !== counts.agentCount || state.agentIssues !== counts.agentIssues) set(counts)
      update(agents)
      report('')
    } catch (error) {
      if (request !== generation) return
      report(publicText(describeError(error)))
    }
    timer = setTimeout(refresh, 3000)
  }
  void refresh()
  return { refresh, dispose: () => { generation++; clearTimeout(timer) } }
}

export function useAgents(active: boolean) {
  const [agents, update] = useState<Agent[]>()
  const [selectedId, select] = useState<string>()
  const [draft, setDraft] = useState<AgentDraft>()
  const [busy, pending] = useState(false)
  const [loadError, report] = useState('')
  const [error, failure] = useState('')
  const watcher = useRef<ReturnType<typeof watchAgents> | null>(null)
  useEffect(() => {
    if (!active) return
    const current = watchAgents(update, report)
    watcher.current = current
    return () => {
      current.dispose()
      watcher.current = null
    }
  }, [active])
  const refresh = () => watcher.current?.refresh()
  const show = (id?: string) => {
    select(id)
    setDraft(undefined)
    failure('')
  }
  const edit = (draft?: AgentDraft) => {
    setDraft(draft)
    failure('')
  }
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    pending(true)
    failure('')
    try {
      await work()
    } catch (error) {
      failure(publicText(describeError(error)))
    } finally {
      pending(false)
    }
  }
  const save = (config: AgentConfig) => run(async () => {
    const saved = await invoke<Agent>('agent_save', { config })
    update((previous = []) => previous.some(agent => agent.id === saved.id)
      ? previous.map(agent => agent.id === saved.id ? saved : agent)
      : [...previous, saved])
    show(saved.id)
    await refresh()
  })
  const act = (id: string, action: AgentAction) => run(async () => {
    await invoke<void>('agent_action', { id, action })
    if (action === 'remove') {
      update(previous => previous?.filter(agent => agent.id !== id))
      show()
    }
    if (action === 'rotate') notify('令牌已重置，请更新客户端配置')
    await refresh()
  })
  const copyClient = (agent: Agent, format: 'config' | 'token') => run(async () => {
    const token = await invoke<string>('agent_token', { id: agent.id })
    await copy(format === 'config' ? clientConfig(agent.url, token) : token)
  })
  const background = () => run(() => invoke<void>('agent_background'))
  return { agents, selectedId, draft, busy, loadError, error, refresh, show, edit, save, act, copyClient, background }
}
