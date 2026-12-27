import { useState } from 'react'
import { ArrowUpRight, File, FolderOpen, Link2, MonitorCog, Pencil, Plus, ShieldCheck, SlidersHorizontal, Star, Trash2, Variable } from 'lucide-react'
import { confirmAction, failure, notify, pickPath } from './bridge'
import { environments, initial, parseVariables, uid, type Project, type Resource } from './model'
import { current, editProject, launch, update, useStore } from './store'
import { removeProject } from './Projects'
import { Empty, Find, Heading, Modal, Title } from './ui'
import { UpdatePanel } from './UpdatePanel'

function PathField({ value, change, hint }: { value: string; change: (path: string) => void; hint: string }) {
  return <div className="row"><input className="grow mono" placeholder={hint} value={value} onChange={event => change(event.target.value)} />
    <button className="outline" type="button" title="选择程序" onClick={async () => {
      try { const path = await pickPath(false); if (path) change(path) } catch (error) { failure(error) }
    }}><FolderOpen size={16} /></button></div>
}
function Variables({ project }: { project: Project }) {
  const source = Object.entries(project.variables[project.env] ?? {}).map(([key, value]) => `${key}=${value}`).join('\n')
  const [value, change] = useState(source)
  const [visible, reveal] = useState(false)
  const [error, report] = useState('')
  const save = () => {
    try {
      editProject({ variables: { ...project.variables, [project.env]: parseVariables(value) } })
      report('')
      reveal(false)
      notify('已更新当前环境')
    } catch (error) { report(String(error)) }
  }
  return <section className="stack">
    <Heading title="环境变量" icon={Variable}><span className={project.env === 'Production' ? 'danger' : 'accent'}>{project.env}</span></Heading>
    <div className="row flex-wrap">{environments.map(env => <button key={env} className={`${project.env === env ? 'selected' : 'outline'} ${env === 'Production' ? 'danger' : ''}`}
      onClick={async () => { if (value === source || await confirmAction('放弃未保存的环境变量编辑？')) editProject({ env }) }}>{env}</button>)}</div>
    <p className="muted">每行一个 NAME=value。仅供当前环境的命令和 MCP 模板使用。切换前请先保存。</p>
    {visible ? <><textarea className="mono" rows={6} spellCheck={false} autoComplete="off" placeholder="PORT=8080" value={value} onChange={event => change(event.target.value)} />
      {error && <span className="danger">{error}</span>}<div className="row"><button className="primary" onClick={save}>保存变量</button><button onClick={() => { change(source); reveal(false) }}>取消</button></div></>
      : <button className="outline self-start" onClick={() => reveal(true)}><ShieldCheck size={15} />查看与编辑 · {Object.keys(project.variables[project.env] ?? {}).length} 项</button>}
  </section>
}
function ProjectSettings({ project }: { project: Project }) {
  const [tags, change] = useState(project.tags.join(', '))
  return <>
    <section className="stack"><Heading icon={SlidersHorizontal} title="当前项目" />
      <div className="dy-fields">
        <label>项目名称<input value={project.name} onChange={event => editProject({ name: event.target.value })} onBlur={() => { if (!project.name.trim()) editProject({ name: project.path.split(/[\\/]/).pop() || project.path }) }} /></label>
        <label>分组<input value={project.group} onChange={event => editProject({ group: event.target.value })} placeholder="我的项目" /></label>
        <label>标签<input placeholder="以逗号分隔" value={tags} onChange={event => {
          change(event.target.value)
          editProject({ tags: [...new Set(event.target.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean))] })
        }} /></label>
        <label>默认编辑器<select value={project.ide} onChange={event => editProject({ ide: event.target.value as Project['ide'] })}><option value="idea">IntelliJ IDEA</option><option value="code">VS Code</option></select></label>
      </div>
      <label>项目专属 IDEA 路径<PathField value={project.idea} change={idea => editProject({ idea })} hint="继承全局路径" /></label>
      <label>项目备注<textarea rows={2} value={project.description} onChange={event => editProject({ description: event.target.value })} /></label>
    </section>
    <Variables key={project.env} project={project} />
  </>
}
export function Settings() {
  const data = useStore(state => state.data)
  const project = current(data)
  return <div className="dy-page dy-settings">
    <Title title="设置" sub="所有偏好与项目配置保存在本机" />
    <section className="stack">
      <Heading title="外观与布局" icon={MonitorCog} />
      <div className="row flex-wrap">
        {([['dark', '深色'], ['light', '浅色'], ['system', '跟随系统']] as const).map(([theme, label]) =>
          <button key={theme} className={theme === data.theme ? 'selected' : 'outline'} onClick={() => update({ theme })}>{label}</button>)}
        <button className="ml-auto" onClick={() => update({ layout: initial.layout })}>重置面板</button>
      </div>
    </section>
    <UpdatePanel />
    {project && <ProjectSettings key={project.id} project={project} />}
    <section className="stack"><Heading title="全局打开方式" icon={FolderOpen} />
      <label>IntelliJ IDEA 路径<PathField value={data.idea} change={idea => update({ idea })} hint={String.raw`D:\Users\<当前用户>\PycharmProjects\IntelliJ IDEA\bin\idea64.exe`} /></label>
      {([['openIde', '恢复时打开首选 IDE'], ['openTerminal', '恢复时打开终端'], ['openLinks', '恢复时打开关联网页与文档']] as const).map(([key, label]) =>
        <label className="row" key={key}><input type="checkbox" checked={data[key]} onChange={() => update({ [key]: !data[key] })} />{label}</label>)}
    </section>
    {project && <button className="danger" onClick={() => void removeProject(project)}><Trash2 size={14} />移除当前项目</button>}
  </div>
}

