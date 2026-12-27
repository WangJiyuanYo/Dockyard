import { create } from 'zustand'
import { invoke } from '@tauri-apps/api/core'
import { desktop, failure, notify, pickPath } from './bridge'
import { capture, initial, newProject, pathKey, requiresProject, uid, type Data, type Inspection, type Page, type Project } from './model'
import { clearDrafts, newRequest, rememberDraft } from './http/drafts'

type Request = { id: string; seq: number }
type State = {
  data: Data; page: Page; info?: Inspection; error: string; loading: boolean
  ready: boolean; saved: string; fatal: string; sharing: boolean; modal: 'add' | 'palette' | 'save' | null
  agentCount: number; agentIssues: number
  tool: string; panel: 'runs' | 'calls' | null; mcpRequest: Request | null; runRequest: Request | null
  prefix: string; highlight: string; focusSequence: number; candidates: string[]; busy: string
  startingRuns: number
  starting: Record<string, { projectId: string; environment: string; step: number; batchId: string }>
  planMessages: Record<string, { text: string; failed: boolean }>
}
export const useStore = create<State>(() => ({
  data: initial, page: 'home', error: '', loading: false, ready: false, saved: '', fatal: '', modal: null, sharing: false,
  agentCount: 0, agentIssues: 0,
  tool: 'json', panel: null, mcpRequest: null, runRequest: null, prefix: '', highlight: '', focusSequence: 0, candidates: [], busy: '', startingRuns: 0, starting: {}, planMessages: {},
}))
export const get = useStore.getState
export const set = useStore.setState
export const current = (data: Data) => data.projects.find(project => project.id === data.current)
export function hasActiveTasks() {
  const { startingRuns, starting, data } = get()
  return startingRuns > 0 || Object.keys(starting).length > 0 || data.runner.history.some(run => run.status === 'running')
}
export function update(change: Partial<Data> | ((data: Data) => Partial<Data>)) {
  set(({ data }) => ({ data: { ...data, ...(typeof change === 'function' ? change(data) : change) } }))
}
export function editProject(change: Partial<Project>, id = get().data.current) {
  update(data => ({ projects: data.projects.map(project => project.id === id ? { ...project, ...change } : project) }))
}
export function navigate(page: Page) {
  set({ page, modal: null, highlight: '' })
}
export function palette(prefix = '') { set({ prefix, modal: 'palette' }) }
export function openTool(tool: string) { set({ page: 'tools', tool, modal: null }) }
export function openMcp(id: string) { set({ page: 'mcp', mcpRequest: { id, seq: Date.now() }, modal: null }) }
export function openRun(id = '') { set({ panel: 'runs', runRequest: { id, seq: Date.now() }, modal: null }) }
export function focusItem(page: 'http' | 'services' | 'ports' | 'privacy', highlight: string) {
  set(state => ({ page, highlight, modal: null, focusSequence: state.focusSequence + 1 }))
}
export function openPortRequest(url: string) {
  if (current(get().data)) return focusItem('http', url)
  rememberDraft('', newRequest(uid(), url))
  navigate('http')
}
export function favoriteTool(id: string) {
  update(({ favorites }) => ({ favorites: favorites.includes(id) ? favorites.filter(key => key !== id) : [...favorites, id] }))
}
export const inspect = (path: string) => invoke<Inspection>('inspect', { path })
let generation = 0
export async function refresh(watch = false) {
  const project = current(get().data)
  const token = ++generation
  if (!project) {
    if (watch && desktop) invoke('watch', { path: '' }).catch(failure)
    set({ loading: false })
    return
  }
  if (watch) invoke('watch', { path: project.path }).catch(failure)
  set({ loading: true })
  try {
    const info = await inspect(project.path)
    if (token !== generation) return
    set({ info, error: '' })
    if (project.stack.join() !== info.stack.join()) editProject({ stack: info.stack })
  } catch (error) {
    if (token === generation) set({ error: String(error), info: undefined })
  } finally { if (token === generation) set({ loading: false }) }
}
export function snapshot(name?: string) {
  const { data, info } = get()
  const project = current(data)
  if (!project) return
  editProject({ snapshots: capture(data, project, info?.git ?? null, name) })
  if (name) notify('已保存工作现场')
}
export function switchProject(id: string) {
  const { page, data } = get()
  if (data.current === id) return navigate('home')
  const first = !!id && !current(data)
  if (first) clearDrafts('')
  const destination = first && (requiresProject(page) || page === 'http') ? page : 'home'
  snapshot()
  update(data => ({ current: id, projects: data.projects.map(project => project.id === id ? { ...project, visited: Date.now() } : project) }))
  set({ info: undefined, error: '', page: destination, modal: null, mcpRequest: null, runRequest: null, highlight: '', panel: id ? get().panel : null })
  void refresh(true)
}
export async function discover(scan: boolean) {
  try {
    const path = await pickPath()
    if (!path) return
    if (!scan) return await addPaths([path])
    set({ busy: '正在扫描目录…', candidates: [] })
    const candidates = await invoke<string[]>('scan', { path })
    set({ candidates })
    if (!candidates.length) notify('未发现项目，可直接添加文件夹')
  } catch (error) { failure(error) } finally { set({ busy: '' }) }
}
export async function addPaths(paths: string[]) {
  if (!paths.length) return
  const known = new Map(get().data.projects.map(item => [pathKey(item.path), item]))
  const added: Project[] = []
  let selected = ''
  const errors: string[] = []
  try {
    for (const [index, path] of paths.entries()) {
      set({ busy: `正在读取项目 ${index + 1} / ${paths.length}` })
      try {
        const info = await inspect(path)
        const key = pathKey(info.path)
        const existing = known.get(key)
        const project = existing ?? newProject(info)
        if (!existing) { added.push(project); known.set(key, project) }
        selected ||= project.id
      } catch (error) { errors.push(String(error)) }
    }
    update(data => ({ projects: [...added, ...data.projects] }))
    set({ candidates: [] })
    if (selected) switchProject(selected)
    if (errors.length) notify(`${errors.length} 个目录导入失败 · ${errors[0]}`)
    else if (added.length) notify(`已添加 ${added.length} 个项目`)
  } finally { set({ busy: '' }) }
}
export async function launch(kind: 'idea' | 'code' | 'folder' | 'terminal' | 'resource', target?: string, line?: number, project = current(get().data)) {
  if (!project) return
  try {
    await invoke('launch', { path: project.path, kind, target, line, idea: project.idea || get().data.idea })
  } catch (error) { failure(error) }
}

