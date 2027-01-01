import { useState, type PointerEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ChevronDown, ChevronUp, Database, FileCode2, GitBranch, History, LayoutDashboard, Link2, Maximize2, Minus, Network, PanelLeft, PanelRight, PlugZap, Search, Send, Server, Settings, ShipWheel, SquareTerminal, Terminal, Vault, Workflow, Wrench, X } from 'lucide-react'
import { desktop } from './bridge'
import { useSshTarget } from './ssh/target'
import { environments, formatDate, pageKeys, supportsProjectSidebar, type Project } from './model'
import { current, editProject, flush, get, navigate, openMcp, palette, set, update, useStore } from './store'
import { UpdateAvailable } from './UpdatePanel'
import logo from '../mark.svg'

export function togglePanel(side: 'projects' | 'actions') {
  if (side === 'projects' && !supportsProjectSidebar(get().page)) return
  update(({ layout }) => ({ layout: { ...layout, [side]: !layout[side] } }))
}
export function toggleRuns() {
  if (get().data.current) set({ panel: get().panel === 'runs' ? null : 'runs' })
}
export function Titlebar({ project }: { project?: Project }) {
  const layout = useStore(state => state.data.layout)
  const page = useStore(state => state.page)
  const win = desktop ? getCurrentWindow() : null
  return <header className="dy-titlebar row" data-tauri-drag-region>
    <span className="dy-brand row" data-tauri-drag-region><img src={logo} alt="" draggable={false} />Dockyard</span>
    {supportsProjectSidebar(page) && <button className="icon" aria-pressed={layout.projects} title="项目栏 · Ctrl B"
      onClick={() => togglePanel('projects')}><PanelLeft /></button>}
    <button className="dy-switch" title="切换项目" onClick={() => palette('@')}><span className="truncate">{project?.name || '选择项目'}</span><ChevronDown size={13} /></button>
    <div className="grow h-full" data-tauri-drag-region />
    <button className="dy-search" onClick={() => palette()}><Search size={15} /><span className="grow">搜索或执行命令</span><kbd>Ctrl K</kbd></button>
    <div className="grow h-full" data-tauri-drag-region />
    {project && <label className={`dy-env row ${project.env === 'Production' ? 'production' : ''}`}>
      <i /><select aria-label="当前环境" value={project.env} onChange={event => editProject({ env: event.target.value as Project['env'] })}>{environments.map(env => <option key={env}>{env}</option>)}</select>
      <ChevronDown size={12} />
    </label>}
    {page === 'home' && project && <button className="icon dy-actions-toggle" aria-pressed={layout.actions} title="快捷栏 · Ctrl Shift B" onClick={() => togglePanel('actions')}><PanelRight /></button>}
    {win && <div className="dy-window">
      <button title="最小化" onClick={() => void win.minimize()}><Minus /></button>
      <button title="最大化 / 还原" onClick={() => void win.toggleMaximize()}><Maximize2 /></button>
      <button title="关闭" onClick={() => void win.close()}><X /></button>
    </div>}
  </header>
}
export function Navigation() {
  const { data, page, panel } = useStore()
  const connected = useSshTarget(state => state.targets.length > 0)
  return <nav className="dy-rail">
    {([[LayoutDashboard, '工作台'], [History, '工作现场'], [PlugZap, 'MCP 中心'], [Wrench, '开发工具'], [Link2, '项目资源'], [FileCode2, '项目片段'], [Network, '端口管理'], [Send, 'HTTP 调试'], [Workflow, '服务编排'], [ShipWheel, 'Kubernetes'], [Server, 'SSH 服务器'], [Vault, '私密空间']] as const)
      .map(([Icon, name], index) => {
        const key = pageKeys[index]
        const online = key === 'ssh' && connected
        const shortcut = key === 'ssh' ? 'Shift S' : key === 'privacy' ? 'Shift L' : (index + 1) % 10
        return <button key={name} className={page === key ? 'selected' : ''} aria-label={name} onClick={() => navigate(key)}
          title={`${name}${online ? ' · 已连接' : ''} · Ctrl ${shortcut}`}><Icon />{online && <i className="dy-connected" />}</button>
      })}
    {data.current && <button className={panel === 'runs' ? 'selected' : ''} title="运行中心 · Ctrl J" onClick={toggleRuns}><SquareTerminal /></button>}
    <div className="grow" />
    <button className={page === 'settings' ? 'selected' : ''} title="设置 · Ctrl ," onClick={() => navigate('settings')}><Settings /></button>
  </nav>
}
export function ResizeBar({ side }: { side: 'left' | 'right' | 'bottom' }) {
  const start = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const origin = get().data.layout[side]
    const { clientX, clientY } = event
    const move = (next: globalThis.PointerEvent) => {
      const delta = side === 'bottom' ? clientY - next.clientY : (next.clientX - clientX) * (side === 'left' ? 1 : -1)
      const size = side === 'bottom' ? Math.max(230, Math.min(window.innerHeight - 145, origin + delta)) : Math.max(170, Math.min(370, origin + delta))
      update(({ layout }) => ({ layout: { ...layout, [side]: size } }))
    }
    const finish = () => {
      document.body.style.cursor = ''
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
    document.body.style.cursor = side === 'bottom' ? 'row-resize' : 'col-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }
  return <div className={`dy-resize ${side}`} onPointerDown={start} />
}
export function Statusbar() {
  const { data, panel, saved, info, loading, sharing, agentCount, agentIssues } = useStore()
  const active = data.runner.history.filter(entry => entry.status === 'running')
  return <footer className="dy-status row">
    {data.current && <button className={panel === 'runs' ? 'accent' : ''} onClick={toggleRuns}><Terminal />运行中心{active.length > 0 && <strong className="accent">{active.length}</strong>}<kbd>Ctrl J</kbd></button>}
    <button className={panel === 'calls' ? 'accent' : ''} onClick={() => set({ panel: panel === 'calls' ? null : 'calls' })}><PlugZap />MCP 记录</button>
    {sharing && <button className="accent" onClick={() => openMcp('dockyard:share')}><PlugZap />MCP 共享中</button>}
    {(agentCount > 0 || agentIssues > 0) && <button className={agentIssues ? 'danger' : 'accent'} onClick={() => openMcp('dockyard:agents')} title="管理本机 MCP 常驻 Agent">
      <Server />常驻 Agent {agentCount}{agentIssues > 0 && ` · ${agentIssues} 异常`}
    </button>}
    {info?.git && <span className="row mono truncate"><GitBranch />{info.git.branch}</span>}
    <div className="grow" />
    {loading && <small>正在同步工作区…</small>}
    <UpdateAvailable />
    <button onClick={() => void flush()} title="立即保存到本机" className={saved.includes('失败') ? 'danger' : ''}><Database />{saved}</button>
  </footer>
}
export function PanelHeader() {
  const panel = useStore(state => state.panel)
  const [oldSize, remember] = useState(340)
  const high = useStore(state => state.data.layout.bottom >= window.innerHeight - 160)
  return <div className="dy-panel-head row">
    {get().data.current && <button className={panel === 'runs' ? 'active' : ''} onClick={() => set({ panel: 'runs' })}><Terminal />命令与运行</button>}
    <button className={panel === 'calls' ? 'active' : ''} onClick={() => set({ panel: 'calls' })}><PlugZap />MCP 调用记录</button>
    <div className="grow" />
    <button className="icon" title="展开 / 还原面板" onClick={() => {
      if (!high) remember(get().data.layout.bottom)
      update(({ layout }) => ({ layout: { ...layout, bottom: high ? oldSize : window.innerHeight - 145 } }))
    }}>{high ? <ChevronDown /> : <ChevronUp />}</button>
    <button className="icon" title="收起" onClick={() => set({ panel: null })}><X /></button>
  </div>
}
export function Calls() {
  const data = useStore(state => state.data)
  const history = data.mcp.history.filter(item => item.projectId === (current(data)?.id ?? ''))
  return <div className="dy-scroll p-3">
    {history.length === 0 && <div className="dy-hint">当前工作区暂无调用记录</div>}
    {history.map(item => <button className="dy-run" key={item.id} onClick={() => { set({ panel: null }); openMcp(item.id) }}>
      <small className="mono">{formatDate(item.time)}</small><span className={item.ok ? 'accent' : 'danger'}>{item.ok ? '成功' : '失败'}</span>
      <span>{data.mcp.servers.find(server => server.id === item.serverId)?.name}</span><span className="truncate grow">{item.summary}</span><small>{item.duration} ms</small>
    </button>)}
  </div>
}
