import { useState } from 'react'
import { ArrowUpRight, BookmarkPlus, Box, ChevronRight, CircleCheck, CircleDot, CircleX, Clock3, CodeXml, Copy, FileCode2, FolderOpen, FolderPlus, GitBranch, GitCommitHorizontal, GitFork, History, Link2, Network, NotebookPen, PanelBottom, Play, PlugZap, Plus, RefreshCw, ScanSearch, Send, Server, Settings2, ShipWheel, SquareTerminal, Star, Terminal, Workflow, Wrench } from 'lucide-react'
import { copy, pickPath, failure } from './bridge'
import { formatDate, lines, type Project, type Work } from './model'
import { GitDiff } from './GitDiff'
import { mcpEntries } from './mcp/model'
import { runEntries, runHistory } from './runner/model'
import { discover, editProject, launch, navigate, openMcp, openRun, openTool, refresh, set, useStore } from './store'
import { tools } from './toolbox/registry'
import { Difference, Resume } from './Snapshots'
import { Heading } from './ui'
import { suggestions } from './suggestions'

export function Welcome() {
  const busy = useStore(state => state.busy)
  return <div className="dy-welcome">
    <div className="dy-start">
      <div className="dy-blueprint"><FolderOpen size={52} strokeWidth={1.3} /><Plus size={17} /></div>
      <h1>从一个本地项目开始</h1>
      <p>把任务、Git 改动和常用工具放在一起。切换项目时，自动保存工作现场。</p>
      <div className="row flex-wrap">
        <button className="primary" disabled={!!busy} onClick={() => void discover(false)}><FolderPlus size={16} />添加项目</button>
        <button className="outline" disabled={!!busy} onClick={() => { set({ modal: 'add' }); void discover(true) }}><ScanSearch size={16} />批量扫描</button>
      </div>
      <div className="muted mt-4">{busy || '也可以将项目文件夹拖到这里'}</div>
      <div className="dy-start-tools">
        <Heading title="直接使用" icon={Wrench} />
        {tools.filter(tool => ['json', 'timestamp', 'diff'].includes(tool.id)).map(tool => <button key={tool.id} onClick={() => openTool(tool.id)}><tool.icon size={16} />{tool.name}<ChevronRight size={13} /></button>)}
      </div>
    </div>
  </div>
}

