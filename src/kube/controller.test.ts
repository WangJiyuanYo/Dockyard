import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initial, newProject, type Project } from '../model'
import { get, set } from '../store'
import { scopeFor, type Connection, type RunResult, type VersionMatch } from './model'
import { useKubeSession } from './session'
import { createWorkspace } from './workspace'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    constructor(public onmessage: (message: unknown) => void) {}
  },
}))
vi.mock('../bridge', () => ({ desktop: true, failure: vi.fn(), notify: vi.fn(), pickPath: vi.fn() }))

const paths = { executable: 'D:/tools/kubectl.exe', config: 'D:/team/config' }
const connection: Connection = {
  session: 'link', executable: 'D:/resolved/kubectl.exe', version: 'v1.30.0', current: 'dev',
  contexts: [{ name: 'dev', cluster: 'east', namespace: 'apps' }, { name: 'qa', cluster: 'west', namespace: 'test' }],
}
const dev = scopeFor(connection.contexts[0])
const qa = scopeFor(connection.contexts[1])
const match: VersionMatch = {
  serverVersion: 'v1.23.9+k3s1', clientVersion: 'v1.23.17', executable: 'D:/cache/kubectl.exe',
  source: 'cache', compatible: true, warning: '',
}
const pods: RunResult = { ok: true, stdout: 'pods', stderr: '', truncated: false, code: 0, durationMs: 1 }
const progress = { stage: 'download', version: 'v1.23.17', received: 512, total: 1024 }
const taskArgs = { id: expect.any(String), progress: expect.objectContaining({ onmessage: expect.any(Function) }) }
const targets = () => useKubeSession.getState().targets
function shared() {
  const target = targets()[0]
  if (!target) return null
  const { session, context, namespace } = target
  return { session, context, namespace }
}
const calls = () => invoke.mock.calls.map(([command]) => command)

function panel(project?: Project) {
  const workspace = createWorkspace(project)
  workspace.activate(true)
  const kube = workspace.store.getState().selected
  return { ...kube.actions, state: kube.store.getState, activate: workspace.activate }
}

function deferred<Result>() {
  let resolve!: (result: Result) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<Result>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined)
  set({ data: initial })
})
afterEach(() => { useKubeSession.setState({ targets: [] }) })

