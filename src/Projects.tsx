import { useState } from 'react'
import * as Menu from '@radix-ui/react-context-menu'
import { Boxes, ChevronDown, Code2, FileCode2, Folder, FolderOpen, FolderPlus, History, Layers3, Link2, Plus, ScanSearch, Settings2, Star, Terminal, Trash2, Workflow } from 'lucide-react'
import { confirmAction, failure } from './bridge'
import { clearDrafts } from './http/drafts'
import type { Project, ProjectPage } from './model'
import { addPaths, discover, editProject, get, launch, navigate, set, switchProject, update, useStore } from './store'
import { Find, Modal, Title } from './ui'

export async function removeProject(project: Project) {
  if (Object.values(get().starting).some(plan => plan.projectId === project.id) ||
      get().data.runner.history.some(item => item.projectId === project.id && item.status === 'running')) {
    set({ panel: 'runs' })
    failure('此项目仍有任务在运行，请先停止任务')
    return
  }
  if (!await confirmAction(`从工作台移除「${project.name}」及项目现场、资源、片段、HTTP 请求、服务编排、SSH 配置与已保存凭据、私密空间内的项目凭据、专属命令、专属 MCP 服务和历史？全局凭据和磁盘文件将保留。`)) return
  clearDrafts(project.id)
  const { data } = get()
  const projects = data.projects.filter(item => item.id !== project.id)
  if (data.current === project.id) switchProject(projects[0]?.id ?? '')
  const exclusive = new Set(Object.entries(data.mcp.bindings).filter(([, ids]) => ids.length === 1 && ids.includes(project.id)).map(([key]) => key))
  update(({ runner, mcp }) => ({
    projects,
    runner: { scripts: runner.scripts.filter(item => item.projectId !== project.id), history: runner.history.filter(item => item.projectId !== project.id) },
    mcp: { ...mcp, templates: mcp.templates.filter(item => item.projectId !== project.id), history: mcp.history.filter(item => item.projectId !== project.id),
      servers: mcp.servers.filter(server => !exclusive.has(server.id)),
      bindings: Object.fromEntries(Object.entries(mcp.bindings).filter(([key]) => !exclusive.has(key)).map(([key, ids]) => [key, ids.filter(id => id !== project.id)])),
    },
  }))
}
export const addProject = () => set({ modal: 'add', candidates: [] })

const projectPrompts = {
  services: [Workflow, '服务编排', '选择服务所在的项目', '编排需要项目工作目录和启动脚本。添加项目后，可以设置服务的启动顺序、等待端口和超时时间。'],
  history: [History, '工作现场', '选择要记录的项目', '添加项目后，可以保存当前分支、修改文件、任务和下一步计划。'],
  resources: [Link2, '项目资源', '选择资源所属的项目', '添加项目后，可以集中管理文档、接口地址、本地目录和常用链接。'],
  snippets: [FileCode2, '项目片段', '选择片段所属的项目', '添加项目后，可以保存、检索和复用常用代码与文本模板。'],
} as const

export function ProjectRequired({ page }: { page: ProjectPage }) {
  const [Icon, title, heading, detail] = projectPrompts[page]
  const busy = useStore(state => state.busy)
  return <div className="dy-page">
    <Title title={title} />
    <section className="dy-project-prompt stack">
      <Icon className="accent" size={30} />
      <h2>{heading}</h2>
      <p className="muted">{detail}</p>
      <button className="primary" data-testid={`${page}-add-project`} onClick={addProject} disabled={!!busy}>
        <FolderPlus size={15} />添加项目
      </button>
      <small>{busy || '也可以直接拖入项目文件夹'}</small>
    </section>
  </div>
}

