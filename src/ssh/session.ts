import { invoke } from '@tauri-apps/api/core'
import { createStore } from 'zustand'
import { errorMessage, type CredentialAccess, type Inventory, type InventorySnapshot, type Server, type SshStatus } from './model'
import { clearTarget, registerTarget, type SshTarget } from './target'

export type Phase = 'idle' | 'connecting' | 'checking' | 'connected' | 'closing'
type Session = {
  phase: Phase
  fingerprint: string
  inventory?: Inventory
  checkedAt?: number
  error: string
  statusError: string
}
const initial: Session = { phase: 'idle', fingerprint: '', error: '', statusError: '' }
const release = (id: string) => invoke<void>('ssh_disconnect', { id })

export function createSession() {
  const store = createStore<Session>(() => initial)
  const { getState: get, setState: set } = store
  let current: SshTarget | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let probe: symbol | undefined

  async function disconnect(error = '') {
    const id = current?.session
    if (!id) {
      set(initial, true)
      return
    }
    current = undefined
    probe = undefined
    clearInterval(timer)
    timer = undefined
    clearTarget(id)
    const closing: Session = { ...initial, phase: 'closing' }
    set(closing, true)
    try {
      await release(id)
    } catch (reason) {
      error = `${error} 断开失败：${errorMessage(reason)}`.trim()
    }
    if (get() === closing) set({ ...initial, error }, true)
  }

  function applySnapshot(target: SshTarget, { data, collectedAt }: InventorySnapshot) {
    if (current !== target) return
    const { checkedAt, inventory } = get()
    if (checkedAt !== undefined && collectedAt < checkedAt) {
      set({ phase: 'connected' })
      return
    }
    set({ phase: 'connected', inventory: data, checkedAt: collectedAt, error: '', statusError: '' })
    if (!inventory && current === target) registerTarget({ ...target })
  }

  async function status() {
    const target = current
    if (!target || probe || get().phase !== 'connected') return
    const checkedAt = get().checkedAt ?? 0
    const ticket = Symbol()
    probe = ticket
    try {
      const { live, snapshot } = await invoke<SshStatus>('ssh_status', { id: target.session, checkedAt })
      if (probe !== ticket) return
      if (!live) await disconnect('连接已断开或空闲超时，请重新连接。')
      else if (snapshot && snapshot.collectedAt > checkedAt) applySnapshot(target, snapshot)
      else if (get().statusError) set({ statusError: '' })
    } catch (reason) {
      if (probe === ticket) set({ statusError: `无法确认连接状态：${errorMessage(reason)}` })
    } finally {
      if (probe === ticket) probe = undefined
    }
  }

  async function refresh() {
    const target = current
    if (!target || get().phase !== 'connected') return
    probe = undefined
    set({ phase: 'checking', error: '', statusError: '' })
    try {
      const snapshot = await invoke<InventorySnapshot>('ssh_inventory', { id: target.session })
      applySnapshot(target, snapshot)
    } catch (reason) {
      if (current !== target) return
      const previous = get().inventory ? '，仍显示上次结果' : ''
      set({ phase: 'connected', error: `检查失败${previous}：${errorMessage(reason)}` })
      await status()
    }
  }

  async function connect(
    { host, port, user, auth, keyPath }: Server, secret: string, keyContent = '',
    credential?: CredentialAccess, saveCredential?: (id: string) => Promise<void>,
  ) {
    if (get().phase !== 'idle') return
    const id = crypto.randomUUID()
    current = { session: id, host, port, user }
    set({ ...initial, phase: 'connecting' }, true)
    try {
      const { fingerprint, credentialId } = await invoke<{ fingerprint: string; credentialId?: string }>('ssh_connect', {
        request: {
          id, host, port, user, auth, keyPath, secret: credential?.reuse ? '' : secret,
          ...(auth === 'inline' && !credential?.reuse ? { keyContent } : {}), ...(credential ? { credential } : {}),
        },
      })
      if (current?.session === id && credentialId && saveCredential) await saveCredential(credentialId)
      if (current?.session !== id) {
        await release(id).catch(() => {})
        return
      }
      timer = setInterval(() => void status(), 60_000)
      set({ phase: 'connected', fingerprint })
    } catch (reason) {
      if (current?.session !== id) return
      const message = errorMessage(reason)
      const containsKey = keyContent && (/PRIVATE KEY/.test(message)
        || message.match(/[A-Za-z0-9+/=]{8,}/g)?.some(part => keyContent.includes(part)))
      const safe = containsKey ? '请检查私钥格式和口令' : secret ? message.replaceAll(secret, '••••') : message
      await disconnect(`连接失败：${safe}`)
      return
    }
    return refresh()
  }

  return { store, connect, disconnect, refresh, status, target: () => current?.session }
}