describe('kubectl 版本与连接设置', () => {
  it('默认自动匹配，允许空程序路径，按连接、检测、Pods、发布的顺序执行', async () => {
    const kube = panel()
    const query = deferred<RunResult>()
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(match).mockReturnValueOnce(query.promise)
    const connecting = kube.connect({ ...paths, executable: '' }, false)
    expect(invoke).toHaveBeenNthCalledWith(1, 'kube_connect', { ...taskArgs, executable: '', config: paths.config, automatic: true, environment: 'Local' })
    invoke.mock.calls[0][1].progress.onmessage(progress)
    expect(kube.state().task).toMatchObject({ kind: 'connect', progress })
    await vi.waitFor(() => expect(calls()).toEqual(['kube_connect', 'kube_match', 'kube_run']))
    expect(invoke).toHaveBeenNthCalledWith(2, 'kube_match', { ...taskArgs, session: 'link', context: 'dev' })
    expect(invoke).toHaveBeenNthCalledWith(3, 'kube_run', { id: expect.any(String), command: 'get pods', session: 'link', ...dev })
    expect(shared()).toBeNull()
    query.resolve(pods)
    await connecting
    expect(shared()).toEqual({ session: 'link', ...dev })
    expect(kube.state().match).toEqual(match)
    expect(kube.state().settings.executable).toBe('')
  })

  it('旧项目默认自动，切换模式只更新本环境，匹配和断开均保留用户输入的路径', async () => {
    const project = newProject({ name: 'demo', path: 'D:/demo', git: null, stack: [], scripts: [] })
    const saved = { ...paths, ...qa, namespace: 'custom' }
    project.kube = { Local: saved, Dev: { ...saved, automatic: false } }
    set({ data: { ...initial, projects: [project] } })
    const kube = panel(project)
    expect(kube.state().settings.automatic).toBe(true)
    kube.configure({ automatic: false })
    expect(createWorkspace(get().data.projects[0]).store.getState().selected.store.getState().settings.automatic).toBe(false)
    await kube.connect({ ...paths, executable: '' }, false)
    expect(kube.state().error).toContain('kubectl')
    expect(invoke).not.toHaveBeenCalled()
    kube.configure({ automatic: true })
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce({ ...match, source: 'download' }).mockResolvedValueOnce(pods)
    await kube.connect(paths, true)
    expect(shared()).toEqual({ session: 'link', context: 'qa', namespace: 'custom' })
    await kube.disconnect()
    expect(shared()).toBeNull()
    expect(kube.state().settings).toEqual({ ...saved, automatic: true })
    expect(get().data.projects[0].kube).toEqual({
      Local: { selected: expect.any(String), connections: [{ ...saved, automatic: true, label: '连接 1', id: expect.any(String) }] },
      Dev: project.kube.Dev,
    })
  })

  it('单独标记生产连接，同项目其他连接不受影响，重开时保留保护', async () => {
    const project = newProject({ name: 'web', path: 'D:/web', stack: [], scripts: [], git: null })
    set({ data: { ...initial, projects: [project] } })
    const work = createWorkspace(project)
    work.activate(true)
    const current = work.store.getState().selected
    current.actions.configure({ production: true })
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await current.actions.connect(paths, true)
    expect(invoke).toHaveBeenNthCalledWith(1, 'kube_connect', expect.objectContaining({ environment: 'Production' }))
    expect(targets()[0].environment).toBe('Production')
    current.actions.configure({ production: false })
    expect(current.store.getState().settings.production).toBe(true)
    work.actions.add()
    expect(work.store.getState().selected.store.getState().settings.production).toBeFalsy()
    const saved = createWorkspace(get().data.projects[0]).store.getState()
    expect(saved.connections[0].store.getState().settings.production).toBe(true)
    expect(saved.connections[1].store.getState().settings.production).toBeFalsy()
    expect(get().data.projects[0].env).toBe('Local')
    work.dispose()
  })

  it('手动模式也检测版本，兼容性警告不阻止查询，切换命名空间复用匹配结果', async () => {
    const kube = panel()
    const manual = { ...match, source: 'selected', compatible: false, warning: '版本不匹配' }
    kube.configure({ automatic: false, executable: paths.executable })
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(manual).mockResolvedValueOnce(pods).mockResolvedValueOnce(pods)
    await kube.connect(paths, true)
    expect(invoke).toHaveBeenNthCalledWith(1, 'kube_connect', { ...taskArgs, ...paths, automatic: false, environment: 'Local' })
    const switching = kube.switchScope({ ...dev, namespace: 'web' })
    expect(shared()).toBeNull()
    await switching
    expect(calls()).toEqual(['kube_connect', 'kube_match', 'kube_run', 'kube_run'])
    expect(kube.state().match).toEqual(manual)
    expect(shared()).toEqual({ session: 'link', context: 'dev', namespace: 'web' })
  })

  it('下载校验下限，透传任务进度，取消后忽略迟到的进度和成功结果', async () => {
    const kube = panel()
    await kube.install('v1.19.16')
    expect(invoke).not.toHaveBeenCalled()
    expect(kube.state().error).toContain('1.20')
    const item = { version: match.clientVersion, executable: match.executable, size: 1024 }
    const pending = deferred<typeof item>()
    invoke.mockReturnValueOnce(pending.promise)
    const downloading = kube.install(' 1.23 ')
    expect(invoke).toHaveBeenCalledWith('kube_install', { version: '1.23', ...taskArgs })
    const request = invoke.mock.calls[0][1]
    request.progress.onmessage(progress)
    await kube.install('stable')
    await kube.cancel()
    await kube.cancel()
    request.progress.onmessage({ ...progress, received: 900 })
    expect(calls()).toEqual(['kube_install', 'kube_cancel'])
    expect(invoke).toHaveBeenLastCalledWith('kube_cancel', { id: request.id })
    expect(kube.state().task).toMatchObject({ kind: 'install', cancelling: true, progress })
    pending.resolve(item)
    await downloading
    expect(kube.state().installed).toBeUndefined()
    expect(kube.state().error).toContain('已取消')
    invoke.mockResolvedValueOnce(item)
    await kube.install('v1.23.17')
    expect(kube.state().installed).toEqual(item)
    expect(kube.state().settings.executable).toBe('')
  })
})

