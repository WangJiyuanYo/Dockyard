import { createStore } from 'zustand'
import { uid, type Project } from '../model'
import { update } from '../store'
import { createConnection } from './controller'
import { scopeFor, validLabel, type Profile, type SavedKube } from './model'

export type Entry = ReturnType<typeof createConnection>
type State = { connections: Entry[]; selected: Entry }

function profile(saved: Partial<Profile> = {}, others: Profile[] = []): Profile {
  const { id, label, executable, config, context, namespace, automatic } = saved
  const labels = new Set(others.map(item => item.label))
  let index = 1
  while (labels.has(`连接 ${index}`)) index++
  return {
    id: id && !others.some(item => item.id === id) ? id : uid(),
    label: label && validLabel(label) && !labels.has(label) ? label : `连接 ${index}`,
    executable: executable ?? '', config: config ?? '', context: context ?? '', namespace: namespace ?? '',
    automatic: automatic ?? true,
    ...(saved.production === true ? { production: true } : {}),
  }
}

function profiles(saved?: SavedKube) {
  if (!saved || !('connections' in saved)) return [profile(saved)]
  const result: Profile[] = []
  for (const item of saved.connections) result.push(profile(item, result))
  return result.length ? result : [profile()]
}

function settingsFor(entry: Entry): Profile {
  const { label, settings } = entry.store.getState()
  return { id: entry.id, label, ...settings }
}

export function createWorkspace(project?: Project) {
  const environment = project?.env ?? 'Local'
  const saved = project?.kube?.[environment]
  const selectedId = saved && 'selected' in saved ? saved.selected : undefined
  const connections = profiles(saved).map(profile => createConnection(profile, environment, persist))
  const store = createStore<State>(() => ({
    connections, selected: connections.find(item => item.id === selectedId) ?? connections[0],
  }))
  let active = false

  function persist() {
    if (!project) return
    const { connections, selected } = store.getState()
    const workspace = { selected: selected.id, connections: connections.map(settingsFor) }
    update(data => ({
      projects: data.projects.map(item => item.id === project.id
        ? { ...item, kube: { ...item.kube, [environment]: workspace } } : item),
    }))
  }

  function select(id: string) {
    const { connections, selected } = store.getState()
    const next = connections.find(item => item.id === id)
    if (!active || !next || next === selected) return
    store.setState({ selected: next })
    persist()
  }

  function add(context?: string) {
    if (!active) return
    const { connections, selected } = store.getState()
    const { connection, settings } = selected.store.getState()
    const source = connection?.contexts.find(item => item.name === context && item.name.trim())
    if (context !== undefined && !source) return
    const preset = source ? { ...settings, ...scopeFor(source) } : {}
    const next = createConnection(profile(preset, connections.map(settingsFor)), environment, persist)
    next.activate(active)
    store.setState({ connections: [...connections, next], selected: next })
    persist()
  }

  function rename(value: string) {
    const label = value.trim()
    const { connections, selected } = store.getState()
    if (!validLabel(label)) return '请输入 1 至 48 个可见字符，请勿使用文件路径。'
    if (connections.some(item => item !== selected && item.store.getState().label === label)) return '连接名称已存在。'
    if (active) selected.rename(label)
    return ''
  }

  function remove() {
    if (!active) return
    const { connections, selected } = store.getState()
    const index = connections.indexOf(selected)
    selected.dispose()
    const others = connections.filter(item => item !== selected)
    if (!others.length) {
      const empty = createConnection(profile(), environment, persist)
      empty.activate(active)
      others.push(empty)
    }
    store.setState({ connections: others, selected: others[index] ?? others[index - 1] })
    persist()
  }

  function activate(visible: boolean) {
    active = visible
    for (const item of store.getState().connections) item.activate(visible)
  }

  function dispose() {
    active = false
    for (const item of store.getState().connections) item.dispose()
  }

  return { store, activate, dispose, actions: { select, add, rename, remove } }
}
