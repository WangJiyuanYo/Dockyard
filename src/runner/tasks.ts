import { invoke } from '@tauri-apps/api/core'
import { reconcile, type RunnerData, type Task } from './model'

export type TaskSource = {
  data: RunnerData
  update: (transform: (old: RunnerData) => RunnerData) => void
}

type Monitor = {
  mode: 'open' | 'collapsed' | 'hidden'
  current: () => TaskSource
  show: (tasks: Task[]) => void
  report: (fault: string) => void
}

const intervals = { open: 600, collapsed: 1500, hidden: 5000 }

export function watchTasks({ mode, current, show, report }: Monitor) {
  let live = current().data.history.some(run => run.status === 'running')
  if (mode !== 'open' && !live) return
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  async function refresh() {
    const observed = new Set(current().data.history.filter(run => run.status === 'running').map(run => run.id))
    try {
      const items = await invoke<Task[]>('runner_list')
      if (disposed) return
      live = items.some(item => item.status === 'running')
      report('')
      if (mode === 'open') show(items)
      const { data, update } = current()
      if (observed.size && reconcile(data, items, observed) !== data) {
        update(old => reconcile(old, items, observed))
      }
    } catch (error) {
      if (!disposed) report(`无法同步任务 · ${String(error)}`)
    }
    if (!disposed && live) timer = setTimeout(refresh, intervals[mode])
  }
  void refresh()
  return () => { disposed = true; clearTimeout(timer) }
}
