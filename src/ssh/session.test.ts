import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { passwordAuth, type Inventory, type InventorySnapshot, type Server, type SshStatus } from './model'
import { createSession } from './session'
import { useSshTarget } from './target'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const server: Server = {
  id: 'profile', name: '测试环境', host: 'dev.local', port: 2222, user: 'ops', auth: passwordAuth, keyPath: '',
}
const inventory: Inventory = { java: [], docker: [], dockerVersion: '26.1', warnings: ['权限受限'] }
const snapshot: InventorySnapshot = { data: inventory, collectedAt: 1750000000123 }
const connected = { fingerprint: 'SHA256:first' }
const calls = () => invoke.mock.calls.map(([command]) => command)
const requestId = () => invoke.mock.calls.filter(([command]) => command === 'ssh_connect').at(-1)![1].request.id

function deferred<Result>() {
  let resolve!: (value: Result) => void
  const promise = new Promise<Result>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.useFakeTimers()
  invoke.mockReset().mockImplementation(async command => {
    if (command === 'ssh_connect') return connected
    if (command === 'ssh_inventory') return snapshot
    if (command === 'ssh_status') return { live: true }
  })
})

afterEach(() => {
  vi.useRealTimers()
  useSshTarget.setState({ target: null, targets: [], requested: null })
})