const groups = ['Git 仓库', 'Swagger / OpenAPI', '开发文档', '测试环境', '管理后台', '日志平台', '监控平台', '数据库工具', '常用文件', '本地目录', '自定义链接']
export function Resources({ project }: { project: Project }) {
  const [draft, edit] = useState<Resource>()
  const [query, search] = useState('')
  const [starred, filter] = useState(false)
  const items = project.resources.filter(item => (!starred || item.favorite) && `${item.group} ${item.name} ${item.target}`.toLowerCase().includes(query.toLowerCase()))
  const remote = useStore(state => state.info?.git?.remote)
  const save = (resource: Resource) => {
    editProject({ resources: [resource, ...project.resources.filter(item => item.id !== resource.id)] })
    edit(undefined)
  }
  const browse = async (folder: boolean) => {
    try {
      const target = await pickPath(folder)
      if (target && draft) edit({ ...draft, target, name: draft.name || target.split(/[\\/]/).pop() || target, group: folder ? '本地目录' : '常用文件' })
    } catch (error) { failure(error) }
  }
  return <div className="dy-page">
    <Title title="项目资源" sub={project.name}><button className="primary" onClick={() => edit({ id: uid(), name: '', group: '开发文档', target: '', favorite: false })}><Plus size={15} />添加资源</button></Title>
    <div className="row mb-4"><div className="grow"><Find value={query} change={search} hint="搜索资源、地址或分组" /></div><button className={starred ? 'selected' : 'outline'} onClick={() => filter(!starred)}><Star size={14} />仅收藏</button></div>
    {remote && !starred && !query && <button onClick={() => void launch('resource', remote)}><ArrowUpRight size={15} />远程仓库</button>}
    {!items.length && <Empty icon={Link2}>{query || starred ? '没有匹配的资源' : '添加文档、环境地址或本地文件，在项目中快速打开。'}</Empty>}
    {[...new Set(items.map(item => item.group))].map(group => <section key={group} className="dy-resource-group">
      <Heading icon={Link2} title={group} />
      {items.filter(item => item.group === group).map(item => <div key={item.id} className="row">
        <button className="grow justify-start" title={item.target} onClick={() => void launch('resource', item.target)}><span className="truncate">{item.name}</span><ArrowUpRight size={13} /></button>
        <button className="icon" title="收藏" onClick={() => save({ ...item, favorite: !item.favorite })}><Star className={item.favorite ? 'star' : ''} fill={item.favorite ? 'currentColor' : 'none'} /></button>
        <button className="icon" title="编辑" onClick={() => edit(item)}><Pencil /></button>
        <button className="icon" title="删除" onClick={async () => { if (await confirmAction(`删除资源「${item.name}」？`)) editProject({ resources: project.resources.filter(other => other.id !== item.id) }) }}><Trash2 /></button>
      </div>)}
    </section>)}
    {draft && <Modal title="编辑资源" close={() => edit(undefined)}>
      <form className="stack" onSubmit={event => {
        event.preventDefault()
        if (draft.name.trim() && draft.target.trim()) save({ ...draft, name: draft.name.trim(), target: draft.target.trim(), group: draft.group.trim() || '其他' })
      }}>
        <label>名称<input required autoFocus value={draft.name} onChange={event => edit({ ...draft, name: event.target.value })} /></label>
        <label>分组<input list="dy-groups" value={draft.group} onChange={event => edit({ ...draft, group: event.target.value })} /></label>
        <datalist id="dy-groups">{[...new Set([...groups, ...project.resources.map(item => item.group)])].map(group => <option key={group}>{group}</option>)}</datalist>
        <label>网址或路径<input required placeholder="https:// 或本地路径" value={draft.target} onChange={event => edit({ ...draft, target: event.target.value })} /></label>
        <div className="row"><button type="button" onClick={() => void browse(false)}><File size={14} />选择文件</button><button type="button" onClick={() => void browse(true)}><FolderOpen size={14} />目录</button>
          <button className="primary ml-auto">保存资源</button></div>
      </form>
    </Modal>}
  </div>
}