function ProjectRow({ project }: { project: Project }) {
  const active = useStore(state => state.data.current === project.id)
  const favorite = () => editProject({ favorite: !project.favorite }, project.id)
  return <Menu.Root>
    <Menu.Trigger asChild>
      <button title={project.path} className={`dy-project ${active ? 'selected' : ''}`} onClick={() => switchProject(project.id)}>
        <Folder size={15} /><span className="grow truncate">{project.name}</span>
        {project.favorite && <Star className="star" size={12} fill="currentColor" />}
      </button>
    </Menu.Trigger>
    <Menu.Portal><Menu.Content className="dy-menu">
      <Menu.Item onSelect={favorite}><Star />{project.favorite ? '取消收藏' : '收藏项目'}</Menu.Item>
      <Menu.Item onSelect={() => { switchProject(project.id); navigate('settings') }}><Settings2 />项目设置</Menu.Item>
      <Menu.Separator />
      {([['idea', 'IntelliJ IDEA', Boxes], ['code', 'VS Code', Code2], ['terminal', 'Windows Terminal', Terminal], ['folder', '文件资源管理器', FolderOpen]] as const).map(([kind, name, Icon]) =>
        <Menu.Item key={kind} onSelect={() => void launch(kind, undefined, undefined, project)}><Icon />{name}</Menu.Item>)}
      <Menu.Separator /><Menu.Item className="danger" onSelect={() => void removeProject(project)}><Trash2 />移除项目</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}
export function Projects() {
  const projects = useStore(state => state.data.projects)
  const [query, search] = useState('')
  const [recent, toggle] = useState(false)
  const [collapsed, fold] = useState<string[]>([])
  const filtered = projects.filter(project => [project.name, project.path, project.group, ...project.tags].join(' ').toLowerCase().includes(query.toLowerCase()))
  const groups = new Map<string, Project[]>()
  for (const project of filtered.sort((left, right) => Number(!recent && right.favorite) - Number(!recent && left.favorite) || right.visited - left.visited)) {
    const label = recent ? '最近访问' : project.favorite ? '收藏' : project.group || '我的项目'
    groups.set(label, [...groups.get(label) ?? [], project])
  }
  return <aside className="dy-projects stack">
    <div className="row"><h3 className="grow">项目</h3><button className={`icon ${recent ? 'selected' : ''}`} title={recent ? '按分组显示' : '按最近访问排序'} onClick={() => toggle(!recent)}><Layers3 /></button>
      <button className="icon" title="添加项目" onClick={addProject}><Plus /></button></div>
    <Find value={query} change={search} hint="搜索项目或标签" />
    <div className="grow dy-scroll">
      {[...groups].map(([label, items]) => <section key={label}>
        <button className="dy-group" onClick={() => fold(collapsed.includes(label) ? collapsed.filter(key => key !== label) : [...collapsed, label])}>
          <ChevronDown size={13} style={{ transform: collapsed.includes(label) ? 'rotate(-90deg)' : undefined }} />{label}
        </button>
        {!collapsed.includes(label) && items.map(project => <ProjectRow key={project.id} project={project} />)}
      </section>)}
      {!groups.size && <div className="dy-aside-empty">{query ? '没有匹配的项目' : '拖入项目文件夹，或点击下方按钮添加。'}</div>}
    </div>
    <button className="outline" onClick={addProject}><FolderPlus size={15} />添加项目<kbd className="ml-auto">Ctrl O</kbd></button>
  </aside>
}
export function AddDialog() {
  const { candidates, busy } = useStore()
  const [checked, choose] = useState<string[]>([])
  return <Modal title="添加项目" wide>
    <div className="dy-drop stack"><FolderOpen size={29} /><strong>拖入项目文件夹</strong>
      <span className="muted">只读取项目元数据。不会自动运行脚本或服务。</span>
      <div className="row"><button disabled={!!busy} className="primary" onClick={() => void discover(false)}><FolderPlus size={15} />选择文件夹</button>
        <button disabled={!!busy} className="outline" onClick={() => { choose([]); void discover(true) }}><ScanSearch size={15} />扫描目录</button></div>
    </div>
    {busy && <p>{busy}</p>}
    {!!candidates.length && <>
      <div className="row"><strong className="grow">发现 {candidates.length} 个项目</strong>
        <button onClick={() => choose(checked.length === candidates.length ? [] : candidates)}>全选 / 取消</button></div>
      <div className="dy-scroll">{candidates.map(path => <label key={path} className="row py-1.5">
        <input type="checkbox" checked={checked.includes(path)} onChange={event => choose(event.target.checked ? [...checked, path] : checked.filter(item => item !== path))} />
        <span className="mono truncate" title={path}>{path}</span>
      </label>)}</div>
      <button disabled={!!busy || !checked.length} className="primary" onClick={() => void addPaths(checked)}>添加所选项目 ({checked.length})</button>
    </>}
  </Modal>
}
