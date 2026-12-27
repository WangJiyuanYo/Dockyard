import { Channel, invoke } from '@tauri-apps/api/core'
import { createStore } from 'zustand'
import { desktop } from '../bridge'
import { uid } from '../model'
import {
  errorMessage, initialScope, namespaceNames, validNamespace, validVersion, versionHint,
  type Connection, type InstalledVersion, type Paths, type Profile, type RunResult, type Scope, type Settings,
  type VersionMatch, type VersionProgress,
} from './model'
import { clearTarget, publishTarget, renameTarget } from './session'

export type Execution = { command: string; result?: RunResult; pending?: 'running' | 'cancelling' }
export type Task = {
  id: string; kind: 'connect' | 'match' | 'install' | 'run'; progress?: VersionProgress; cancelling?: boolean
}
type State = {
  label: string; settings: Settings; connection?: Connection; target: ReturnType<typeof publishTarget>; namespaces: string[]
  task?: Task; disconnecting: boolean; execution?: Execution; error: string
  match?: VersionMatch; versionError: string; installed?: InstalledVersion
}

function cancelPending(task?: Task) {
  if (task && !task.cancelling) void invoke('kube_cancel', { id: task.id }).catch(() => {})
}

function release(session: string) {
  if (session) void invoke('kube_disconnect', { session }).catch(() => {})
}