describe('SSH 会话', () => {
  it('仅粘贴认证传递正文，错误回显的私钥片段和口令不会进入会话', async () => {
    const session = createSession()
    const marker = crypto.randomUUID().replaceAll('-', '')
    const secret = crypto.randomUUID()
    const kind = 'OPENSSH PRIVATE KEY'
    const content = [`-----BEGIN ${kind}-----`, marker, `-----END ${kind}-----`].join('\n')
    for (const reason of [content, marker.slice(5, 20), secret]) {
      invoke.mockRejectedValueOnce(new Error(`拒绝认证 ${reason}`))
      await session.connect({ ...server, auth: 'inline' }, secret, content)
      expect(session.store.getState().error).toContain('连接失败')
      expect(JSON.stringify(session.store.getState())).not.toContain(reason)
      expect(useSshTarget.getState().target).toBeNull()
    }
    for (const target of [server, { ...server, auth: 'key' as const, keyPath: 'D:/key' }]) {
      invoke.mockClear()
      await session.connect(target, secret, content)
      expect(invoke.mock.calls[0][1].request).not.toHaveProperty('keyContent')
      await session.disconnect()
    }
  })

  it('首次清单成功后才发布四个目标字段，刷新不重复发布，断开立即撤下', async () => {
    const session = createSession()
    const pending = deferred<InventorySnapshot>()
    invoke.mockResolvedValueOnce(connected).mockReturnValueOnce(pending.promise)
    const connecting = session.connect({ ...server, auth: 'key', keyPath: 'D:/keys/dev' }, crypto.randomUUID())
    await Promise.resolve()
    expect(session.store.getState().phase).toBe('checking')
    expect(useSshTarget.getState().target).toBeNull()
    pending.resolve(snapshot)
    await connecting
    const target = useSshTarget.getState().target
    expect(target).toEqual({ session: requestId(), host: server.host, user: server.user, port: server.port })
    await session.refresh()
    expect(useSshTarget.getState().target).toBe(target)
    const closing = session.disconnect()
    expect(useSshTarget.getState().target).toBeNull()
    await closing
  })

  it('旧会话晚到的断开与检查结果不能清除或覆盖新目标', async () => {
    const old = createSession()
    const next = createSession()
    const pending = deferred<InventorySnapshot>()
    invoke.mockResolvedValueOnce(connected).mockReturnValueOnce(pending.promise)
    const first = old.connect(server, 'first')
    await Promise.resolve()
    const closing = old.disconnect()
    await next.connect({ ...server, host: 'new.test' }, 'second')
    const target = useSshTarget.getState().target
    expect(target?.host).toBe('new.test')
    pending.resolve(snapshot)
    await Promise.all([closing, first])
    expect(useSshTarget.getState().target).toBe(target)
    const replacement = { ...target!, session: crypto.randomUUID() }
    useSshTarget.setState({ target: replacement })
    await next.disconnect()
    expect(useSshTarget.getState().target).toBe(replacement)
  })

  it('只在手动连接后检查一次，刷新沿用会话 ID，断开立即清除清单和指纹', async () => {
    const session = createSession()
    await session.refresh()
    await session.status()
    expect(invoke).not.toHaveBeenCalled()
    const secret = crypto.randomUUID()
    await session.connect(server, secret)
    const id = requestId()
    expect(id).toMatch(/^[\da-f-]{36}$/)
    expect(invoke.mock.calls).toEqual([
      ['ssh_connect', { request: { id, host: 'dev.local', port: 2222, user: 'ops', auth: passwordAuth, keyPath: '', secret } }],
      ['ssh_inventory', { id }],
    ])
    expect(session.store.getState()).toMatchObject({ ...connected, phase: 'connected', inventory, checkedAt: snapshot.collectedAt })
    expect(JSON.stringify(session.store.getState())).not.toContain(secret)
    await session.connect(server, secret)
    await session.refresh()
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(invoke).toHaveBeenLastCalledWith('ssh_inventory', { id })
    const closing = session.disconnect()
    expect(session.store.getState()).not.toHaveProperty('inventory')
    expect(session.store.getState()).not.toHaveProperty('checkedAt')
    expect(session.store.getState().fingerprint).toBe('')
    await closing
    await session.disconnect()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id })
    expect(session.store.getState().phase).toBe('idle')
  })

  it('认证失败回收 ID 并遮蔽异常中的凭据，重试使用新 ID', async () => {
    const session = createSession()
    const secret = crypto.randomUUID()
    invoke.mockRejectedValueOnce(new Error(`拒绝认证 ${secret}`))
    await session.connect(server, secret)
    const first = requestId()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: first })
    expect(session.store.getState()).toMatchObject({ phase: 'idle', error: expect.stringContaining('拒绝认证') })
    expect(JSON.stringify(session.store.getState())).not.toContain(secret)
    await session.connect(server, crypto.randomUUID())
    expect(requestId()).not.toBe(first)
    expect(session.store.getState()).toMatchObject({ phase: 'connected', error: '' })
  })

  it('取消未完成的连接后拒绝迟到的成功结果，只清理旧连接', async () => {
    const session = createSession()
    const pending = deferred<typeof connected>()
    invoke.mockReturnValueOnce(pending.promise)
    const connecting = session.connect(server, 'first')
    const first = requestId()
    await session.connect(server, 'duplicate')
    await session.refresh()
    expect(calls()).toEqual(['ssh_connect'])
    await session.disconnect()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: first })
    await session.connect(server, 'second')
    pending.resolve({ fingerprint: 'late' })
    await connecting
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: first })
    expect(calls().filter(name => name === 'ssh_inventory')).toHaveLength(1)
    expect(session.store.getState()).toMatchObject({ ...connected, phase: 'connected', inventory })
  })

  it('检查时禁止重叠刷新，断开后丢弃旧结果', async () => {
    const session = createSession()
    const pending = deferred<InventorySnapshot>()
    await session.connect(server, 'first')
    invoke.mockReturnValueOnce(pending.promise)
    const checking = session.refresh()
    await session.refresh()
    await session.status()
    expect(calls()).toEqual(['ssh_connect', 'ssh_inventory', 'ssh_inventory'])
    await session.disconnect()
    await session.connect(server, 'second')
    pending.resolve({ data: { ...inventory, dockerVersion: 'stale' }, collectedAt: snapshot.collectedAt + 1 })
    await checking
    expect(session.store.getState().inventory).toEqual(inventory)
  })

  it('首次检查失败也能手动重试，刷新失败保留上次成功时间与结果', async () => {
    const session = createSession()
    invoke.mockResolvedValueOnce(connected).mockRejectedValueOnce('读取失败')
    await session.connect(server, 'first')
    expect(invoke).toHaveBeenLastCalledWith('ssh_status', { id: requestId(), checkedAt: 0 })
    expect(useSshTarget.getState().target).toBeNull()
    expect(session.store.getState().error).toContain('读取失败')
    expect(session.store.getState().checkedAt).toBeUndefined()
    await session.refresh()
    const { checkedAt } = session.store.getState()
    expect(useSshTarget.getState().target?.session).toBe(requestId())
    expect(session.store.getState().error).toBe('')
    invoke.mockRejectedValueOnce('超时')
    await session.refresh()
    expect(session.store.getState()).toMatchObject({ phase: 'connected', checkedAt, inventory })
    expect(session.store.getState().error).toContain('仍显示上次结果')
    expect(useSshTarget.getState().target?.session).toBe(requestId())
  })

  it('同步 MCP 新快照后用服务端时间增量查询，忽略相同或更旧的快照', async () => {
    const session = createSession()
    await session.connect(server, 'first')
    const target = useSshTarget.getState().target
    const newer = { data: { ...inventory, dockerVersion: '27.0', warnings: [] }, collectedAt: snapshot.collectedAt + 100 }
    invoke.mockRejectedValueOnce('查询超时')
    await session.refresh()
    expect(session.store.getState().error).toContain('仍显示上次结果')
    invoke.mockResolvedValueOnce({ live: true, snapshot: newer })
    await session.status()
    expect(invoke).toHaveBeenLastCalledWith('ssh_status', { id: requestId(), checkedAt: snapshot.collectedAt })
    expect(session.store.getState()).toMatchObject({ inventory: newer.data, checkedAt: newer.collectedAt, error: '' })
    for (const value of [undefined, snapshot, { ...snapshot, collectedAt: newer.collectedAt }]) {
      invoke.mockResolvedValueOnce({ live: true, snapshot: value })
      await session.status()
      expect(invoke).toHaveBeenLastCalledWith('ssh_status', { id: requestId(), checkedAt: newer.collectedAt })
      expect(session.store.getState().inventory).toBe(newer.data)
    }
    expect(useSshTarget.getState().target).toBe(target)
  })

  it('手动刷新使先前发出的状态请求失效，迟到的快照不能覆盖新结果', async () => {
    const session = createSession()
    await session.connect(server, 'first')
    const pending = deferred<SshStatus>()
    invoke.mockReturnValueOnce(pending.promise)
    const polling = session.status()
    const latest = { data: { ...inventory, dockerVersion: 'manual' }, collectedAt: snapshot.collectedAt + 200 }
    invoke.mockResolvedValueOnce(latest)
    await session.refresh()
    pending.resolve({ live: true, snapshot: { ...snapshot, collectedAt: latest.collectedAt - 1 } })
    await polling
    expect(session.store.getState()).toMatchObject({ inventory: latest.data, checkedAt: latest.collectedAt })
  })

  it('只允许一次状态查询，刷新使旧状态失效，确认掉线时释放连接', async () => {
    const session = createSession()
    await session.connect(server, 'first')
    const pending = deferred<SshStatus>()
    invoke.mockReturnValueOnce(pending.promise)
    const polling = session.status()
    await session.status()
    expect(calls().filter(name => name === 'ssh_status')).toHaveLength(1)
    await session.refresh()
    pending.resolve({ live: false })
    await polling
    expect(session.store.getState().phase).toBe('connected')
    invoke.mockRejectedValueOnce('暂不可用')
    await session.status()
    expect(session.store.getState().statusError).toContain('暂不可用')
    invoke.mockResolvedValueOnce({ live: false, snapshot })
    await session.status()
    expect(invoke).toHaveBeenLastCalledWith('ssh_disconnect', { id: requestId() })
    expect(session.store.getState()).toMatchObject({ phase: 'idle', error: expect.stringContaining('重新连接') })
    expect(useSshTarget.getState().target).toBeNull()
    expect(session.store.getState().inventory).toBeUndefined()
  })
})
