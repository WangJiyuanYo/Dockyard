import { invoke } from '@tauri-apps/api/core'
import { createStore } from 'zustand'
import { confirmAction, desktop, pickPath } from '../bridge'
import type { Project } from '../model'
import { flush, get as appState, update } from '../store'
import {
  destination, draftFor, endpoint, errorMessage, isAuth, passwordAuth, privateKeyHeader,
  restore, savedCredential, serverFor, validateInlineKey, type Draft, type Server,
} from './model'
import { createSession, type Phase } from './session'

type Settings = {
  servers: Server[]
  temporary: Server[]
  draft: Draft
  phases: Partial<Record<string, Phase>>
  revision: number
  task: '' | 'pick' | 'forget' | 'remove' | 'erase'
  manual: boolean
  remember: boolean
  error: string
  notice: string
}

export function createWorkspace(project?: Project) {
  const environment = project?.env ?? 'Local'
  const saved = restore(project ? project.ssh?.[environment] : appState().data.standaloneSsh)
  const store = createStore<Settings>(() => ({
    servers: saved.servers, draft: draftFor(saved.servers.find(item => item.id === saved.selected)),
    temporary: [], phases: {}, revision: 0, task: '', error: '', notice: '', manual: false, remember: false,
  }))
  const { getState: get, setState: set } = store
  const sessions = new Map<string, ReturnType<typeof createSession>>()
  const connectedProfiles = new Map<string, Server>()
  const emptySession = createSession()
  const selectedSession = () => sessions.get(get().draft.id) ?? emptySession
  const idle = () => selectedSession().store.getState().phase === 'idle'
  let active = false

  function sessionFor(id: string) {
    const existing = sessions.get(id)
    if (existing) return existing
    const session = createSession()
    sessions.set(id, session)
    session.store.subscribe(({ phase }, previous) => {
      if (sessions.get(id) === session && phase !== previous.phase) {
        if (phase === 'idle') connectedProfiles.delete(id)
        set(({ phases }) => ({ phases: { ...phases, [id]: phase } }))
      }
    })
    return session
  }

  function status() {
    return Promise.all([...sessions.values()].map(session => session.status()))
  }

  function leave() {
    active = false
    set({ task: '', error: '', notice: '', manual: false, remember: false, revision: get().revision + 1 })
  }

  function activate(visible: boolean) {
    if (visible) {
      if (!active) void status()
      active = true
      return
    }
    leave()
    for (const session of sessions.values()) {
      if (session.store.getState().phase === 'connecting') void session.disconnect()
    }
  }

  function dispose() {
    leave()
    return Promise.all([...sessions.values()].map(session => session.disconnect()))
  }

  function persist() {
    const { servers, draft } = get()
    const settings = { servers, selected: servers.some(item => item.id === draft.id) ? draft.id : '' }
    if (!project) return update({ standaloneSsh: servers.length ? settings : undefined })
    update(data => ({
      projects: data.projects.map(item => item.id === project.id
        ? { ...item, ssh: { ...item.ssh, [environment]: settings } } : item),
    }))
  }

  function switchTo(server?: Server) {
    const shown = server && (connectedProfiles.get(server.id) ?? server)
    set({ draft: draftFor(shown), manual: false, remember: false, error: '', notice: '', revision: get().revision + 1 })
  }

  function select(id: string) {
    const { servers, temporary, task, draft } = get()
    const next = [...servers, ...temporary].find(item => item.id === id)
    if (!active || task || id === draft.id || (id && !next)) return
    switchTo(next)
    if (next && servers.includes(next)) persist()
    void selectedSession().status()
  }

  function selectTarget(sessionId: string) {
    const match = [...sessions].find(([, session]) => session.target() === sessionId)
    if (match) select(match[0])
  }

  function edit(field: Exclude<keyof Draft, 'id'>, value: string) {
    if (!active || get().task || (field !== 'name' && !idle())) return
    if (field === 'auth' && !isAuth(value)) return
    const draft = { ...get().draft, [field]: value }
    if (draft.auth !== 'key') draft.keyPath = ''
    set({ draft, error: '', notice: '', ...(field !== 'name' && { manual: false, remember: false }) })
    if (idle()) selectedSession().store.setState({ error: '' })
  }

  function checkedProfile(server: Server) {
    const { servers, temporary } = get()
    if ([...servers, ...temporary].some(item => item.id !== server.id && item.name === server.name)) {
      throw new Error('此名称已被使用，请换一个名称。')
    }
    if (!server.id) server.id = crypto.randomUUID()
    return server
  }

  function saveProfile(server: Server, selected = get().draft.id === server.id) {
    const { servers, temporary } = get()
    const existing = servers.some(item => item.id === server.id)
    if (connectedProfiles.has(server.id)) connectedProfiles.set(server.id, server)
    set({
      servers: existing ? servers.map(item => item.id === server.id ? server : item) : [...servers, server],
      temporary: temporary.filter(item => item.id !== server.id),
      ...(selected && { draft: draftFor(server), error: '', notice: '' }),
    })
    persist()
  }

  function save() {
    const { servers, draft, task } = get()
    if (!active || task) return
    try {
      const server = checkedProfile(serverFor(draft))
      const credentialId = savedCredential(servers, draftFor(server))
      if (credentialId) server.credentialId = credentialId
      saveProfile(server, true)
    } catch (reason) { set({ error: errorMessage(reason), notice: '' }) }
  }

  async function dialog<Result>(task: Settings['task'], open: () => Promise<Result>, done: (value: Result) => void) {
    const { revision } = get()
    if (!active || get().task) return
    set({ task, error: '', notice: '' })
    try {
      const value = await open()
      if (get().revision !== revision) return
      set({ task: '' })
      done(value)
    } catch (reason) {
      if (get().revision === revision) set({ task: '', error: errorMessage(reason) })
    }
  }

  function remove() {
    const { draft, servers, temporary } = get()
    const profile = [...servers, ...temporary].find(item => item.id === draft.id)
    if (!profile) return
    const message = `删除服务器配置「${profile.name}」？该服务器的连接和已保存凭据会被移除，主机指纹会保留。`
    return dialog('remove', () => desktop ? confirmAction(message) : Promise.resolve(window.confirm(message)), confirmed => {
      if (!confirmed) return
      const { servers, temporary, phases } = get()
      const profiles = [...servers, ...temporary]
      const index = profiles.findIndex(item => item.id === draft.id)
      const session = sessions.get(draft.id)
      void session?.disconnect()
      sessions.delete(draft.id)
      connectedProfiles.delete(draft.id)
      const nextPhases = { ...phases }
      delete nextPhases[draft.id]
      const remaining = profiles.filter(item => item.id !== draft.id)
      set({ phases: nextPhases, servers: servers.filter(item => item.id !== draft.id), temporary: temporary.filter(item => item.id !== draft.id) })
      switchTo(remaining[index] ?? remaining[index - 1])
      persist()
    })
  }

  function pick() {
    if (!desktop || !idle() || get().draft.auth !== 'key') return
    return dialog('pick', () => pickPath(false), path => {
      if (path) edit('keyPath', path)
    })
  }

  function forget() {
    if (!desktop || !idle()) return
    return dialog('forget', () => invoke<boolean>('ssh_forget', destination(get().draft)), forgotten => {
      const target = endpoint(destination(get().draft))
      if (forgotten) selectedSession().store.setState({ error: '' })
      set({ notice: forgotten ? `已忘记 ${target} 的指纹，下次连接时请重新核对。` : '未更改主机指纹，可能尚未记录或已取消。' })
    })
  }

  function setManual(manual: boolean) {
    if (!active || !idle() || get().task) return
    set({ manual, remember: false, error: '', notice: '', revision: get().revision + 1 })
    selectedSession().store.setState({ error: '' })
  }

  function rememberCredential(remember: boolean) {
    if (active && idle() && !get().task) set({ remember })
  }

  function eraseCredential() {
    const { servers, draft } = get()
    if (!idle() || !savedCredential(servers, draft)) return
    const message = `忘记 ${draft.user}@${endpoint(destination(draft))} 的已保存凭据？不会删除本机私钥文件或主机指纹。`
    return dialog('erase', () => confirmAction(message), confirmed => {
      if (!confirmed) return
      const remaining = servers.map(item => item.id === draft.id ? serverFor(draftFor(item)) : item)
      setManual(false)
      set({ servers: remaining })
      persist()
      void flush().then(ok => {
        if (active && get().draft.id === draft.id && !savedCredential(get().servers, get().draft)) {
          set(ok ? { notice: '已忘记凭据。' } : { error: '凭据尚未从磁盘删除，请重试本地保存。' })
        }
      })
    })
  }

  function connect(secret: string, keyContent = '') {
    if (!desktop || !active || !idle() || get().task) return
    try {
      const { draft, servers, manual, remember } = get()
      const server = serverFor(draft)
      const reuse = manual ? undefined : savedCredential(servers, draft)
      if (!reuse) {
        if (server.auth === passwordAuth && !secret) throw new Error('请输入登录密码。')
        if (privateKeyHeader.test(secret)) throw new Error('请在「粘贴私钥」的私钥内容框中填写密钥，勿填入密码或口令。')
        if (server.auth === 'inline') validateInlineKey(keyContent)
      }
      checkedProfile(server)
      const session = sessionFor(server.id)
      connectedProfiles.set(server.id, server)
      set(({ temporary }) => ({
        temporary: servers.some(item => item.id === server.id) ? temporary
          : [...temporary.filter(item => item.id !== server.id), server],
        draft: draftFor(server), error: '', notice: '',
      }))
      if (!reuse && !remember) return session.connect(server, secret, keyContent)
      const scope = { projectId: project?.id ?? null, environment, serverId: server.id }
      if (reuse) return session.connect(server, '', '', { ...scope, reuse })
      return session.connect(server, secret, keyContent, scope, async credentialId => {
        const selected = () => get().draft.id === server.id
        saveProfile({ ...server, credentialId })
        if (selected()) set({ manual: false, remember: false })
        if (!await flush() && active && selected()) set({ error: '已连接，但凭据尚未保存到磁盘，请重试本地保存。' })
      })
    } catch (reason) { set({ error: errorMessage(reason), notice: '' }) }
  }

  return {
    store, get session() { return selectedSession() }, activate, dispose, status, selectTarget,
    actions: { edit, save, select, remove, pick, forget, connect, setManual, rememberCredential, eraseCredential },
  }
}