describe('切换 Kubernetes 上下文', () => {
  it('后台完成匹配时延迟查询，失败的 Pods 查询不会发布目标，重新查询可恢复', async () => {
    const kube = panel()
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(match)
    const connecting = kube.connect(paths, true)
    kube.activate(false)
    await connecting
    expect(calls()).toEqual(['kube_connect', 'kube_match'])
    expect(shared()).toBeNull()
    invoke.mockResolvedValueOnce({ ...pods, ok: false, stderr: 'Forbidden' })
    kube.activate(true)
    await vi.waitFor(() => expect(kube.state().execution?.result?.ok).toBe(false))
    expect(shared()).toBeNull()
    invoke.mockResolvedValueOnce(pods)
    await kube.run('get pods')
    expect(shared()).toEqual({ session: 'link', ...dev })
    invoke.mockRejectedValueOnce('Kubernetes 会话已断开，请重新连接')
    await kube.run('get services')
    expect(kube.state().connection).toBeUndefined()
    expect(kube.state().error).toContain('请重新连接')
    expect(shared()).toBeNull()
  })

  it('检测失败清空旧目标，禁止命令和命名空间切换，重试成功后只发布新目标', async () => {
    const kube = panel()
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await kube.connect(paths, true)
    invoke.mockRejectedValueOnce({ message: '检测超时' })
    const switching = kube.switchScope(qa)
    expect(shared()).toBeNull()
    expect(kube.state().target).toBeNull()
    expect(kube.state().match).toBeUndefined()
    expect(invoke).toHaveBeenLastCalledWith('kube_match', { ...taskArgs, session: 'link', context: 'qa' })
    await switching
    await kube.run('get pods')
    await kube.switchScope({ ...qa, namespace: 'other' })
    expect(kube.state().versionError).toBe('检测超时')
    expect(kube.state().settings).toMatchObject(qa)
    expect(calls()).toEqual(['kube_connect', 'kube_match', 'kube_run', 'kube_match'])
    invoke.mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await kube.retry()
    expect(calls().slice(-2)).toEqual(['kube_match', 'kube_run'])
    expect(invoke).toHaveBeenLastCalledWith('kube_run', { id: expect.any(String), command: 'get pods', session: 'link', ...qa })
    expect(shared()).toEqual({ session: 'link', ...qa })
    expect(kube.state().versionError).toBe('')
  })

  it('检测返回“请重新连接”时恢复连接表单，保留错误与原路径，允许再次连接', async () => {
    const kube = panel()
    const error = 'kubectl 或 kubeconfig 已更改或无法验证，请重新连接'
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await kube.connect(paths, true)
    invoke.mockRejectedValueOnce(new Error(error))
    await kube.switchScope(qa)
    expect(kube.state()).toMatchObject({ error, versionError: '', target: null, settings: { ...paths, ...qa, automatic: true } })
    expect(kube.state().connection).toBeUndefined()
    expect(kube.state().task).toBeUndefined()
    expect(kube.state().match).toBeUndefined()
    expect(shared()).toBeNull()
    await kube.retry()
    await kube.run('get pods')
    expect(calls()).toEqual(['kube_connect', 'kube_match', 'kube_run', 'kube_match'])
    invoke.mockResolvedValueOnce({ ...connection, session: 'new' }).mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await kube.connect(paths, true)
    expect(kube.state().error).toBe('')
    expect(shared()).toEqual({ session: 'new', ...qa })
  })

  it('可以从失败的上下文切换，忽略旧检测迟到的进度和重新连接错误', async () => {
    const kube = panel()
    const previous = deferred<VersionMatch>()
    invoke.mockResolvedValueOnce(connection).mockRejectedValueOnce('无法访问集群')
    await kube.connect(paths, true)
    invoke.mockReturnValueOnce(previous.promise)
    const retrying = kube.retry()
    const request = invoke.mock.calls[2][1]
    request.progress.onmessage(progress)
    expect(kube.state().task?.progress).toEqual(progress)
    invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await kube.switchScope(qa)
    expect(invoke).toHaveBeenCalledWith('kube_cancel', { id: request.id })
    request.progress.onmessage(progress)
    previous.reject('会话已断开，请重新连接')
    await retrying
    expect(kube.state().task).toBeUndefined()
    expect(kube.state().error).toBe('')
    expect(shared()).toEqual({ session: 'link', ...qa })
  })

  it('没有当前上下文时等待选择，检测取消后可切换，断开后忽略迟到的查询', async () => {
    const kube = panel()
    invoke.mockResolvedValueOnce({ ...connection, current: '' })
    await kube.connect(paths, true)
    expect(calls()).toEqual(['kube_connect'])
    const pending = deferred<VersionMatch>()
    invoke.mockReturnValueOnce(pending.promise)
    const switching = kube.switchScope(dev)
    await kube.cancel()
    pending.resolve(match)
    await switching
    expect(kube.state().versionError).toContain('已取消')
    expect(shared()).toBeNull()
    const query = deferred<RunResult>()
    invoke.mockResolvedValueOnce(match).mockReturnValueOnce(query.promise)
    const next = kube.switchScope(qa)
    await vi.waitFor(() => expect(calls().at(-1)).toBe('kube_run'))
    await kube.disconnect()
    query.resolve(pods)
    await next
    expect(shared()).toBeNull()
    expect(kube.state().connection).toBeUndefined()
    expect(kube.state().execution).toBeUndefined()
  })
})

