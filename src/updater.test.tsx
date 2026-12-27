import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initial, newProject } from './model'
import { Settings } from './Preferences'
import * as workspace from './store'
import { UpdateAvailable } from './UpdatePanel'
import { checkUpdates, downloadUpdate, installUpdate, saveUpdatePreferences, startUpdater, toggleSkip, useUpdater } from './updater'
import { setTrayHidden } from './visibility'

const { invoke, listen, bridge } = vi.hoisted(() => ({
  invoke: vi.fn(), listen: vi.fn(), bridge: { desktop: true, failure: vi.fn(), notify: vi.fn() },
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen }))
vi.mock('./bridge', () => bridge)

const info = { version: '1.0.0', automatic: true, portable: true }
const release = { version: '1.2.0', date: '2026-12-20T12:30:00Z', notes: '<img src="remote">\n[说明](https://example.com)' }
const commands = {
  updater_info: vi.fn(), updater_check: vi.fn(), updater_download: vi.fn(), updater_cancel: vi.fn(), updater_install: vi.fn(),
  save_state: vi.fn(),
}
const stop = vi.fn()
const read = useUpdater.getState
const view = () => renderToStaticMarkup(<><Settings /><UpdateAvailable /></>)
const tick = () => vi.advanceTimersByTimeAsync(0)
let dispose: ReturnType<typeof startUpdater>

function pending() {
  let resolve!: () => void
  let reject!: (error: string) => void
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.stubEnv('PROD', true)
  vi.spyOn(React, 'useSyncExternalStore').mockImplementation((_subscribe, current) => current())
  bridge.desktop = true
  workspace.set({ data: initial, ready: true, starting: {}, startingRuns: 0 })
  useUpdater.setState(useUpdater.getInitialState(), true)
  commands.updater_info.mockResolvedValue(info)
  commands.updater_check.mockResolvedValue(release)
  invoke.mockImplementation(async (command: keyof typeof commands, ...args: unknown[]) => commands[command](...args))
  listen.mockResolvedValue(stop)
})

afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('启动检查与偏好', () => {
  it('旧数据无项目也有更新区，默认自动检查、关闭直连，仅在延迟后查询且安全显示纯文本', async () => {
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(7999)
    expect(view()).toContain('data-testid="update-panel"')
    expect(view()).toContain('便携版')
    expect(view()).toMatch(/data-testid="update-auto"[^>]*checked/)
    expect(view()).not.toMatch(/data-testid="update-direct"[^>]*checked/)
    expect(commands.updater_check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(commands.updater_check).toHaveBeenCalledWith({ direct: false })
    expect(view()).toContain('data-testid="update-available"')
    expect(view()).toContain('data-testid="update-notes"')
    expect(view()).toContain('&lt;img src=&quot;remote&quot;&gt;\n[说明]')
    expect(view()).not.toContain('<a href=')
    expect(commands.updater_download).not.toHaveBeenCalled()
    expect(commands.updater_install).not.toHaveBeenCalled()
  })

  it.each(['开发', 'QA', '关闭偏好', '等待中关闭', '手动已查'])('%s 时不自动检查，手动检查仍然可用', async mode => {
    if (mode === '开发') vi.stubEnv('PROD', false)
    if (mode === 'QA') commands.updater_info.mockResolvedValue({ ...info, automatic: false })
    if (mode === '关闭偏好') saveUpdatePreferences({ autoCheck: false })
    dispose = startUpdater()
    await tick()
    if (mode === '等待中关闭') saveUpdatePreferences({ autoCheck: false })
    if (mode === '手动已查') await checkUpdates()
    await vi.advanceTimersByTimeAsync(30000)
    expect(commands.updater_check).toHaveBeenCalledTimes(mode === '手动已查' ? 1 : 0)
    if (mode !== '手动已查') await checkUpdates()
    expect(read().release).toEqual(release)
  })

  it('浏览器预览不调用原生命令，手动检查给出桌面端提示', async () => {
    bridge.desktop = false
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(30000)
    await checkUpdates()
    expect(invoke).not.toHaveBeenCalled()
    expect(view()).toContain('桌面端')
  })

  it('构建信息不可用时不自动联网，手动重试会重新读取版本', async () => {
    commands.updater_info.mockRejectedValueOnce('读取版本失败')
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(10000)
    expect(commands.updater_check).not.toHaveBeenCalled()
    expect(view()).toContain('读取版本失败')
    await checkUpdates()
    expect(commands.updater_info).toHaveBeenCalledTimes(2)
    expect(read().release).toEqual(release)
    expect(read().error).toBeUndefined()
  })

  it('托盘隐藏及最小化期间延后，只在真正可见时检查一次', async () => {
    let hidden = false
    const page = Object.assign(new EventTarget(), {
      visibilityState: 'visible', documentElement: {
        hasAttribute: () => hidden, toggleAttribute: (_name: string, flag: boolean) => { hidden = flag },
      },
    })
    vi.stubGlobal('document', page)
    dispose = startUpdater()
    await tick()
    setTrayHidden(true)
    await vi.advanceTimersByTimeAsync(12000)
    page.visibilityState = 'hidden'
    setTrayHidden(false)
    expect(commands.updater_check).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    page.dispatchEvent(new Event('visibilitychange'))
    await tick()
    setTrayHidden(true)
    setTrayHidden(false)
    expect(commands.updater_check).toHaveBeenCalledTimes(1)
  })

  it('失败也记录检查时间，24 小时内重启不重复请求，设置中可见错误且无弹窗', async () => {
    commands.updater_check.mockRejectedValueOnce('网络不可用')
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(8000)
    expect(view()).toContain('检查失败 · 网络不可用')
    expect(view()).toContain('重试检查')
    expect(bridge.failure).not.toHaveBeenCalled()
    expect(bridge.notify).not.toHaveBeenCalled()
    await workspace.flush()
    const saved = JSON.parse(commands.save_state.mock.lastCall![0].payload)
    expect(saved.updates.lastCheckedAt).toBe(Date.now())
    dispose?.()
    workspace.set({ data: saved })
    vi.setSystemTime(saved.updates.lastCheckedAt + 24 * 3600000 - 1)
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(8000)
    expect(commands.updater_check).toHaveBeenCalledTimes(1)
    dispose?.()
    vi.setSystemTime(saved.updates.lastCheckedAt + 24 * 3600000)
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(8000)
    expect(commands.updater_check).toHaveBeenCalledTimes(2)
  })

  it('跳过只屏蔽该版本，手动检查可查看和下载，撤销后恢复状态栏入口', async () => {
    saveUpdatePreferences({ skippedVersion: release.version, direct: true })
    dispose = startUpdater()
    await vi.advanceTimersByTimeAsync(8000)
    expect(commands.updater_check).toHaveBeenCalledWith({ direct: true })
    expect(view()).toContain('撤销跳过')
    expect(view()).not.toContain('update-available')
    expect(view()).not.toContain('update-notes')
    await checkUpdates()
    expect(view()).toContain('update-notes')
    expect(view()).toContain('update-download')
    expect(view()).not.toContain('update-available')
    toggleSkip()
    expect(view()).toContain('update-available')
    toggleSkip()
    expect(view()).not.toContain('update-download')
    await workspace.flush()
    expect(JSON.parse(commands.save_state.mock.lastCall![0].payload).updates).toMatchObject({ skippedVersion: release.version, direct: true })
    commands.updater_check.mockResolvedValueOnce({ ...release, version: '1.3.0' })
    await checkUpdates()
    expect(view()).toContain('update-available')
    expect(view()).toContain('跳过此版')
    commands.updater_check.mockResolvedValueOnce(null)
    await checkUpdates()
    expect(view()).toContain('已是最新版本')
    expect(view()).not.toContain('update-available')
  })
})

describe('下载与取消', () => {
  beforeEach(async () => { await checkUpdates() })

  it('以下载时的直连偏好发起单次请求，过滤其他版本和过期事件，取消后可重新下载', async () => {
    expect(commands.updater_check).toHaveBeenCalledWith({ direct: false })
    saveUpdatePreferences({ direct: true })
    const request = pending()
    commands.updater_download.mockReturnValueOnce(request.promise)
    const downloading = downloadUpdate()
    await tick()
    await downloadUpdate()
    await checkUpdates()
    await installUpdate()
    expect(commands.updater_check).toHaveBeenCalledTimes(1)
    expect(commands.updater_download).toHaveBeenCalledTimes(1)
    expect(commands.updater_download).toHaveBeenCalledWith({ version: release.version, direct: true })
    expect(commands.updater_install).not.toHaveBeenCalled()
    expect(listen).toHaveBeenCalledWith('updater-progress', expect.any(Function))
    expect(listen).toHaveBeenCalledBefore(commands.updater_download)
    const emit = listen.mock.calls[0][1]
    emit({ payload: { version: 'old', received: 512, total: 1024 } })
    expect(read().progress).toBeUndefined()
    emit({ payload: { version: release.version, received: 1024, total: null } })
    expect(view()).toContain('已下载 1.0 KB')
    emit({ payload: { version: release.version, received: 1024, total: 4096 } })
    expect(view()).toContain('25%')
    read().cancel!()
    read().cancel!()
    expect(commands.updater_cancel).toHaveBeenCalledTimes(1)
    expect(view()).toContain('正在取消')
    request.reject('已取消')
    await downloading
    expect(stop).toHaveBeenCalledOnce()
    expect(view()).toContain('已取消下载')
    expect(view()).toContain('update-download')
    expect(view()).not.toContain('update-install')
    saveUpdatePreferences({ direct: false })
    await downloadUpdate()
    emit({ payload: { version: release.version, received: 4096, total: 4096 } })
    expect(read().progress).toBeUndefined()
    expect(commands.updater_download).toHaveBeenLastCalledWith({ version: release.version, direct: false })
    expect(view()).toContain('update-install')
    expect(commands.updater_install).not.toHaveBeenCalled()
  })

  it('取消请求失败后保持下载，可再次取消，等待原请求结束', async () => {
    const request = pending()
    commands.updater_download.mockReturnValueOnce(request.promise)
    commands.updater_cancel.mockRejectedValueOnce('暂时无法取消')
    const downloading = downloadUpdate()
    await tick()
    read().cancel!()
    await tick()
    expect(view()).toContain('重试取消')
    expect(read().phase).toBe('downloading')
    expect(stop).not.toHaveBeenCalled()
    read().cancel!()
    request.reject('取消下载')
    await downloading
    expect(commands.updater_cancel).toHaveBeenCalledTimes(2)
    expect(read().error).toBeUndefined()
    expect(read().phase).toBe('idle')
    expect(stop).toHaveBeenCalledOnce()
  })

  it('验签暂存先完成时，迟到的取消失败不覆盖待安装状态', async () => {
    const transfer = pending()
    const cancellation = pending()
    commands.updater_download.mockReturnValueOnce(transfer.promise)
    commands.updater_cancel.mockReturnValueOnce(cancellation.promise)
    const downloading = downloadUpdate()
    await tick()
    read().cancel!()
    transfer.resolve()
    await downloading
    cancellation.reject('已结束')
    await tick()
    expect(read().phase).toBe('downloaded')
    expect(read().error).toBeUndefined()
    expect(commands.updater_install).not.toHaveBeenCalled()
  })

  it('监听失败不启动下载，验签失败保留版本并允许重试', async () => {
    listen.mockRejectedValueOnce('监听失败')
    await downloadUpdate()
    expect(commands.updater_download).not.toHaveBeenCalled()
    expect(view()).toContain('监听失败')
    commands.updater_download.mockRejectedValueOnce('签名无效')
    await downloadUpdate()
    expect(stop).toHaveBeenCalledOnce()
    expect(view()).toContain('重试下载')
    expect(view()).toContain('签名无效')
    expect(view()).not.toContain('update-install')
    await downloadUpdate()
    expect(view()).toContain('update-install')
    expect(read().error).toBeUndefined()
  })
})

describe('安装前保护', () => {
  beforeEach(async () => {
    await checkUpdates()
    await downloadUpdate()
    commands.updater_install.mockResolvedValue(false)
  })

  it('编排启动、单条命令等待启动或任一项目正在运行时不安装、不代停', async () => {
    workspace.set({ starting: { plan: { projectId: 'other', environment: 'Dev', step: 0, batchId: 'batch' } } })
    await installUpdate()
    expect(view()).toContain('手动停止')
    workspace.set({ starting: {}, startingRuns: 1 })
    await installUpdate()
    workspace.set({ startingRuns: 0 })
    workspace.update({ runner: { scripts: [], history: [{
      id: 'task', projectId: 'other', name: '构建', status: 'running', started: 1, ended: null, code: null,
      shell: 'cmd', command: 'echo ok', environment: 'Dev', cwd: '',
    }] } })
    await installUpdate()
    expect(invoke.mock.calls.map(([name]) => name)).toEqual(['updater_info', 'updater_check', 'updater_download'])
    expect(read().phase).toBe('downloaded')
  })

  it('现场记录或写盘失败时不安装，重试先保存现场，原生取消后保留安装入口', async () => {
    const project = newProject({ name: '示例', path: 'D:/demo', stack: [], scripts: [], git: null })
    workspace.update({ projects: [project], current: project.id })
    vi.spyOn(workspace, 'snapshot').mockImplementationOnce(() => { throw new Error('现场保存失败') })
    await installUpdate()
    expect(view()).toContain('现场保存失败')
    expect(commands.save_state).not.toHaveBeenCalled()
    commands.save_state.mockRejectedValueOnce('写入失败')
    await installUpdate()
    expect(view()).toContain('本地保存失败')
    expect(commands.updater_install).not.toHaveBeenCalled()
    await installUpdate()
    const saved = JSON.parse(commands.save_state.mock.lastCall![0].payload)
    expect(saved.projects[0].snapshots).toHaveLength(1)
    expect(commands.save_state.mock.invocationCallOrder.at(-1)).toBeLessThan(commands.updater_install.mock.invocationCallOrder[0])
    expect(commands.updater_install).toHaveBeenCalledWith({ version: release.version })
    expect(view()).toContain('已取消安装')
    expect(view()).toContain('临时草稿')
    expect(view()).toContain('update-install')
    await checkUpdates()
    expect(commands.updater_check).toHaveBeenCalledTimes(1)
    commands.updater_install.mockRejectedValueOnce('安装失败')
    await installUpdate()
    expect(view()).toContain('重试安装并重启')
    commands.updater_install.mockResolvedValueOnce(true)
    await Promise.all([installUpdate(), installUpdate()])
    expect(read().phase).toBe('restarting')
    expect(commands.updater_install).toHaveBeenCalledTimes(3)
    expect(commands.updater_download).toHaveBeenCalledOnce()
  })

  it.each(['新任务', '新改动'])('保存期间出现%s 会中止安装，无项目也可重试', async change => {
    const writing = pending()
    commands.save_state.mockReturnValueOnce(writing.promise)
    const installing = installUpdate()
    await tick()
    if (change === '新任务') workspace.set({ startingRuns: 1 })
    else workspace.update({ theme: 'light' })
    writing.resolve()
    await installing
    expect(commands.updater_install).not.toHaveBeenCalled()
    expect(read().phase).toBe('downloaded')
    workspace.set({ startingRuns: 0 })
    await installUpdate()
    expect(commands.updater_install).toHaveBeenCalledOnce()
  })
})
