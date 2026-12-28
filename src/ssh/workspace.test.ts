import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initial, newProject, type Project } from '../model'
import { get, set } from '../store'
import { draftFor, endpoint, passwordAuth, restore, savedCredential, serverFor, validateInlineKey, type Server, type SshStatus } from './model'
import { createWorkspace } from './workspace'
import { useSshTarget } from './target'

const { invoke, pickPath, confirmAction } = vi.hoisted(() => ({
  invoke: vi.fn(), pickPath: vi.fn(), confirmAction: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../bridge', () => ({ pickPath, confirmAction, desktop: true, failure: vi.fn(), notify: vi.fn() }))

const first: Server = { id: 'first', name: '主机一', host: 'one.test', port: 22, user: 'ops', auth: passwordAuth, keyPath: '' }
const second: Server = { ...first, id: 'second', name: '主机二', host: 'two.test', auth: 'key', keyPath: 'D:/keys/dev' }
const project = newProject({ name: '服务端', path: 'D:/api', git: null, stack: [], scripts: [] })
project.ssh = { Local: { servers: [first, second], selected: first.id }, Dev: { servers: [second], selected: second.id } }
const other = { ...project, id: 'other' }
const stored = () => get().data.projects[0].ssh

function setup(scope?: Project) {
  const workspace = createWorkspace(scope)
  workspace.activate(true)
  return {
    ...workspace.actions, state: workspace.store.getState, get session() { return workspace.session },
    activate: workspace.activate, dispose: workspace.dispose,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  set({ ready: false, data: { ...initial, projects: [project, other], current: project.id } })
  confirmAction.mockReset().mockResolvedValue(true)
  pickPath.mockReset()
  invoke.mockReset().mockImplementation(async command => {
    if (command === 'ssh_connect') return { fingerprint: 'SHA256:verified' }
    if (command === 'ssh_inventory') return { data: { java: [], docker: [], dockerVersion: 'runtime', warnings: [] }, collectedAt: 1000 }
    if (command === 'ssh_status') return { live: true }
  })
})

afterEach(() => {
  vi.useRealTimers()
  useSshTarget.setState({ target: null, targets: [], requested: null })
})

describe('服务器配置范围', () => {
  it('粘贴私钥可保存认证方式，正文和口令仅随本次连接传入', async () => {
    const ssh = setup(project)
    ssh.select(second.id)
    ssh.edit('auth', 'inline')
    ssh.save()
    const profile: Server = { ...second, auth: 'inline', keyPath: '' }
    expect(stored()?.Local?.servers[1]).toEqual(profile)
    expect(setup(get().data.projects[0]).state().draft).toEqual(draftFor(profile))
    const secret = crypto.randomUUID()
    const marker = crypto.randomUUID().replaceAll('-', '')
    const kind = 'OPENSSH PRIVATE KEY'
    const keyContent = [`\uFEFF-----BEGIN ${kind}-----`, marker, `-----END ${kind}-----`, ''].join('\r\n')
    const extra = { ...profile, keyContent, secret, keyPath: second.keyPath }
    expect(restore({ selected: second.id, servers: [extra] }).servers).toEqual([profile])
    await ssh.connect(secret, keyContent)
    const request = invoke.mock.calls[0][1].request
    expect(request).toMatchObject({ auth: 'inline', keyPath: '', keyContent, secret })
    expect(useSshTarget.getState().target).toEqual({ session: request.id, host: second.host, user: second.user, port: second.port })
    for (const state of [get().data, ssh.state(), ssh.session.store.getState(), useSshTarget.getState()]) {
      for (const value of [secret, marker, 'keyContent']) expect(JSON.stringify(state)).not.toContain(value)
    }
    await ssh.dispose()
  })

  it('拒绝公钥、路径、空白、残缺、重复和超长私钥，也拦截误粘贴到密码框的私钥', async () => {
    const ssh = setup(project)
    const block = '-----BEGIN PRIVATE KEY-----\nYQ==\n-----END PRIVATE KEY-----'
    await ssh.connect(block.replaceAll('\n', ''))
    expect(ssh.state().error).toContain('粘贴私钥')
    ssh.edit('auth', 'inline')
    for (const content of [
      '', '   ', 'ssh-ed25519 AAAA', 'C:/keys/test', block.replace('END', 'END RSA'), block.replace('YQ==', ' '),
      block.replace('YQ==', '\0'), block.repeat(2), '中'.repeat(50_000), 'a'.repeat(131073),
    ]) {
      await ssh.connect('', content)
      expect(ssh.state().error).toContain('私钥')
    }
    expect(invoke).not.toHaveBeenCalled()
    expect(ssh.session.store.getState().phase).toBe('idle')
  })

  it('识别不同私钥封装及两种换行符', () => {
    for (const kind of ['PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'EC PRIVATE KEY', 'RSA PRIVATE KEY', 'OPENSSH PRIVATE KEY']) {
      for (const newline of ['\n', '\r\n']) {
        const text = [`-----BEGIN ${kind}-----`, 'YQ==', `-----END ${kind}-----`].join(newline)
        expect(() => validateInlineKey(` \uFEFF${text} \n`)).not.toThrow()
      }
    }
  })

  it('保存、重命名、切换和删除只更新当前项目环境，未保存编辑与凭据不写入项目', async () => {
    const ssh = setup(project)
    expect(ssh.state().draft).toEqual(draftFor(first))
    expect(invoke).not.toHaveBeenCalled()
    ssh.select('')
    ssh.edit('name', '主机三')
    ssh.edit('host', ' [2001:db8::2] ')
    ssh.edit('port', '2200')
    ssh.edit('user', ' dev ')
    ssh.edit('auth', 'key')
    pickPath.mockResolvedValueOnce('C:/keys/id_ed25519')
    await ssh.pick()
    expect(pickPath).toHaveBeenCalledWith(false)
    expect(stored()).toBe(project.ssh)
    ssh.save()
    const { id } = ssh.state().draft
    const third = { id, name: '主机三', host: '2001:db8::2', port: 2200, user: 'dev', auth: 'key', keyPath: 'C:/keys/id_ed25519' }
    expect(stored()?.Local).toEqual({ selected: id, servers: [first, second, third] })
    expect(endpoint(third)).toBe('[2001:db8::2]:2200')
    const secret = crypto.randomUUID()
    await ssh.connect(secret)
    const request = invoke.mock.calls[0][1].request
    expect(request).toEqual({ id: expect.any(String), host: third.host, port: 2200, user: 'dev', auth: 'key', keyPath: third.keyPath, secret })
    expect(request.id).not.toBe(id)
    ssh.edit('host', 'ignored')
    ssh.edit('name', '改名')
    ssh.save()
    expect(stored()?.Local?.servers[2]).toEqual({ ...third, name: '改名' })
    for (const value of [secret, request.id, 'SHA256:verified', 'runtime']) {
      expect(JSON.stringify(get().data)).not.toContain(value)
      expect(JSON.stringify(ssh.state())).not.toContain(value)
    }
    ssh.select(first.id)
    expect(invoke.mock.calls.some(([name]) => name === 'ssh_disconnect')).toBe(false)
    expect(useSshTarget.getState().target?.session).toBe(request.id)
    expect(ssh.session.store.getState().inventory).toBeUndefined()
    expect(ssh.state().draft.keyPath).toBe('')
    expect(stored()?.Local?.selected).toBe(first.id)
    await Promise.resolve()
    ssh.edit('host', 'unsaved')
    ssh.select(id)
    expect(stored()?.Local?.servers[0]).toEqual(first)
    confirmAction.mockResolvedValueOnce(false)
    await ssh.remove()
    expect(stored()?.Local?.servers).toHaveLength(3)
    await ssh.remove()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: request.id })
    expect(stored()?.Local).toEqual({ selected: second.id, servers: [first, second] })
    expect(stored()?.Dev).toEqual(project.ssh?.Dev)
    expect(get().data.projects[1]).toBe(other)
    expect(setup(get().data.projects[0]).state().draft).toEqual(draftFor(second))
  })

  it('独立配置保存后可恢复，空口令可连接，切换回密码移除私钥路径', async () => {
    const ssh = setup()
    ssh.edit('host', 'localhost')
    ssh.edit('user', 'tester')
    ssh.edit('auth', 'key')
    ssh.edit('keyPath', second.keyPath)
    ssh.save()
    expect(ssh.state().draft.name).toBe('tester@localhost:22')
    expect(setup().state().draft).toEqual(ssh.state().draft)
    await ssh.connect('')
    expect(invoke.mock.calls[0][1].request).toMatchObject({ auth: 'key', keyPath: second.keyPath, secret: '' })
    ssh.activate(false)
    expect(ssh.session.store.getState().phase).toBe('connected')
    ssh.activate(true)
    await ssh.session.disconnect()
    ssh.edit('auth', passwordAuth)
    expect(ssh.state().draft.keyPath).toBe('')
    ssh.save()
    expect(ssh.state().servers[0].keyPath).toBe('')
    await ssh.remove()
    expect(ssh.state().draft).toEqual(draftFor())
    expect(get().data.projects[0]).toBe(project)
    expect(setup().state().servers).toEqual([])
  })

  it('白名单恢复配置，忽略重复、无效记录和额外字段', () => {
    const polluted = { ...first, keyPath: 'secret-path', secret: 'discard', inventory: {}, session: 'discard' }
    expect(restore({ selected: 'unknown', servers: [polluted, first, { ...second, port: 0 }] }))
      .toEqual({ selected: first.id, servers: [first] })
    const draft = draftFor(second)
    for (const patch of [
      { host: 'ops@host' }, { host: 'ssh://localhost' }, { host: 'host:22' }, { host: '' }, { user: ' ' },
      { port: '-1' }, { port: '65536' }, { port: '2.2' }, { port: '0' }, { keyPath: '' },
      { keyPath: '-----BEGIN OPENSSH PRIVATE KEY-----' }, { keyPath: 'not-a-local-path' },
    ]) expect(() => serverFor({ ...draft, ...patch })).toThrow()
  })

  it('空密码和重复名称可纠正，未通过校验不会调用后端', async () => {
    const ssh = setup(project)
    await ssh.connect('')
    expect(ssh.state().error).toContain('密码')
    ssh.edit('name', second.name)
    ssh.save()
    expect(ssh.state().error).toContain('名称')
    expect(stored()).toBe(project.ssh)
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('记住 SSH 凭据', () => {
  const reference = crypto.randomUUID()
  const remembered = { ...first, credentialId: reference }
  const scope: Project = { ...project, ssh: { Local: { selected: first.id, servers: [remembered] } } }

  it('新建服务器在认证成功后才保存配置和引用，重连不回传任何凭据', async () => {
    const ssh = setup(project)
    ssh.select('')
    ssh.edit('host', 'localhost')
    ssh.edit('user', 'tester')
    expect(ssh.state().remember).toBe(false)
    ssh.rememberCredential(true)
    const secret = crypto.randomUUID()
    invoke.mockRejectedValueOnce('认证失败')
    await ssh.connect(secret)
    expect(stored()?.Local?.servers).toHaveLength(2)
    invoke.mockResolvedValueOnce({ fingerprint: 'trusted', credentialId: reference })
    await ssh.connect(secret)
    const profile = stored()?.Local?.servers[2]
    expect(profile).toMatchObject({ host: 'localhost', user: 'tester', credentialId: reference })
    expect(JSON.stringify(get().data)).not.toContain(secret)
    expect(JSON.stringify(ssh.state())).not.toContain(secret)
    expect(ssh.state().draft).not.toHaveProperty('credentialId')
    await ssh.dispose()
    const reopened = setup(get().data.projects[0])
    await reopened.connect('')
    const request = invoke.mock.calls.at(-2)![1].request
    expect(request.credential).toEqual({ projectId: project.id, environment: 'Local', serverId: profile!.id, reuse: reference })
    expect(request.secret).toBe('')
    expect(request).not.toHaveProperty('keyContent')
    await reopened.dispose()
  })

  it('允许改名，保存不同地址、账号、认证方式或路径时丢弃凭据引用', () => {
    const ssh = setup(scope)
    ssh.edit('name', '已改名')
    ssh.save()
    expect(stored()?.Local?.servers[0].credentialId).toBe(reference)
    const file = { ...second, credentialId: reference }
    for (const patch of [{ host: 'elsewhere' }, { port: '23' }, { user: 'new' }, { auth: 'inline' as const }, { keyPath: 'D:/new' }]) {
      expect(savedCredential([file], { ...draftFor(file), ...patch })).toBeUndefined()
    }
    ssh.edit('host', 'different.test')
    ssh.save()
    expect(stored()?.Local?.servers[0]).not.toHaveProperty('credentialId')
    expect(restore({ selected: first.id, servers: [{ ...first, credentialId: 'invalid' }] }).servers[0]).toEqual(first)
  })

  it('失败的更新保留旧凭据，取消忘记不变，确认后恢复手动输入', async () => {
    const ssh = setup(scope)
    ssh.setManual(true)
    ssh.rememberCredential(true)
    invoke.mockRejectedValueOnce('认证失败')
    await ssh.connect(crypto.randomUUID())
    expect(ssh.state().servers[0]).toEqual(remembered)
    ssh.setManual(false)
    confirmAction.mockResolvedValueOnce(false)
    await ssh.eraseCredential()
    expect(ssh.state().servers[0]).toEqual(remembered)
    await ssh.eraseCredential()
    expect(stored()?.Local?.servers[0]).toEqual(first)
    await ssh.connect('')
    expect(ssh.state().error).toContain('密码')
  })

  it('独立配置保留明确保存和记住凭据的服务器，临时连接不写入配置', async () => {
    const ssh = setup()
    ssh.edit('host', 'one.test')
    ssh.edit('user', 'operator')
    ssh.save()
    ssh.select('')
    ssh.edit('host', 'two.test')
    ssh.edit('user', 'operator')
    ssh.rememberCredential(true)
    invoke.mockResolvedValueOnce({ fingerprint: 'trusted', credentialId: reference })
    await ssh.connect(crypto.randomUUID())
    expect(get().data.standaloneSsh?.servers).toHaveLength(2)
    expect(setup().state().draft.host).toBe('two.test')
    ssh.select('')
    ssh.edit('host', 'three.test')
    ssh.edit('user', 'operator')
    await ssh.connect(crypto.randomUUID())
    expect(ssh.state().temporary.map(item => item.host)).toEqual(['three.test'])
    expect(get().data.standaloneSsh?.servers).toHaveLength(2)
    expect(stored()).toBe(project.ssh)
    await ssh.dispose()
  })
})

describe('连接生命周期', () => {
  it('保留两台服务器的独立清单和状态，断开一台不会影响另一台', async () => {
    const ssh = setup(project)
    const firstInventory = { java: [], docker: [], dockerVersion: 'first', warnings: [] }
    const secondInventory = { ...firstInventory, dockerVersion: 'second' }
    invoke.mockResolvedValueOnce({ fingerprint: 'one' }).mockResolvedValueOnce({ data: firstInventory, collectedAt: 1000 })
    await ssh.connect(crypto.randomUUID())
    const firstSession = ssh.session
    const firstId = firstSession.target()
    ssh.select(second.id)
    invoke.mockResolvedValueOnce({ fingerprint: 'two' }).mockResolvedValueOnce({ data: secondInventory, collectedAt: 2000 })
    await ssh.connect('')
    const secondSession = ssh.session
    const secondId = secondSession.target()
    expect(ssh.state().phases).toEqual({ first: 'connected', second: 'connected' })
    expect(useSshTarget.getState().targets.map(item => item.session)).toEqual([firstId, secondId])
    expect(secondSession.store.getState().inventory).toEqual(secondInventory)
    ssh.select(first.id)
    expect(ssh.session).toBe(firstSession)
    expect(firstSession.store.getState().inventory).toEqual(firstInventory)
    await firstSession.disconnect()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: firstId })
    expect(useSshTarget.getState().targets.map(item => item.session)).toEqual([secondId])
    expect(secondSession.store.getState().inventory).toEqual(secondInventory)
    await ssh.dispose()
    expect(useSshTarget.getState().targets).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('后台完成连接并加密保存时不切走当前服务器', async () => {
    const ssh = setup(project)
    const reference = crypto.randomUUID()
    let finish!: (value: { fingerprint: string; credentialId: string }) => void
    let confirm!: (value: boolean) => void
    invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    confirmAction.mockReturnValueOnce(new Promise(resolve => { confirm = resolve }))
    ssh.rememberCredential(true)
    const connecting = ssh.connect(crypto.randomUUID())
    ssh.select(second.id)
    const removing = ssh.remove()
    finish({ fingerprint: 'one', credentialId: reference })
    await connecting
    expect(ssh.state().draft).toEqual(draftFor(second))
    expect(stored()?.Local).toEqual({ selected: second.id, servers: [{ ...first, credentialId: reference }, second] })
    expect(ssh.state().phases.first).toBe('connected')
    confirm(true)
    await removing
    expect(stored()?.Local?.servers).toEqual([{ ...first, credentialId: reference }])
    expect(ssh.session.store.getState().phase).toBe('connected')
    await ssh.dispose()
  })

  it('跳到共享页保留会话，后台只查状态，返回后复用原清单', async () => {
    const ssh = setup(project)
    await ssh.connect(crypto.randomUUID())
    const { inventory } = ssh.session.store.getState()
    const target = useSshTarget.getState().target
    const revision = ssh.state().revision
    ssh.activate(false)
    expect(ssh.state().revision).toBeGreaterThan(revision)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(invoke.mock.calls.map(([name]) => name)).toEqual(['ssh_connect', 'ssh_inventory', 'ssh_status'])
    expect(invoke).toHaveBeenLastCalledWith('ssh_status', { id: target?.session, checkedAt: 1000 })
    ssh.activate(true)
    expect(invoke.mock.calls.filter(([name]) => name === 'ssh_status')).toHaveLength(2)
    expect(ssh.session.store.getState().inventory).toBe(inventory)
    expect(useSshTarget.getState().target).toBe(target)
    expect(vi.getTimerCount()).toBe(1)
    ssh.activate(false)
    await ssh.dispose()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: target?.session })
    expect(useSshTarget.getState().target).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(ssh.session.store.getState().inventory).toBeUndefined()
  })

  it('后台掉线时清空目标并停止轮询，返回不自动重连', async () => {
    const ssh = setup(project)
    await ssh.connect(crypto.randomUUID())
    ssh.activate(false)
    invoke.mockResolvedValueOnce({ live: false })
    await vi.advanceTimersByTimeAsync(180_000)
    expect(useSshTarget.getState().target).toBeNull()
    expect(ssh.session.store.getState().inventory).toBeUndefined()
    ssh.activate(true)
    expect(ssh.session.store.getState().error).toContain('重新连接')
    expect(invoke.mock.calls.map(([name]) => name)).toEqual(['ssh_connect', 'ssh_inventory', 'ssh_status', 'ssh_disconnect'])
  })

  it('后台检查与重新进入页面都同步新增快照，不额外查询远端', async () => {
    const ssh = setup(project)
    await ssh.connect(crypto.randomUUID())
    const id = useSshTarget.getState().target?.session
    ssh.activate(false)
    const background = { java: [], docker: [], dockerVersion: '27.1', warnings: [] }
    invoke.mockResolvedValueOnce({ live: true, snapshot: { data: background, collectedAt: 2000 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ssh.session.store.getState()).toMatchObject({ inventory: background, checkedAt: 2000 })
    const current = { ...background, dockerVersion: '28.0' }
    invoke.mockResolvedValueOnce({ live: true, snapshot: { data: current, collectedAt: 3000 } })
    ssh.activate(true)
    expect(invoke).toHaveBeenLastCalledWith('ssh_status', { id, checkedAt: 2000 })
    await Promise.resolve()
    expect(ssh.session.store.getState()).toMatchObject({ inventory: current, checkedAt: 3000 })
    expect(invoke.mock.calls.filter(([name]) => name === 'ssh_inventory')).toHaveLength(1)
    expect(stored()).toBe(project.ssh)
  })

  it('握手期间离页取消，迟到的连接结果不会触发检查或共享', async () => {
    const ssh = setup(project)
    const connecting = ssh.connect(crypto.randomUUID())
    const { id } = invoke.mock.calls[0][1].request
    ssh.activate(false)
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id })
    await connecting
    expect(invoke.mock.calls.some(([name]) => name === 'ssh_inventory')).toBe(false)
    expect(useSshTarget.getState().target).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('切换项目或环境卸载旧工作区，迟到的状态查询不能影响新目标', async () => {
    const previous = setup(project)
    await previous.connect(crypto.randomUUID())
    let finish!: (value: SshStatus) => void
    invoke.mockReturnValueOnce(new Promise<SshStatus>(resolve => { finish = resolve }))
    const polling = previous.session.status()
    await previous.dispose()
    expect(useSshTarget.getState().target).toBeNull()
    const next = setup({ ...project, env: 'Dev' })
    await next.connect('')
    finish({ live: false })
    await polling
    expect(useSshTarget.getState().target?.host).toBe(second.host)
    expect(next.session.store.getState().phase).toBe('connected')
    await next.remove()
    expect(useSshTarget.getState().target).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('原生对话框', () => {
  it('确认重置后清除过期指纹错误，仍需手动连接', async () => {
    const ssh = setup(project)
    invoke.mockRejectedValueOnce('主机指纹已变化')
    await ssh.connect(crypto.randomUUID())
    expect(ssh.session.store.getState().error).toContain('主机指纹已变化')
    invoke.mockResolvedValueOnce(true)
    await ssh.forget()
    expect(ssh.session.store.getState()).toMatchObject({ phase: 'idle', error: '' })
    expect(invoke).toHaveBeenLastCalledWith('ssh_forget', { host: first.host, port: first.port })
  })

  it('忘记指纹只提交主机与端口，区分取消、确认和异常', async () => {
    const ssh = setup()
    ssh.edit('host', '[::1]')
    invoke.mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockRejectedValueOnce('无法重置')
    await ssh.forget()
    expect(invoke).toHaveBeenCalledWith('ssh_forget', { host: '::1', port: 22 })
    expect(ssh.state().notice).toContain('未更改')
    await ssh.forget()
    expect(ssh.state().notice).toContain('已忘记 [::1]:22')
    await ssh.forget()
    expect(ssh.state()).toMatchObject({ error: '无法重置', task: '', notice: '' })
  })

  it('离开前未完成的文件选择和删除确认均不能回写', async () => {
    const ssh = setup(project)
    ssh.select(second.id)
    pickPath.mockResolvedValueOnce('D:/late')
    const picking = ssh.pick()
    ssh.activate(false)
    ssh.activate(true)
    await picking
    expect(ssh.state().draft.keyPath).toBe(second.keyPath)
    const removing = ssh.remove()
    ssh.activate(false)
    await removing
    await ssh.connect('ignored')
    expect(invoke).not.toHaveBeenCalled()
    expect(stored()?.Local?.servers).toHaveLength(2)
  })
})