export function createConnection(profile: Profile, environment: string, persist: () => void) {
  const { id, label, ...settings } = profile
  const store = createStore<State>(() => ({
    label, settings,
    target: null, namespaces: [], disconnecting: false, error: '', versionError: '',
  }))
  const { getState: get, setState: set } = store
  const effectiveEnvironment = () => get().settings.production ? 'Production' : environment
  let active = false

  function save(settings: Settings) {
    set({ settings })
    persist()
  }

  function configure(changes: Partial<Omit<Settings, 'namespace'>>) {
    const { settings, task, connection, disconnecting } = get()
    if (!active || task || connection || disconnecting) return
    const next = { ...settings, ...changes }
    const changedFile = next.config.trim() !== settings.config.trim()
    if (changedFile && changes.context === undefined) next.context = ''
    if (changedFile || next.context !== settings.context) next.namespace = ''
    save(next)
    set({ error: '' })
  }

  function rename(label: string) {
    set({ label })
    const session = get().connection?.session
    if (session) renameTarget(session, label)
    persist()
  }

  function reset(error = '') {
    const { connection, task, settings, label } = get()
    set({ ...store.getInitialState(), label, settings, error }, true)
    if (connection) clearTarget(connection.session)
    if (!error) cancelPending(task)
    return connection?.session
  }

  function sessionFailed(id: string, reason: unknown) {
    const { task, execution } = get()
    if (task?.id !== id) return
    const error = errorMessage(reason)
    if (error.includes('请重新连接')) reset(error)
    else if (task.kind === 'match') set({ task: undefined, versionError: error, error: '' })
    else set({ task: undefined, execution: execution && { command: execution.command }, error })
  }

  function dispose() {
    active = false
    const session = reset()
    if (session) release(session)
  }

  async function disconnect() {
    if (!get().connection) return
    const session = reset()
    set({ disconnecting: true })
    try {
      await invoke('kube_disconnect', { session })
    } catch (reason) {
      set({ error: `已清除本地会话，未能确认后端断开连接。${errorMessage(reason)}` })
    } finally {
      set({ disconnecting: false })
    }
  }

  async function run(command: string) {
    const { connection, target, match, task } = get()
    if (!active || !connection || !target || !match || task) return
    const id = uid()
    set({ task: { id, kind: 'run' }, execution: { command, pending: 'running' }, error: '' })
    try {
      const result = await invoke<RunResult>('kube_run', { ...target, id, command })
      if (get().task?.id !== id) return
      if (command === 'get pods' && result.ok && !get().task?.cancelling) {
        publishTarget(connection, target, {
          label: get().label, environment: effectiveEnvironment(), serverVersion: match.serverVersion, clientVersion: match.clientVersion,
        })
      }
      const names = result.ok && !result.truncated && /^get namespaces(?: -o (?:wide|name))?$/.test(command)
      set({ task: undefined, execution: { command, result }, namespaces: names ? namespaceNames(result.stdout) : get().namespaces })
    } catch (reason) {
      sessionFailed(id, reason)
    }
  }

  function activate(visible: boolean) {
    active = visible
    if (active && get().target && !get().execution) void run('get pods')
  }

  function selectScope(connection: Connection, { context, namespace }: Scope, match: VersionMatch) {
    clearTarget(connection.session)
    const target = { session: connection.session, context, namespace }
    set({ target, match, task: undefined, execution: undefined, error: '' })
    return run('get pods')
  }

  function progressFor(id: string) {
    return new Channel<VersionProgress>(progress => {
      const task = get().task
      if (task?.id === id && !task.cancelling) set({ task: { ...task, progress } })
    })
  }

  async function detect(connection: Connection, scope: Scope) {
    const { session } = connection
    const id = uid()
    const previous = get().task
    set({ target: null, match: undefined, task: { kind: 'match', id }, versionError: '', execution: undefined, error: '' })
    clearTarget(session)
    cancelPending(previous)
    try {
      const match = await invoke<VersionMatch>('kube_match', { session, context: scope.context, id, progress: progressFor(id) })
      if (get().task?.id !== id) return
      if (get().task?.cancelling) throw new Error('版本检测已取消。')
      if (!match?.clientVersion || !match.executable) throw new Error('未获得有效的 kubectl 客户端信息。')
      return selectScope(connection, scope, match)
    } catch (reason) {
      sessionFailed(id, reason)
    }
  }

  async function connect(paths: Paths, explicit: boolean) {
    const { settings, task, connection, disconnecting } = get()
    if (!desktop || !active || connection || task || disconnecting) return
    const executable = paths.executable.trim()
    const config = paths.config.trim()
    const { automatic } = settings
    if (!config || (!automatic && !executable)) {
      set({ error: `未找到 ${!config ? 'kubeconfig' : 'kubectl'}，请手动选择文件。` })
      return
    }
    const id = uid()
    set({ task: { kind: 'connect', id }, error: '' })
    try {
      const link = await invoke<Connection>('kube_connect', {
        executable, config, automatic, environment: effectiveEnvironment(), id, progress: progressFor(id),
      })
      if (get().task?.id !== id || get().task?.cancelling) {
        release(link.session)
        if (get().task?.id === id) set({ task: undefined, error: '连接已取消。' })
        return
      }
      if (!link.session.trim() || !link.contexts.some(item => item.name.trim())) {
        release(link.session)
        throw new Error('未获得有效会话或可用上下文，请检查 kubeconfig。')
      }
      const preferred = config === settings.config.trim() ? settings : undefined
      const scope = initialScope(link, preferred)
      save({ executable: explicit ? executable : '', config, automatic,
        ...(settings.production ? { production: true } : {}),
        context: scope?.context ?? preferred?.context ?? '', namespace: scope?.namespace ?? '' })
      set({ connection: link, task: undefined, installed: undefined,
        error: !scope && preferred?.context ? '配置中没有预选的上下文，请重新选择。' : '' })
      if (scope) return detect(link, scope)
    } catch (reason) {
      if (get().task?.id === id) set({ task: undefined, error: errorMessage(reason) })
    }
  }

  function switchScope(scope: Scope) {
    const { settings, connection, task, target, match } = get()
    if (!active || !connection || (task && task.kind !== 'match') || !validNamespace(scope.namespace)
      || !scope.context.trim() || !connection.contexts.some(item => item.name === scope.context)) return
    const { context, namespace } = scope
    if (settings.context === context) {
      if (!target || !match || namespace === settings.namespace) return
      save({ ...settings, namespace })
      return selectScope(connection, scope, match)
    } else {
      set({ namespaces: [] })
      save({ ...settings, context, namespace })
      return detect(connection, scope)
    }
  }

  function retry() {
    const { connection, settings, task, versionError } = get()
    if (active && connection && settings.context && versionError && !task) return detect(connection, settings)
  }

  async function install(value: string) {
    const version = value.trim()
    if (!desktop || !active || get().connection || get().task || get().disconnecting) return
    if (!validVersion(version)) return set({ error: versionHint })
    const id = uid()
    set({ task: { kind: 'install', id }, installed: undefined, error: '' })
    try {
      const installed = await invoke<InstalledVersion>('kube_install', { version, id, progress: progressFor(id) })
      if (get().task?.id !== id) return
      if (get().task?.cancelling) throw new Error('下载已取消。')
      set({ task: undefined, installed })
    } catch (reason) {
      if (get().task?.id === id) set({ task: undefined, error: errorMessage(reason) })
    }
  }

  async function cancel() {
    const { task, execution } = get()
    if (!task || task.cancelling) return
    set({ task: { ...task, cancelling: true }, error: '',
      execution: execution?.pending ? { ...execution, pending: 'cancelling' } : execution })
    try {
      await invoke('kube_cancel', { id: task.id })
    } catch (reason) {
      if (get().task?.id === task.id) set({ task, execution, error: `取消请求失败。${errorMessage(reason)}` })
    }
  }

  const setError = (error: string) => set({ error })
  return { id, store, activate, dispose, rename, actions: { configure, setError, connect, disconnect, install, retry, switchScope, run, cancel } }
}