describe('多集群工作区', () => {
  const second = { ...connection, session: 'second-session' }
  const newer = { ...match, serverVersion: 'v1.30.1', clientVersion: 'v1.30.0', executable: paths.executable }

  async function connected(project?: Project) {
    const workspace = createWorkspace(project)
    workspace.activate(true)
    const current = () => workspace.store.getState().selected
    const first = current()
    invoke.mockResolvedValueOnce(connection).mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    await first.actions.connect(paths, true)
    return { ...workspace.actions, first, current, workspace }
  }

  it('同一配置新开只预填指定上下文，确认后独立检测和查询，切标签不重连、不丢失输出与共享', async () => {
    const project = newProject({ name: 'api', path: 'D:/api', stack: [], scripts: [], git: null })
    project.env = 'Staging'
    set({ data: { ...initial, projects: [project] } })
    const { first, current, add, select, rename, workspace } = await connected(project)
    const original = {
      session: connection.session, ...dev, cluster: 'east', label: '连接 1', environment: 'Staging',
      serverVersion: match.serverVersion, clientVersion: match.clientVersion,
    }
    expect(targets()).toEqual([original])
    add('unknown')
    expect(current()).toBe(first)
    add('qa')
    const next = current()
    expect(next.id).not.toBe(first.id)
    expect(next.store.getState().settings).toEqual({ ...paths, ...qa, automatic: true })
    expect(next.store.getState().connection).toBeUndefined()
    expect(next.store.getState().execution).toBeUndefined()
    expect(calls()).toEqual(['kube_connect', 'kube_match', 'kube_run'])
    invoke.mockRejectedValueOnce('已取消连接')
    await next.actions.connect(paths, true)
    expect(calls().slice(3)).toEqual(['kube_connect'])
    expect(targets()).toEqual([original])
    const query = deferred<RunResult>()
    invoke.mockResolvedValueOnce(second).mockResolvedValueOnce(newer).mockReturnValueOnce(query.promise)
    const connecting = next.actions.connect(paths, true)
    await vi.waitFor(() => expect(calls().at(-1)).toBe('kube_run'))
    expect(invoke).toHaveBeenNthCalledWith(5, 'kube_connect', { ...taskArgs, ...paths, automatic: true, environment: 'Staging' })
    expect(invoke).toHaveBeenNthCalledWith(6, 'kube_match', { ...taskArgs, context: 'qa', session: second.session })
    expect(invoke).toHaveBeenNthCalledWith(7, 'kube_run', { ...qa, session: second.session, command: 'get pods', id: expect.any(String) })
    expect(rename('  西区  ')).toBe('')
    expect(targets()).toEqual([original])
    select(first.id)
    query.resolve({ ...pods, stdout: 'west-pods' })
    await connecting
    expect(current()).toBe(first)
    expect(first.store.getState()).toMatchObject({ match, execution: { result: pods } })
    const west = {
      ...qa, session: second.session, cluster: 'west', label: '西区', environment: 'Staging',
      serverVersion: newer.serverVersion, clientVersion: newer.clientVersion,
    }
    expect(targets()).toEqual([original, west])
    expect(rename('西区')).toContain('已存在')
    expect(rename(paths.config)).toContain('路径')
    expect(rename('西\u202e区')).not.toBe('')
    expect(rename('东'.repeat(49))).not.toBe('')
    expect(rename('东区')).toBe('')
    const verified = targets()
    expect(verified).toEqual([{ ...original, label: '东区' }, west])
    select(next.id)
    expect(current().store.getState()).toMatchObject({ match: newer, execution: { result: { stdout: 'west-pods' } } })
    expect(targets()).toBe(verified)
    expect(invoke).toHaveBeenCalledTimes(7)
    const saved = get().data.projects[0]
    expect(saved.kube?.Staging).toEqual({
      selected: next.id, connections: [
        { ...paths, ...dev, automatic: true, id: first.id, label: '东区' },
        { ...paths, ...qa, automatic: true, id: next.id, label: '西区' },
      ],
    })
    workspace.dispose()
    expect(targets()).toEqual([])
    expect(invoke.mock.calls.slice(7)).toEqual([
      ['kube_disconnect', { session: connection.session }], ['kube_disconnect', { session: second.session }],
    ])
    const restored = createWorkspace(saved)
    restored.activate(true)
    expect(restored.store.getState().selected.id).toBe(next.id)
    for (const entry of restored.store.getState().connections) {
      expect(entry.store.getState().connection).toBeUndefined()
      expect(entry.store.getState().match).toBeUndefined()
      expect(entry.store.getState().execution).toBeUndefined()
    }
    expect(invoke).toHaveBeenCalledTimes(9)
    expect(targets()).toEqual([])
  })

  it('独立配置可使用不同客户端和同名上下文，切范围、断开和移除只影响当前会话', async () => {
    const { first, current, add, select, remove, workspace } = await connected()
    add()
    const next = current()
    const other = { executable: 'D:/other/kubectl.exe', config: 'D:/other/config' }
    expect(next.store.getState().settings.config).toBe('')
    next.actions.configure({ ...other, automatic: false, context: 'dev' })
    invoke.mockResolvedValueOnce(second).mockResolvedValueOnce(newer).mockResolvedValueOnce(pods)
    await next.actions.connect(other, true)
    expect(invoke).toHaveBeenNthCalledWith(4, 'kube_connect', { ...taskArgs, ...other, automatic: false, environment: 'Local' })
    expect(first.store.getState().settings).toEqual({ ...paths, automatic: true, ...dev })
    expect(targets()).toHaveLength(2)
    const retained = targets()[1]
    select(first.id)
    invoke.mockResolvedValueOnce(pods)
    const namespace = first.actions.switchScope({ ...dev, namespace: 'web' })
    expect(targets()).toEqual([retained])
    await namespace
    expect(targets()).toHaveLength(2)
    expect(targets().find(item => item.session === connection.session)?.namespace).toBe('web')
    invoke.mockResolvedValueOnce(match).mockResolvedValueOnce(pods)
    const context = first.actions.switchScope(qa)
    expect(targets()).toEqual([retained])
    await context
    expect(targets()).toHaveLength(2)
    await first.actions.disconnect()
    expect(targets()).toEqual([retained])
    expect(invoke).toHaveBeenLastCalledWith('kube_disconnect', { session: connection.session })
    expect(workspace.store.getState().connections).toHaveLength(2)
    remove()
    expect(current()).toBe(next)
    expect(next.store.getState().execution?.result).toEqual(pods)
    expect(targets()).toEqual([retained])
    remove()
    expect(targets()).toEqual([])
    expect(invoke).toHaveBeenLastCalledWith('kube_disconnect', { session: second.session })
    expect(calls().filter(command => command === 'kube_disconnect')).toHaveLength(2)
    expect(workspace.store.getState().connections).toHaveLength(1)
    expect(current().store.getState().settings.config).toBe('')
    expect(get().data).toEqual(initial)
  })

  it('预选目标已失效时等待手选，不向默认集群发起检测或命令', async () => {
    const { add, current } = await connected()
    add('qa')
    const next = current()
    invoke.mockResolvedValueOnce({ ...second, contexts: [connection.contexts[0]] })
    await next.actions.connect(paths, true)
    expect(next.store.getState().error).toContain('预选')
    expect(next.store.getState().target).toBeNull()
    await next.actions.retry()
    expect(calls().slice(3)).toEqual(['kube_connect'])
    expect(targets()).toHaveLength(1)
    invoke.mockResolvedValueOnce(newer).mockResolvedValueOnce(pods)
    await next.actions.switchScope(dev)
    expect(targets()).toHaveLength(2)
  })

  it('移除等待确认的连接会取消任务、释放迟到的会话，不恢复已移除的配置', async () => {
    const { add, first, current, remove } = await connected()
    add('qa')
    const pending = deferred<Connection>()
    invoke.mockReturnValueOnce(pending.promise)
    const connecting = current().actions.connect(paths, true)
    const id = invoke.mock.calls[3][1].id
    remove()
    expect(current()).toBe(first)
    expect(invoke).toHaveBeenLastCalledWith('kube_cancel', { id })
    pending.resolve(second)
    await connecting
    expect(invoke).toHaveBeenLastCalledWith('kube_disconnect', { session: second.session })
    expect(calls().slice(3)).toEqual(['kube_connect', 'kube_cancel', 'kube_disconnect'])
    expect(targets().map(item => item.session)).toEqual([connection.session])
  })

  it('切环境注销所有会话，原环境的迟到结果不能发布到新环境或覆盖其配置', async () => {
    const project = newProject({ name: 'api', path: 'D:/api', stack: [], scripts: [], git: null })
    set({ data: { ...initial, projects: [project] } })
    const { workspace, current, add } = await connected(project)
    add('qa')
    const delayed = deferred<RunResult>()
    invoke.mockResolvedValueOnce(second).mockResolvedValueOnce(newer).mockReturnValueOnce(delayed.promise)
    const connecting = current().actions.connect(paths, true)
    await vi.waitFor(() => expect(calls().at(-1)).toBe('kube_run'))
    const pending = invoke.mock.calls[5][1]
    workspace.dispose()
    expect(targets()).toEqual([])
    expect(invoke.mock.calls.slice(6)).toEqual([
      ['kube_disconnect', { session: connection.session }], ['kube_cancel', { id: pending.id }],
      ['kube_disconnect', { session: second.session }],
    ])
    const previous = get().data.projects[0].kube?.Local
    const production = { ...get().data.projects[0], env: 'Production' as const }
    set({ data: { ...initial, projects: [production] } })
    const next = createWorkspace(production)
    next.activate(true)
    expect(next.store.getState().connections).toHaveLength(1)
    const selected = next.store.getState().selected
    expect(selected.store.getState().settings.config).toBe('')
    selected.actions.configure({ config: 'D:/prod/config', context: 'qa' })
    const saved = get().data.projects[0].kube
    delayed.resolve(pods)
    await connecting
    expect(get().data.projects[0].kube).toBe(saved)
    expect(saved?.Local).toEqual(previous)
    expect(saved?.Production).toMatchObject({ connections: [{ config: 'D:/prod/config', context: 'qa' }] })
    expect(targets()).toEqual([])
    expect(invoke).toHaveBeenCalledTimes(9)
  })
})
