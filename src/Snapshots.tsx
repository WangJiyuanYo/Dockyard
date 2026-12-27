import { useState } from 'react'
import { AlertTriangle, Bookmark, ChevronRight, Clock3, GitBranch, History, Pencil, Play, Save, Star, Trash2 } from 'lucide-react'
import { confirmAction, notify } from './bridge'
import { filePosition, formatDate, gitDifferences, lines, type Project, type Snapshot } from './model'
import { current, editProject, get, launch, navigate, refresh, set, snapshot, useStore } from './store'
import { Empty, Find, Modal, Title } from './ui'

export function SaveDialog() {
  const project = current(get().data)!
  const [name, change] = useState(project.work.task || `工作现场 ${formatDate(Date.now())}`)
  return <Modal title="保存工作现场">
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      if (name.trim()) { snapshot(name.trim()); set({ modal: null }) }
    }}>
      <input autoFocus aria-label="现场名称" placeholder="现场名称" value={name} maxLength={120} onChange={event => change(event.target.value)} />
      <p className="muted">记录当前任务、Git 状态、关联位置及最近执行摘要。不会备份或改写源文件。</p>
      <button className="primary" disabled={!name.trim()}><Save size={15} />保存现场</button>
    </form>
  </Modal>
}
export function Difference({ entry }: { entry: Snapshot }) {
  const { info, error } = useStore()
  const differences = info ? gitDifferences(entry.git, info.git) : [error || '正在核对 Git 状态…']
  return differences.length ? <div className="dy-warning row"><AlertTriangle size={15} />{differences.join(' · ')}</div> : null
}
export function Resume({ project, entry, close }: { project: Project; entry?: Snapshot; close: () => void }) {
  const { data, error, info, loading } = useStore()
  const [ide, toggleIde] = useState(data.openIde)
  const [terminal, toggleTerminal] = useState(data.openTerminal)
  const [links, toggleLinks] = useState(data.openLinks)
  const work = entry?.work ?? project.work
  const resources = lines(work.links)
  const files = lines(work.files).map(filePosition)
  const resume = async () => {
    if (entry) {
      snapshot()
      editProject({ work, env: entry.env }, project.id)
    }
    close()
    navigate('home')
    if (ide) {
      if (!files.length) await launch(project.ide, undefined, undefined, project)
      for (const file of files) await launch(project.ide, file.target, file.line, project)
    }
    if (terminal) await launch('terminal', undefined, undefined, project)
    if (links) for (const target of resources) await launch('resource', target, undefined, project)
  }
  return <Modal title="继续工作" close={close}>
    <strong>{entry?.name ?? (work.task || project.name)}</strong>
    {entry && <Difference entry={entry} />}
    {error && !entry && <div className="dy-warning">{error}</div>}
    <p className="muted">{entry ? '将先保留当前现场，再恢复所选记录的任务、备注与环境。' : '保留当前工作笔记。'}不会修改文件、切换分支或重跑命令。</p>
    <div className={(entry?.env ?? project.env) === 'Production' ? 'danger' : ''}>环境 · {entry?.env ?? project.env}</div>
    <label className="row"><input type="checkbox" checked={ide} onChange={() => toggleIde(!ide)} />打开 {project.ide === 'code' ? 'VS Code' : 'IntelliJ IDEA'} 和关联文件</label>
    {files.length > 0 && <pre className="dy-preview">{work.files}</pre>}
    <label className="row"><input type="checkbox" checked={terminal} onChange={() => toggleTerminal(!terminal)} />在项目目录打开终端</label>
    {!!resources.length && <><label className="row"><input type="checkbox" checked={links} onChange={() => toggleLinks(!links)} />打开关联网页与文档</label><pre className="dy-preview">{work.links}</pre></>}
    <button className="primary" disabled={loading && !info} onClick={() => void resume()}><Play size={14} />{ide || terminal || (links && resources.length) ? '恢复并打开' : '仅恢复工作台'}</button>
  </Modal>
}
export function Snapshots({ project }: { project: Project }) {
  const highlight = useStore(state => state.highlight)
  const [query, search] = useState('')
  const [onlyStars, filter] = useState(false)
  const [open, select] = useState(highlight || project.snapshots[0]?.id)
  const [restore, choose] = useState<Snapshot>()
  const [editing, rename] = useState('')
  const [name, change] = useState('')
  const items = project.snapshots.filter(entry => (!onlyStars || entry.favorite) &&
    [entry.name, ...Object.values(entry.work), entry.git?.branch, entry.git?.commit, ...entry.runs, ...entry.calls].join(' ').toLowerCase().includes(query.toLowerCase()))
  const edit = (id: string, patch: Partial<Snapshot>) => editProject({ snapshots: project.snapshots.map(item => item.id === id ? { ...item, ...patch } : item) })
  return <div className="dy-page">
    <Title title="工作现场" sub={project.name}><button className="primary" onClick={() => set({ modal: 'save' })}><Bookmark size={15} />保存现场</button></Title>
    <div className="row mb-4"><div className="grow"><Find value={query} change={search} hint="搜索名称、笔记、分支或提交" /></div>
      <button className={onlyStars ? 'selected' : 'outline'} onClick={() => filter(!onlyStars)}><Star size={14} />仅收藏</button></div>
    {!items.length && <Empty icon={History}>{query || onlyStars ? '没有匹配的现场' : '切换项目时自动记录，也可以按 Ctrl S 手动保存。'}</Empty>}
    {items.map(entry => <section className="dy-entry" key={entry.id}>
      <div className="row">
        <button className="grow text-left" onClick={() => select(open === entry.id ? '' : entry.id)}>
          <ChevronRight size={14} style={{ transform: open === entry.id ? 'rotate(90deg)' : '' }} />
          <span className="grow truncate">{entry.name}</span><small>{entry.auto ? '自动' : '手动'}</small><small className="mono">{formatDate(entry.time)}</small>
        </button>
        <button title="收藏" className="icon" onClick={() => edit(entry.id, { favorite: !entry.favorite })}><Star className={entry.favorite ? 'star' : ''} fill={entry.favorite ? 'currentColor' : 'none'} /></button>
      </div>
      {open === entry.id && <div className="dy-entry-body stack">
        {editing === entry.id && <form className="row" onSubmit={event => { event.preventDefault(); if (name.trim()) { edit(entry.id, { name: name.trim(), auto: false }); rename('') } }}>
          <input className="grow" autoFocus value={name} onChange={event => change(event.target.value)} /><button className="outline">保存名称</button></form>}
        <div className="row muted"><GitBranch size={14} />{entry.git ? `${entry.git.branch} · ${entry.git.commit.slice(0, 8)}` : '无 Git 记录'}<Clock3 className="ml-auto" size={14} />{entry.env}</div>
        <Difference entry={entry} />
        {Object.entries({ 当前任务: entry.work.task, 工作备注: entry.work.notes, 下一步: entry.work.next, 文件: entry.work.files, 关联资源: entry.work.links, 工作区改动: entry.git?.changes.join('\n'), 命令记录: entry.runs.join('\n'), MCP: entry.calls.join('\n') }).map(([title, text]) => text && <div key={title}><small>{title}</small><pre className="dy-preview">{text}</pre></div>)}
        <div className="row">
          <button className="outline" onClick={() => { void refresh(); choose(entry) }}><Play size={14} />继续工作</button>
          <button onClick={() => { rename(entry.id); change(entry.name) }}><Pencil size={14} />重命名</button>
          <button className="icon ml-auto" title="删除现场" onClick={async () => {
            if (await confirmAction(`删除「${entry.name}」？`)) {
              editProject({ snapshots: project.snapshots.filter(item => item.id !== entry.id) })
              notify('已删除现场')
            }
          }}><Trash2 /></button></div>
      </div>}
    </section>)}
    {restore && <Resume entry={restore} project={project} close={() => choose(undefined)} />}
  </div>
}