let timer: ReturnType<typeof setTimeout>
let queue = Promise.resolve(true)
let persisted: Data | undefined
export function flush() {
  clearTimeout(timer)
  const { data, ready } = get()
  if (!desktop || !ready) return Promise.resolve(true)
  queue = queue.then(async () => {
    if (persisted === data) return true
    try {
      await invoke('save_state', { payload: JSON.stringify(data) })
      persisted = data
      if (get().data === data) set({ saved: '本地已保存' })
      return true
    } catch (error) { set({ saved: '保存失败，点击重试' }); failure(error); return false }
  })
  return queue
}
useStore.subscribe((state, previous) => {
  if (!desktop || !state.ready || state.data === previous.data || state.data === persisted) return
  clearTimeout(timer)
  timer = setTimeout(flush, 380)
  if (state.saved !== '保存中…') set({ saved: '保存中…' })
})
export async function hydrate() {
  try {
    const raw = desktop ? await invoke<string | null>('load_state') : null
    const data: Data = raw ? JSON.parse(raw) : initial
    if (data.version !== 1 || !Array.isArray(data.projects)) throw new Error('工作区版本不兼容，已停止写入')
    persisted = data
    set({ data, ready: true, saved: desktop ? '本地已保存' : '浏览器预览' })
    await refresh(true)
  } catch (error) { set({ fatal: String(error) }) }
}
