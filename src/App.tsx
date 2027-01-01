import { Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { confirmAction, desktop, failure } from './bridge'
import { addPaths, current, favoriteTool, flush, focusItem, get, hasActiveTasks, hydrate, navigate, openPortRequest, openTool, palette, refresh, set, snapshot, update, useStore } from './store'
import { startUpdater } from './updater'
import { pageKeys, requiresProject, supportsProjectSidebar } from './model'
import { addProject, AddDialog, ProjectRequired, Projects } from './Projects'
import { Actions, Dashboard, Welcome } from './Dashboard'
import { SaveDialog, Snapshots } from './Snapshots'
import { Resources, Settings } from './Preferences'
import { Calls, Navigation, PanelHeader, ResizeBar, Statusbar, Titlebar, togglePanel, toggleRuns } from './Shell'
import type { Discovered } from './Palette'
import type { McpData } from './mcp/model'
import { agentCounts, type Agent } from './mcp/agents/model'
import type { RunnerData } from './runner/model'
import { suggestions } from './suggestions'
import { documentVisible, onVisibilityChange, setTrayHidden } from './visibility'

const Palette = lazy(() => import('./Palette'))
const Toolbox = lazy(() => import('./toolbox'))
const McpHub = lazy(() => import('./mcp'))
const Runner = lazy(() => import('./runner'))
const Snippets = lazy(() => import('./Snippets'))
const Ports = lazy(() => import('./ports'))
const HttpClient = lazy(() => import('./http'))
const Services = lazy(() => import('./services'))
const Kubernetes = lazy(() => import('./kube'))
const Ssh = lazy(() => import('./ssh'))
const Privacy = lazy(() => import('./privacy'))
const updateMcp = (transform: (old: McpData) => McpData) => update(data => ({ mcp: transform(data.mcp) }))
const updateRunner = (transform: (old: RunnerData) => RunnerData) => update(data => ({ runner: transform(data.runner) }))

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? <div className="dy-empty stack">页面加载失败。已保存的数据仍在本机。<button className="outline" onClick={() => this.setState({ failed: false })}>重试</button></div> : this.props.children
  }
}
function shortcuts(event: KeyboardEvent) {
  if (!event.ctrlKey || event.altKey || event.isComposing) return
  const key = event.key.toLowerCase()
  if (document.querySelector('[role=dialog]') && !(key === 'k' && get().modal === 'palette')) return
  if (key === 'k') get().modal === 'palette' ? set({ modal: null }) : palette()
  else if (key === 'o') addProject()
  else if (key === 's' && event.shiftKey) navigate('ssh')
  else if (key === 'l' && event.shiftKey) focusItem('privacy', '')
  else if (key === 's' && get().data.current && get().page !== 'http') set({ modal: 'save' })
  else if (key === 'b') togglePanel(event.shiftKey ? 'actions' : 'projects')
  else if (key === 'j') toggleRuns()
  else if (key === ',') navigate('settings')
  else if (/^\d$/.test(key)) navigate(pageKeys[(Number(key) + 9) % 10])
  else return
  event.preventDefault()
}
function useAgentProjects() {
  const ready = useStore(state => state.ready)
  const current = useStore(state => state.data.current)
  const projects = useStore(state => state.data.projects)
  const selected = useMemo(() => JSON.stringify(
    projects.map(({ id, name, path, env, stack }) => ({ id, name, path, env, stack })),
  ), [projects])
  useLayoutEffect(() => {
    if (!desktop || !ready) return
    let disposed = false
    void invoke('agent_sync', { current: current || null, projects: JSON.parse(selected) })
      .then(() => invoke<Agent[]>('agent_list'))
      .then(agents => { if (!disposed) set(agentCounts(agents)) })
      .catch(error => {
        if (disposed) return
        set({ agentIssues: 1 })
        failure(error)
      })
    return () => { disposed = true }
  }, [ready, current, selected])
}
function useDesktop() {
  useAgentProjects()
  const [message, show] = useState('')
  const [drag, dragging] = useState(false)
  const [discovered, record] = useState<Discovered[]>([])
  const [online, connected] = useState<string[]>([])
  const [width, resize] = useState(window.innerWidth)
  const theme = useStore(state => state.data.theme)
  const id = useStore(state => state.data.current)
  const page = useStore(state => state.page)
  useEffect(() => { show('') }, [id, page])
  useEffect(() => { record([]) }, [id])
  useEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: light)')
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? system.matches ? 'light' : 'dark' : theme }
    apply()
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  }, [theme])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const notice = (event: Event) => {
      show((event as CustomEvent<string>).detail)
      clearTimeout(timer)
      timer = setTimeout(() => show(''), 4600)
    }
    const tools = (event: Event) => record((event as CustomEvent<Discovered[]>).detail)
    const services = (event: Event) => connected((event as CustomEvent<string[]>).detail)
    const onResize = () => resize(window.innerWidth)
    let changedPath = ''
    const inspectChanges = () => {
      if (!changedPath) return
      const { data, sharing } = get()
      if (!documentVisible() && !sharing && !data.mcp.servers.some(server => server.enabled)) return
      const relevant = changedPath === current(data)?.path
      changedPath = ''
      if (relevant) void refresh()
    }
    const unsubscribe = useStore.subscribe((state, previous) => {
      if (state.sharing && !previous.sharing) inspectChanges()
    })
    const stopWatchingVisibility = onVisibilityChange(inspectChanges)
    window.addEventListener('resize', onResize)
    window.addEventListener('dockyard-notice', notice)
    window.addEventListener('dockyard-mcp-tools', tools)
    window.addEventListener('dockyard-mcp-online', services)
    window.addEventListener('keydown', shortcuts)
    const subscriptions: Promise<() => void>[] = []
    if (desktop) {
      const win = getCurrentWindow()
      subscriptions.push(listen<boolean>('dockyard-tray', event => setTrayHidden(event.payload)))
      let closing = false
      subscriptions.push(win.onCloseRequested(async event => {
        event.preventDefault()
        if (closing) return
        closing = true
        try {
          if (hasActiveTasks() && !await confirmAction('退出将停止正在启动的编排及运行中的任务。确认退出？')) return
          snapshot()
          if (await flush() || await confirmAction('本地保存失败。仍要退出并放弃未保存的更改？')) await win.destroy()
        } catch (error) { failure(error) } finally { closing = false }
      }))
      subscriptions.push(win.onDragDropEvent(({ payload }) => {
        dragging(payload.type === 'enter' || payload.type === 'over')
        if (payload.type === 'drop' && get().ready && !get().busy) void addPaths(payload.paths)
      }))
      subscriptions.push(listen<string>('workspace-changed', event => {
        if (event.payload !== current(get().data)?.path) return
        changedPath = event.payload
        inspectChanges()
      }))
    }
    void hydrate()
    return () => {
      clearTimeout(timer)
      unsubscribe()
      stopWatchingVisibility()
      window.removeEventListener('resize', onResize)
      window.removeEventListener('dockyard-notice', notice)
      window.removeEventListener('dockyard-mcp-tools', tools)
      window.removeEventListener('dockyard-mcp-online', services)
      window.removeEventListener('keydown', shortcuts)
      subscriptions.forEach(subscription => void subscription.then(stop => stop()))
    }
  }, [])
  return { message, drag, discovered, width, online }
}
export default function App() {
  const { message, drag, discovered, width, online } = useDesktop()
  const { data, page, panel, modal, tool, ready, fatal, info, mcpRequest, runRequest, highlight, focusSequence } = useStore()
  useEffect(() => { if (ready) return startUpdater() }, [ready])
  const { layout } = data
  const project = current(data)
  const context = useMemo(() => ({
    projectId: data.current, name: project?.name ?? '', path: project?.path ?? '', env: project?.env ?? 'Local',
    vars: project?.variables[project.env] ?? {}, scripts: info?.scripts ?? [], suggestions: suggestions(data.current, info), branch: info?.git?.branch ?? '', commit: info?.git?.commit ?? '',
    stack: project?.stack ?? [], changes: info?.git?.changes.length ?? 0,
  }), [data.current, project?.name, project?.path, project?.env, project?.variables, project?.stack, info])
  const visited = useRef(new Set<string>())
  const scope = useRef({ id: data.current, env: context.env })
  if (scope.current.id !== data.current || scope.current.env !== context.env) {
    for (const module of ['kube', 'ssh', 'mcp']) visited.current.delete(module)
    scope.current = { id: data.current, env: context.env }
  }
  visited.current.add(page)
  if (panel === 'runs' || data.runner.history.some(item => item.status === 'running')) visited.current.add('runs')
  const toolsOpen = page === 'tools'
  const [toolsVisible, setToolsVisible] = useState(documentVisible)
  useEffect(() => {
    if (!toolsOpen) return
    const sync = () => setToolsVisible(documentVisible() || !!document.querySelector('[role=dialog]'))
    sync()
    return onVisibilityChange(sync)
  }, [toolsOpen])
  const toolbox = useMemo(() => <Toolbox active={toolsOpen && toolsVisible} openId={tool} onSelect={openTool}
    favorites={data.favorites} onFavorite={favoriteTool} />, [toolsOpen, toolsVisible, tool, data.favorites])
  const left = layout.projects && supportsProjectSidebar(page) ? Math.min(layout.left, width * .25) : 0
  const right = layout.actions && page === 'home' && project && width > 1010 ? Math.min(layout.right, width - left - 550) : 0
  const fallback = <div className="dy-hint">正在打开…</div>
  return <div className="dy-shell">
    <Titlebar project={project} />
    {ready ? <div className="dy-body" style={{ gridTemplateColumns: `50px ${left}px minmax(0,1fr)` }}>
      <Navigation />
      <div className="relative min-h-0">{left > 0 && <><Projects /><ResizeBar side="left" /></>}</div>
      <div className="dy-center" style={{ gridTemplateRows: `minmax(0,1fr) ${panel ? `min(${layout.bottom}px, 100vh - 145px)` : '0px'}` }}>
        <div className="dy-content" style={{ gridTemplateColumns: `minmax(0,1fr) ${right}px` }}>
          <main>
            <Boundary key={`${page}-${data.current}`}>
              {page === 'home' && project && <Dashboard key={project.id} project={project} />}
              {!project && page === 'home' && <Welcome />}
              {!project && requiresProject(page) && <ProjectRequired page={page} />}
              {page === 'history' && project && <Snapshots key={highlight} project={project} />}
              {page === 'resources' && project && <Resources project={project} />}
              {page === 'snippets' && project && <Suspense fallback={fallback}><Snippets key={highlight} project={project} focus={highlight} /></Suspense>}
              <Suspense fallback={fallback}>
                {page === 'ports' && <Ports key={highlight} initialQuery={highlight} onHttp={openPortRequest} />}
                {page === 'http' && <HttpClient key={focusSequence} project={project}
                  initialUrl={/^https?:\/\//i.test(highlight) ? highlight : undefined}
                  requestId={highlight && !/^https?:\/\//i.test(highlight) ? highlight : undefined} />}
                {page === 'services' && project && <Services key={focusSequence} project={project} context={context} focus={highlight} />}
                {page === 'privacy' && <Privacy key={`${data.current}-${context.env}-${focusSequence}`} project={project} masking={highlight === 'mask'} />}
              </Suspense>
              {page === 'settings' && <Settings />}
            </Boundary>
            {visited.current.has('tools') && <div className="dy-module" hidden={page !== 'tools'}><Boundary><Suspense fallback={fallback}>
              {toolbox}
            </Suspense></Boundary></div>}
            {visited.current.has('kube') && <div className="dy-module" hidden={page !== 'kube'}><Boundary key={`${data.current}-${context.env}`}><Suspense fallback={fallback}>
              <Kubernetes active={page === 'kube'} project={project} />
            </Suspense></Boundary></div>}
            {visited.current.has('ssh') && <div className="dy-module" hidden={page !== 'ssh'}><Boundary key={`${data.current}-${context.env}`}><Suspense fallback={fallback}>
              <Ssh active={page === 'ssh'} project={project} />
            </Suspense></Boundary></div>}
            {visited.current.has('mcp') && <div className="dy-module" hidden={page !== 'mcp'}><Boundary><Suspense fallback={fallback}>
              <McpHub active={page === 'mcp'} data={data.mcp} update={updateMcp} context={context} openRequest={mcpRequest} />
            </Suspense></Boundary></div>}
          </main>
          <div className="relative min-h-0">{right > 0 && <><Actions project={project} online={online} /><ResizeBar side="right" /></>}</div>
        </div>
        <div className="dy-panel" hidden={!panel}>
          {panel && <><ResizeBar side="bottom" /><PanelHeader /></>}
          {visited.current.has('runs') && <div className="dy-module" hidden={panel !== 'runs'}><Boundary><Suspense fallback={fallback}>
            <Runner active={panel === 'runs'} context={context} data={data.runner} update={updateRunner} openRequest={runRequest} />
          </Suspense></Boundary></div>}
          {panel === 'calls' && <Calls />}
        </div>
      </div>
    </div> : <div className="dy-empty">{fatal || '正在读取本机工作区…'}</div>}
    <Statusbar />
    {modal === 'add' && <AddDialog />}
    {modal === 'save' && project && <SaveDialog />}
    {modal === 'palette' && <Suspense fallback={null}><Palette discovered={discovered} /></Suspense>}
    {drag && <div className="dy-drag">松开以添加项目</div>}
    {message && <div className="dy-toast" role="status">{message}</div>}
  </div>
}