function WorkEditor({ project }: { project: Project }) {
  const { work } = project
  const edit = (key: keyof Work, value: string) => editProject({ work: { ...work, [key]: value } })
  const addFile = async () => {
    try {
      const path = await pickPath(false)
      if (path) edit('files', [work.files, path].filter(Boolean).join('\n'))
    } catch (error) { failure(error) }
  }
  return <section className="dy-work">
    <Heading title="当前工作" icon={NotebookPen}>
      <button className="muted" onClick={() => set({ modal: 'save' })}><BookmarkPlus size={15} />保存现场<kbd>Ctrl S</kbd></button>
    </Heading>
    <div className="dy-notes">
      <label><CircleDot />任务<input placeholder="正在处理什么？" value={work.task} onChange={event => edit('task', event.target.value)} /></label>
      <label><NotebookPen />备注<textarea rows={2} placeholder="记录思路、排查进度或阻塞点…" value={work.notes} onChange={event => edit('notes', event.target.value)} /></label>
      <label><ChevronRight />下一步<input placeholder="下次从这里继续" value={work.next} onChange={event => edit('next', event.target.value)} /></label>
      <details>
        <summary>关联文件与文档 <small>{lines(work.files).length + lines(work.links).length || ''}</small></summary>
        <div className="stack p-3">
          <div className="row"><FileCode2 size={14} />文件与行号<button className="ml-auto" onClick={() => void addFile()}><Plus size={13} />添加文件</button></div>
          <textarea className="mono" placeholder="每行一个路径，如 src/main.ts:42" value={work.files} onChange={event => edit('files', event.target.value)} />
          <span className="row"><Link2 size={14} />网页与文档</span>
          <textarea className="mono" placeholder="每行一个网址或文档路径" value={work.links} onChange={event => edit('links', event.target.value)} />
        </div>
      </details>
    </div>
  </section>
}
function Repository({ project }: { project: Project }) {
  const { info, error, loading } = useStore()
  const git = info?.git
  const [recent, toggle] = useState(false)
  return <section>
    <Heading title="Git 工作区" icon={GitBranch}>
      {git && <span className="dy-branch mono truncate">{git.branch}</span>}
      {git?.remote && <button className="icon" title="打开远程仓库" onClick={() => void launch('resource', git.remote)}><ArrowUpRight /></button>}
      <button className="icon" title="刷新状态" disabled={loading} onClick={() => void refresh()}><RefreshCw /></button>
    </Heading>
    {git ? <>
      <div className="dy-tabs row"><button className={!recent ? 'active' : ''} onClick={() => toggle(false)}>未提交 <small>{git.changes.length}</small></button>
        <button className={recent ? 'active' : ''} onClick={() => toggle(true)}>最近提交</button>
        <button className="mono ml-auto" title="复制提交 ID" onClick={() => void copy(git.commit)}>{git.commit.slice(0, 8)}</button></div>
      <div className="dy-changes">
        {recent ? git.recent.length ? git.recent.map(item => <button key={item.hash} title="复制提交 ID" onClick={() => void copy(item.hash)}>
          <GitCommitHorizontal size={16} /><span className="truncate grow">{item.message}</span><small className="mono">{item.hash.slice(0, 8)}</small>
        </button>) : <div className="dy-hint">暂无提交</div> :
          git.changes.length ? <GitDiff key={project.id} project={project} changes={git.changes} />
            : <div className="dy-hint row"><CircleCheck size={15} />工作区干净</div>}
      </div>
    </> : <div className="dy-hint">{error || (loading ? '正在读取仓库…' : '未检测到可用的 Git 仓库')}</div>}
  </section>
}
export function Dashboard({ project }: { project: Project }) {
  const { data, info } = useStore()
  const [restore, choose] = useState<'last' | 'current'>()
  const last = project.snapshots[0]
  const runs = runHistory(data.runner, project.id)
  const failure = runs.find(item => item.status === 'failed')
  const shown = [...new Set([...runs.filter(item => item.status === 'running'), ...runs.slice(0, 4), ...(failure ? [failure] : [])])]
  const resume = (mode: 'last' | 'current') => { void refresh(); choose(mode) }
  return <div className="dy-page dy-dashboard">
    <div className="dy-title row">
      <div className="grow">
        <div className="row"><h1 className="truncate">{project.name}</h1>
          <button className="icon" title="收藏项目" onClick={() => editProject({ favorite: !project.favorite })}><Star className={project.favorite ? 'star' : ''} fill={project.favorite ? 'currentColor' : 'none'} /></button>
          <button className="icon" title="项目设置" onClick={() => navigate('settings')}><Settings2 /></button></div>
        <button title="复制工作目录" className="dy-path mono" onClick={() => void copy(project.path)}><span className="truncate">{project.path}</span><Copy size={13} /></button>
      </div>
      <button className="primary" onClick={() => resume('current')}><Play size={14} fill="currentColor" />继续工作</button>
    </div>
    {(project.stack.length > 0 || project.tags.length > 0 || info?.git) && <div className="row dy-meta flex-wrap">
      {info?.git && <span className="dy-branch row mono"><GitBranch size={13} />{info.git.branch}</span>}
      {[...new Set([...project.stack, ...project.tags])].map(tag => <span key={tag}>{tag}</span>)}
    </div>}
    {project.description && <p className="muted mt-3 whitespace-pre-wrap">{project.description}</p>}
    {last && <div className="dy-last">
      <button className="grow" onClick={() => resume('last')}><History size={15} /><span>上次现场</span><strong className="truncate grow">{last.name}</strong><small>{formatDate(last.time)}</small><ChevronRight size={14} /></button>
      <Difference entry={last} />
    </div>}
    <WorkEditor project={project} />
    <Repository project={project} />
    <section><Heading icon={SquareTerminal} title="最近运行"><button className="muted" onClick={() => openRun()}>运行中心<ChevronRight size={14} /></button></Heading>
      {!shown.length && <button className="dy-hint" onClick={() => openRun()}><Plus size={14} />添加命令或运行项目脚本</button>}
      {shown.map(item => <button className="dy-run" key={item.id} onClick={() => openRun(item.id)}>
        {item.status === 'failed' ? <CircleX className="danger" size={15} /> : item.status === 'ok' ? <CircleCheck className="accent" size={15} /> : <Clock3 size={15} />}
        <span className="grow truncate">{item.name}</span><small>{item.summary}</small>
      </button>)}
    </section>
    {restore && <Resume project={project} entry={restore === 'last' ? last : undefined} close={() => choose(undefined)} />}
  </div>
}

