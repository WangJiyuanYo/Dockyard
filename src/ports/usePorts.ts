import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { confirmAction, desktop, failure, notify } from '../bridge'
import { useDocumentVisible } from '../visibility'
import { externalTarget, managed, processLabel, sameOwner, stopPrompt, type Port } from './model'

export function usePorts(automatic: boolean) {
  const [rows, setRows] = useState<Port[]>([])
  const [updated, setUpdated] = useState<Date>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'read' | 'stop' | ''>('')
  const active = useRef(false)
  const pending = useRef(false)
  const initialized = useRef(false)
  const visible = useDocumentVisible()

  const read = useCallback(async () => {
    try {
      const result = await invoke<Port[]>('list_ports')
      if (!active.current) return
      setRows(result)
      setUpdated(new Date())
      setError('')
      return result
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [])

  const refresh = useCallback(async (target?: Port) => {
    if (!desktop || !active.current || pending.current) return
    pending.current = true
    setBusy(target ? 'stop' : 'read')
    try {
      if (!target) {
        await read()
        return
      }
      const external = externalTarget(target)
      if (external) {
        let stopped = false
        try {
          stopped = await invoke<boolean>('terminate_port_process', { target: external })
        } finally {
          const current = active.current ? await read() : undefined
          if (stopped && active.current) {
            const occupied = current?.some(row => row.port === target.port && row.protocol === target.protocol)
            const remaining = occupied ? `，${target.protocol} ${target.port} 仍有占用` : ''
            notify(`已结束 ${processLabel(target)} · PID ${target.pid}${remaining}`)
          }
        }
        return
      }
      if (!managed(target) || !await confirmAction(stopPrompt(target)) || !active.current) return
      const current = await read()
      if (!current || !active.current) return
      if (!current.some(row => sameOwner(target, row))) {
        notify('端口或所属任务已变化，未执行停止')
        return
      }
      try {
        await invoke('runner_stop', { id: target.identity.taskId })
        notify('已请求停止受管任务及其子进程')
      } finally {
        if (active.current) await read()
      }
    } catch (reason) {
      failure(reason)
    } finally {
      pending.current = false
      if (active.current) setBusy('')
    }
  }, [read])

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  useEffect(() => {
    if (!desktop || !visible) return
    if (!initialized.current || automatic) void refresh()
    initialized.current = true
    if (!automatic) return
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [automatic, visible, refresh])

  return { rows, updated, busy, error, refresh }
}
