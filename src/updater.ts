import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { create } from 'zustand'
import { desktop } from './bridge'
import type { Data } from './model'
import { flush, get, hasActiveTasks, snapshot, update } from './store'
import { documentVisible, onVisibilityChange } from './visibility'

type Info = { version: string; automatic: boolean; portable: boolean }
type Release = { version: string; notes: string; date: string | null }
type Progress = { version: string; received: number; total: number | null }
export type UpdatePhase = 'loading' | 'idle' | 'checking' | 'downloading' | 'cancelling' | 'downloaded' | 'installing' | 'restarting'
type Retry = 'check' | 'download' | 'cancel' | 'install'
type UpdateState = {
  phase: UpdatePhase; info?: Info; release?: Release | null; revealSkipped: boolean
  progress?: Progress; cancel?: () => void; notice?: string; error?: { retry: Retry; text: string }
}

export const useUpdater = create<UpdateState>(() => ({ phase: 'idle', revealSkipped: false }))
const read = useUpdater.getState
const patch = useUpdater.setState
const problem = (retry: Retry, error: unknown) => ({ retry, text: error instanceof Error ? error.message : String(error) })

export function saveUpdatePreferences(change: NonNullable<Data['updates']>) {
  update(({ updates }) => ({ updates: { ...updates, ...change } }))
}

export function toggleSkip() {
  const { phase, release, error } = read()
  if (phase !== 'idle') return
  const version = release?.version
  saveUpdatePreferences({ skippedVersion: get().data.updates?.skippedVersion === version ? undefined : version })
  patch({ revealSkipped: false, notice: undefined, error: error?.retry === 'download' ? undefined : error })
}

export function automaticBuild(info: Info) {
  return desktop && import.meta.env.PROD && info.automatic
}

function due() {
  const { autoCheck = true, lastCheckedAt } = get().data.updates ?? {}
  return autoCheck && (lastCheckedAt === undefined || Date.now() - lastCheckedAt >= 24 * 60 * 60 * 1000)
}

export function startUpdater() {
  if (!desktop) return
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  let unsubscribe: (() => void) | undefined
  function checkWhenVisible() {
    if (!documentVisible()) return
    unsubscribe?.()
    if (due()) void checkUpdates(false)
  }
  patch({ phase: 'loading' })
  void invoke<Info>('updater_info').then(info => {
    if (disposed) return
    patch({ info, phase: 'idle' })
    if (!automaticBuild(info) || !due()) return
    timer = setTimeout(() => {
      if (!documentVisible()) unsubscribe = onVisibilityChange(checkWhenVisible)
      else checkWhenVisible()
    }, 8000)
  }, error => {
    if (!disposed) patch({ phase: 'idle', error: problem('check', error) })
  })
  return () => {
    disposed = true
    clearTimeout(timer)
    unsubscribe?.()
  }
}

export async function checkUpdates(manual = true) {
  if (read().phase !== 'idle') return
  patch({ phase: 'checking', error: undefined, notice: undefined })
  try {
    if (!desktop) throw new Error('请在 Dockyard 桌面端检查更新')
    if (!read().info) patch({ info: await invoke<Info>('updater_info') })
    saveUpdatePreferences({ lastCheckedAt: Date.now() })
    const release = await invoke<Release | null>('updater_check', { direct: get().data.updates?.direct === true })
    patch({ release, phase: 'idle', revealSkipped: manual })
  } catch (error) {
    patch({ phase: 'idle', error: problem('check', error) })
  }
}

export async function downloadUpdate() {
  const { release, phase } = read()
  if (!release || phase !== 'idle') return
  const { version } = release
  const direct = get().data.updates?.direct === true
  let active = true
  let stop: (() => void) | undefined
  let cancellation: Promise<boolean> | undefined
  function cancel() {
    if (!active || read().phase !== 'downloading') return
    patch({ phase: 'cancelling', error: undefined })
    cancellation = invoke('updater_cancel').then(() => true, error => {
      if (active) patch({ phase: 'downloading', error: problem('cancel', error) })
      return false
    })
  }
  patch({ phase: 'downloading', notice: undefined, error: undefined })
  try {
    stop = await listen<Progress>('updater-progress', ({ payload }) => {
      if (active && payload.version === version) patch({ progress: payload })
    })
    patch({ cancel })
    await invoke('updater_download', { version, direct })
    patch({ phase: 'downloaded', error: undefined })
  } catch (error) {
    const cancelled = await cancellation
    patch({ phase: 'idle', notice: cancelled ? '已取消下载' : undefined, error: cancelled ? undefined : problem('download', error) })
  } finally {
    active = false
    patch({ progress: undefined, cancel: undefined })
    stop?.()
  }
}

function requireStoppedTasks() {
  if (hasActiveTasks()) throw new Error('请先在服务编排或运行中心手动停止正在启动或运行的任务')
}

export async function installUpdate() {
  const { release, phase } = read()
  if (!release || phase !== 'downloaded') return
  patch({ phase: 'installing', error: undefined, notice: undefined })
  try {
    requireStoppedTasks()
    snapshot()
    const saved = get().data
    if (!await flush()) throw new Error('本地保存失败，请保存成功后再安装')
    requireStoppedTasks()
    if (get().data !== saved) throw new Error('保存期间工作区有新改动，请重新尝试安装')
    const confirmed = await invoke<boolean>('updater_install', { version: release.version })
    if (confirmed) patch({ phase: 'restarting' })
    else patch({ phase: 'downloaded', notice: '已取消安装' })
  } catch (error) {
    patch({ phase: 'downloaded', error: problem('install', error) })
  }
}