export function Actions({ project, online }: { project?: Project; online: string[] }) {
  const { data, info } = useStore()
  const actions = [...runEntries(data.runner, data.current), ...suggestions(data.current, info).filter(item =>
    item.group !== 'package.json' || / · (build|dev|start|test|lint|serve)$/.test(item.name))]
  const mcp = mcpEntries(data.mcp, data.current).sort((left, right) => Number(right.favorite) - Number(left.favorite))
  const favorites = tools.filter(tool => data.favorites.includes(tool.id))
  const resources = [...project?.resources ?? []].sort((left, right) => Number(right.favorite) - Number(left.favorite))
  return <aside className="dy-actions dy-scroll">
    {project && <section><Heading title="快捷操作" icon={PanelBottom} />
      {([['idea', 'IntelliJ IDEA', Box], ['code', 'VS Code', CodeXml], ['terminal', 'Windows Terminal', Terminal], ['folder', '文件资源管理器', FolderOpen]] as const).map(([kind, name, Icon]) =>
        <button key={kind} onClick={() => void launch(kind)}><Icon />{name}{kind === project.ide && <small className="ml-auto">默认</small>}</button>)}
      {info?.git?.remote && <button onClick={() => void launch('resource', info.git?.remote)}><GitFork />远程仓库<ArrowUpRight className="ml-auto" /></button>}
    </section>}
    {project && <section><Heading icon={Workflow} title="开发与运维" />
      <button onClick={() => navigate('ports')}><Network />端口管理<kbd className="ml-auto">Ctrl 7</kbd></button>
      <button onClick={() => navigate('http')}><Send />HTTP 调试<kbd className="ml-auto">Ctrl 8</kbd></button>
      <button onClick={() => navigate('services')}><Workflow />服务编排<kbd className="ml-auto">Ctrl 9</kbd></button>
      <button onClick={() => navigate('kube')}><ShipWheel />Kubernetes<kbd className="ml-auto">Ctrl 0</kbd></button>
      <button onClick={() => navigate('ssh')}><Server />SSH 服务器<kbd className="ml-auto">Ctrl ⇧ S</kbd></button>
      {project.servicePlans?.slice(0, 4).map(plan => <button key={plan.id} onClick={() => set({ page: 'services', highlight: plan.id })}>
        <Play /><span className="truncate">{plan.name}</span><small className="ml-auto">{plan.steps.length} 步</small>
      </button>)}
    </section>}
    {project && <section><Heading icon={SquareTerminal} title="项目命令"><button className="icon" title="运行中心" onClick={() => openRun()}><Plus /></button></Heading>
      {actions.slice(0, 6).map(item => <button key={item.id} onClick={() => openRun(item.id)}><Play /><span className="truncate">{item.name}</span></button>)}
      {!actions.length && <button className="muted" onClick={() => openRun()}><Plus />配置或选择脚本</button>}
    </section>}
    <section><Heading icon={Wrench} title={favorites.length ? '收藏工具' : '常用工具'}><button className="icon" title="全部工具" onClick={() => navigate('tools')}><ChevronRight /></button></Heading>
      {(favorites.length ? favorites : tools.filter(tool => ['json', 'timestamp', 'uuid', 'base64'].includes(tool.id))).map(tool =>
        <button key={tool.id} onClick={() => openTool(tool.id)}><tool.icon />{tool.name}</button>)}
    </section>
    <section><Heading icon={PlugZap} title="MCP 工具"><button className="icon" title="MCP 中心" onClick={() => navigate('mcp')}><ChevronRight /></button></Heading>
      {mcp.slice(0, 8).map(item => <button title={item.detail} key={item.id} onClick={() => openMcp(item.id)}>{item.favorite ? <Star /> : <PlugZap />}<span className="truncate">{item.name}</span>{online.includes(item.id) && <small className="accent ml-auto">在线</small>}</button>)}
      {!mcp.length && <button className="muted" onClick={() => navigate('mcp')}><Plus />连接服务</button>}
    </section>
    {project && <section><Heading icon={Link2} title="项目资源"><button className="icon" title="资源中心" onClick={() => navigate('resources')}><ChevronRight /></button></Heading>
      {resources.slice(0, 8).map(item => <button key={item.id} onClick={() => void launch('resource', item.target)}><Link2 /><span className="truncate">{item.name}</span><ArrowUpRight className="ml-auto" /></button>)}
      {!resources.length && <button className="muted" onClick={() => navigate('resources')}><Plus />管理资源</button>}
    </section>}
  </aside>
}
