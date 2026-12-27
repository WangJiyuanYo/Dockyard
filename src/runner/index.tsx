import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  Activity, Braces, ChevronLeft, CopyPlus, FolderOpen, History, ListFilter, Pencil, Play,
  Plus, RotateCw, Save, Search, Square, Star, Terminal, Trash2,
} from 'lucide-react'
import { confirmAction, notify, pickPath } from '../bridge'
import {
  appendRun, duration, inspectTemplate, prepare, protectHistory, reconcile, sensitive, statusText, visibleScripts,
  type Context, type Run, type RunnerData, type Script, type Task,
} from './model'
import { clock, fail, Output, VirtualList } from './output'
import './runner.css'

type Props = {
  data: RunnerData
  update: (transform: (old: RunnerData) => RunnerData) => void
  context: Context
  openRequest: { id: string, seq: number } | null
  active: boolean
}
type Tab = 'scripts' | 'tasks' | 'history'
type Session = Run & { task?: Task }
const blank = (projectId: string): Script => ({
  id: '', projectId, name: '', command: '', shell: 'powershell', cwd: '', group: '', favorite: false,
})
const shellName = (shell: Script['shell']) => shell === 'cmd' ? 'CMD' : 'PowerShell'
const runDate = (time: number) => `${new Date(time).toLocaleDateString('zh-CN')} ${clock(time)}`
const fromHistory = (run: Run, projectId: string): Script => ({
  ...blank(projectId), name: run.name, command: run.command, cwd: run.cwd, shell: run.shell,
})

function useTasks({ data, update, active }: Props) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [fault, setFault] = useState('')
  const [time, setTime] = useState(Date.now)
  const current = useRef({ data, update })
  current.current = { data, update }
  const running = data.history.some(run => run.status === 'running')
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    let timer = 0
    async function refresh() {
      const observed = new Set(current.current.data.history.filter(row => row.status === 'running').map(row => row.id))
      try {
        const items = await invoke<Task[]>('runner_list')
        if (disposed) return
        const now = Date.now()
        setFault('')
        setTasks(previous => JSON.stringify(previous) === JSON.stringify(items) ? previous : items)
        if (active && items.some(item => item.status === 'running')) setTime(now)
        const { data: latest, update: change } = current.current
        if (observed.size && reconcile(latest, items, observed) !== latest) {
          change(old => reconcile(old, items, observed))
        }
      } catch (error) {
        if (!disposed) setFault(`无法同步任务 · ${String(error)}`)
      }
      if (!disposed && (active || running)) timer = window.setTimeout(refresh, active && running ? 600 : 1500)
    }
    void refresh()
    return () => { disposed = true; window.clearTimeout(timer) }
  }, [active, running])
  return { tasks, fault, time }
}

export default function Runner(props: Props) {
  const runtime = useTasks(props)
  return <Panel key={props.context.projectId} {...props} {...runtime} />
}

function Panel({ data, update, context, openRequest, active, tasks, fault, time }: Props & ReturnType<typeof useTasks>) {
  const { projectId, env } = context
  const [tab, setTab] = useState<Tab>('scripts')
  const [draft, setDraft] = useState(() => blank(projectId))
  const [values, setValues] = useState<Record<string, string>>({})
  useEffect(() => setValues({}), [env])
  const template = useMemo(() => inspectTemplate(draft.command, context.vars, values), [draft.command, context.vars, values])
  const parameters = Array.from(template.fields.values())
  const problem = template.problem || parameters.find(field => field.error)?.error
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [showVars, setShowVars] = useState(false)
  const [onlyFavorites, setOnlyFavorites] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const lastRequest = useRef<number | null>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const node = editor.current
    const form = node?.parentElement
    if (!node || !form || !parameters.length || !active) return
    form.scrollTop += node.getBoundingClientRect().top - form.getBoundingClientRect().top
  }, [parameters.length, draft.id, tab, active])
  const scripts = useMemo(() => [
    ...visibleScripts(data, projectId),
    ...(context.suggestions ?? context.scripts.filter(name => /^(?!-)[\w:.-]{1,128}$/.test(name)).map(name => ({
      ...blank(projectId), id: `npm:${name}`, name: `npm · ${name}`, command: `npm run ${name}`,
      group: 'package.json', shell: 'cmd' as const,
    }))),
  ], [data.scripts, context.scripts, context.suggestions, projectId])
  const saved = data.scripts.some(script => script.id === draft.id)
  const matching = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const filtered = scripts.filter(script => (!onlyFavorites || script.favorite) && (!group || script.group === group) &&
    matching(`${script.name} ${script.group} ${script.command}`))
  const safeHistory = useMemo(() => data.history.map(run =>
    protectHistory(run, run.projectId === projectId && run.environment === env ? context.vars : {})),
  [data.history, context.vars, projectId, env])
  const sessions = useMemo(() => {
    const byId = new Map(tasks.map(task => [task.id, task]))
    const list: Session[] = safeHistory.map(run => ({ ...run, task: byId.get(run.id) }))
    for (const task of tasks) {
      if (task.status === 'running' && !list.some(run => run.id === task.id)) {
        list.unshift({ ...task, name: '未关联的后台任务', projectId: '', environment: '', command: '', cwd: '', shell: 'cmd', task })
      }
    }
    return list.sort((left, right) => right.started - left.started)
  }, [tasks, safeHistory])
  const live = sessions.filter(run => run.status === 'running')
  const history = sessions.filter(run => showAll || run.projectId === projectId)
  const runs = (tab === 'tasks' ? live : history).filter(run =>
    (tab !== 'history' || !filter || run.status === filter) && matching(`${run.name} ${run.command} ${run.cwd} ${run.environment}`))
  const session = sessions.find(run => run.id === selected)
  const production = env === 'Production'
  const unsafeDraft = sensitive(draft.command, context.vars, true) ||
    [draft.name, draft.cwd, draft.group].some(value => sensitive(value, context.vars))
  useEffect(() => {
    if (safeHistory.some((run, index) => run !== data.history[index])) {
      update(old => old.history === data.history ? { ...old, history: safeHistory } : old)
    }
  }, [safeHistory, data.history, update])
  function navigate(next: Tab) {
    if (next !== 'scripts') setValues({})
    setTab(next)
    setQuery('')
    setFilter('')
    setGroup('')
    setOnlyFavorites(false)
    setShowVars(false)
    if (next === 'tasks') setSelected(live[0]?.id ?? '')
    if (next === 'history') setSelected(history[0]?.id ?? '')
    if (next === 'scripts') setSelected('')
  }
  function edit(script: Script) {
    setValues({})
    setDraft(script)
    setSelected('')
    setTab('scripts')
    setShowVars(false)
    window.requestAnimationFrame(() => editor.current?.focus())
  }
  useEffect(() => {
    if (!active || !openRequest || lastRequest.current === openRequest.seq) return
    lastRequest.current = openRequest.seq
    const item = scripts.find(script => script.id === openRequest.id)
    const run = sessions.find(entry => entry.id === openRequest.id && entry.projectId === projectId)
    if (run) {
      navigate('history')
      setSelected(run.id)
    } else {
      navigate('scripts')
      edit(item ?? blank(projectId))
      if (openRequest.id && !item) notify('该命令已移除或不属于当前项目')
    }
  }, [active, openRequest, scripts, sessions, projectId])
  function patch(changes: Partial<Script>) {
    if (changes.command !== undefined) {
      const names = inspectTemplate(changes.command, context.vars).fields
      setValues(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => names.has(key))))
    }
    setDraft(value => ({ ...value, ...changes }))
  }
  function save() {
    if (unsafeDraft) return notify('检测到敏感值，请移除明文并通过「变量」插入环境变量')
    if (template.problem) return notify(template.problem)
    if (!draft.name.trim() || !draft.command.trim()) return notify('请填写脚本名称和命令')
    const item = { ...draft, id: saved ? draft.id : crypto.randomUUID(), name: draft.name.trim(), group: draft.group.trim(), cwd: draft.cwd.trim() }
    update(old => ({
      ...old, scripts: saved ? old.scripts.map(script => script.id === item.id ? item : script) : [item, ...old.scripts],
    }))
    setDraft(item)
    navigate('scripts')
    notify(saved ? '脚本已更新' : '脚本已保存')
  }
  async function remove() {
    if (!await confirmAction(`删除脚本「${draft.name}」？已启动的任务将继续运行。`)) return
    update(old => ({ ...old, scripts: old.scripts.filter(script => script.id !== draft.id) }))
    edit(blank(projectId))
  }
  function rerun(run: Run) {
    const script = fromHistory(run, projectId)
    const parsed = inspectTemplate(script.command, context.vars)
    if (parsed.fields.size || parsed.problem) return edit(script)
    void start(script, {})
  }
  function runDraft() {
    if (problem) {
      const invalid = editor.current?.parentElement?.querySelector<HTMLInputElement>('[data-param][aria-invalid="true"]')
      if (template.problem || !invalid) editor.current?.focus()
      else invalid.focus()
      return notify(problem)
    }
    void start(draft, values)
  }
  async function start(script: Script, inputs: Record<string, string>) {
    if (busy || !script.command.trim()) return
    if (!isTauri()) return notify('请在 Dockyard 桌面端运行命令')
    setBusy(true)
    try {
      const request = prepare(script, context, inputs)
      const info = await invoke<Task | null>('runner_start', { request })
      if (!info) return
      const run: Run = {
        id: info.id, started: info.started, ended: info.ended, code: info.code, status: info.status,
        projectId, name: script.name.trim() || '临时命令', command: script.command,
        shell: script.shell, cwd: request.cwd, environment: env,
      }
      update(old => appendRun(old, run, context.vars))
      navigate('tasks')
      setSelected(info.id)
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }
  async function stop(items: Session[]) {
    const text = items.length === 1 ? `「${items[0].name}」` : `全部 ${items.length} 个任务（含其他项目）`
    if (!await confirmAction(`强制停止${text}及其全部子进程？未保存的工作可能丢失。`)) return
    const result = await Promise.allSettled(items.map(({ id }) => invoke('runner_stop', { id })))
    for (const entry of result) if (entry.status === 'rejected') fail(entry.reason)
  }
  async function clear(items: Session[]) {
    const ids = items.filter(run => run.status !== 'running').map(run => run.id)
    if (!ids.length) return notify('没有可清理的已结束任务')
    if (!await confirmAction(`移除选中的 ${ids.length} 条已结束历史及其内存日志？`)) return
    await invoke('runner_clear', { ids })
    const removed = new Set(ids)
    update(old => ({ ...old, history: old.history.filter(run => !removed.has(run.id)) }))
    if (removed.has(selected)) setSelected('')
  }
  const scriptMode = tab === 'scripts'
  return <div className="dy-runner">
    <aside className="dy-run-left">
      <nav className="dy-run-bar" aria-label="运行中心">
        <button aria-pressed={scriptMode} onClick={() => navigate('scripts')}><Terminal />脚本</button>
        <button aria-pressed={tab === 'tasks'} onClick={() => navigate('tasks')}><Activity />任务 {live.length || ''}</button>
        <button aria-pressed={tab === 'history'} onClick={() => navigate('history')}><History />历史</button>
      </nav>
      <div className="dy-run-bar">
        <div className="dy-run-find"><Search /><input type="search" aria-label="搜索列表" placeholder={scriptMode ? '搜索脚本' : '搜索运行记录'} value={query} onChange={event => setQuery(event.target.value)} /></div>
        {scriptMode && <>
          <button title="仅收藏" className="icon" aria-pressed={onlyFavorites} onClick={() => setOnlyFavorites(!onlyFavorites)}><Star /></button>
          <button title="新建脚本" className="icon" onClick={() => edit(blank(projectId))}><Plus /></button>
        </>}
        {tab === 'tasks' && <button title="停止所有项目的任务" disabled={!live.length} onClick={() => stop(live).catch(fail)}><Square />全部停止</button>}
        {tab === 'history' && <button className="icon" title="清理筛选范围内已结束的历史" onClick={() => clear(runs).catch(fail)}><Trash2 /></button>}
      </div>
      {scriptMode && scripts.some(item => item.group) && <div className="dy-run-filter">
        <ListFilter /><select aria-label="脚本分组" value={group} onChange={event => setGroup(event.target.value)}>
          <option value="">全部分组</option>
          {Array.from(new Set(scripts.map(item => item.group).filter(Boolean))).map(name => <option key={name}>{name}</option>)}
        </select>
      </div>}
      {tab === 'history' && <div className="dy-run-filter">
        <select aria-label="项目范围" value={showAll ? 'all' : 'project'} onChange={event => { setShowAll(event.target.value === 'all'); setSelected('') }}>
          <option value="project">当前项目</option><option value="all">所有项目</option>
        </select>
        <select aria-label="执行状态" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(statusText).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>}
      {scriptMode ? filtered.length ?
        <VirtualList count={filtered.length} height={42} label="脚本列表" focusIndex={filtered.findIndex(script => script.id === draft.id)} render={index => {
          const item = filtered[index]
          return <button className="dy-run-item" key={item.id} aria-pressed={item.id === draft.id} onClick={() => edit(item)}>
            {item.favorite ? <Star fill="currentColor" /> : <Terminal />}
            <span><strong>{item.name}</strong><small>{item.group || shellName(item.shell)} · {item.projectId === '*' ? '全局' : '项目'}</small></span>
          </button>
        }} /> : <div className="dy-run-empty">{scripts.length ? '没有匹配的脚本' : '保存命令后，可在此快速选用'}</div>
        : runs.length ? <VirtualList count={runs.length} height={42} label="任务列表" focusIndex={runs.findIndex(run => run.id === selected)} render={index => {
          const run = runs[index]
          return <button className="dy-run-item" key={run.id} aria-pressed={selected === run.id} title={run.cwd} onClick={() => setSelected(run.id)}>
            <span className={`dy-run-${run.status}`}>{statusText[run.status]}</span>
            <span><strong>{run.name}</strong><small>{run.projectId === projectId ? runDate(run.started) : run.cwd || `PID ${run.task?.pid}`}</small></span>
          </button>
        }} /> : <div className="dy-run-empty">{tab === 'tasks' ? '暂无运行中的任务' : '暂无匹配的记录'}</div>}
    </aside>
    <section className="dy-run-main">
      {fault && <div className="dy-run-failed" role="alert">{fault}</div>}
      {scriptMode ? <div className="dy-run-editor" onKeyDown={event => {
        if (event.ctrlKey && event.key === 'Enter' && !event.nativeEvent.isComposing &&
          (event.target as HTMLElement).matches('textarea, [data-param]')) {
          event.preventDefault()
          event.stopPropagation()
          runDraft()
        }
      }}>
        <div className="dy-run-form">
        <div className="dy-run-bar">
          <input aria-label="脚本名称" className="dy-run-flex" value={draft.name} maxLength={64} placeholder="命令名称（临时运行可留空）" onChange={event => patch({ name: event.target.value })} />
          <input aria-label="脚本分组" className="dy-run-group" value={draft.group} maxLength={40} placeholder="分组" onChange={event => patch({ group: event.target.value })} />
          <select aria-label="脚本范围" value={draft.projectId} onChange={event => patch({ projectId: event.target.value })}>
            <option value={projectId}>当前项目</option><option value="*">全局</option>
          </select>
          <button className="icon" title="收藏脚本，保存后生效" aria-pressed={draft.favorite} onClick={() => patch({ favorite: !draft.favorite })}><Star fill={draft.favorite ? 'currentColor' : 'none'} /></button>
          {saved && <button className="icon" title="复制为新脚本" onClick={() => edit({ ...draft, id: '', name: `${draft.name} 副本` })}><CopyPlus /></button>}
          {saved && <button className="icon" title="删除脚本" onClick={() => remove().catch(fail)}><Trash2 /></button>}
          <button className="outline" title={saved ? '更新脚本' : '保存脚本'} onClick={save}><Save /><span>{saved ? '更新' : '保存'}</span></button>
        </div>
        <div className="dy-run-bar">
          <select aria-label="命令解释器" value={draft.shell} onChange={event => patch({ shell: event.target.value as Script['shell'] })}>
            <option value="powershell">PowerShell</option><option value="cmd">CMD</option>
          </select>
          <input aria-label="工作目录" value={draft.cwd} className="dy-run-flex mono" placeholder={context.path || '工作目录，如 D:\\codes'} onChange={event => patch({ cwd: event.target.value })} />
          <button className="icon" title="选择工作目录" onClick={() => pickPath().then(path => { if (path) patch({ cwd: path }) }).catch(fail)}><FolderOpen /></button>
          <button aria-pressed={showVars} title="插入变量" onClick={() => setShowVars(!showVars)}><Braces /><span>变量</span></button>
        </div>
        {showVars && <div className="dy-run-vars">
          {['project.path', 'project.name', 'branch', 'commit', 'env', ...Object.keys(context.vars).map(name => `env.${name}`)].map(key =>
            <button key={key} title="插入变量引用，含空格时请加双引号" onClick={() => {
              const node = editor.current!
              const start = node.selectionStart
              const text = `{{${key}}}`
              patch({ command: draft.command.slice(0, start) + text + draft.command.slice(node.selectionEnd) })
              setShowVars(false)
              window.requestAnimationFrame(() => {
                editor.current?.focus()
                editor.current?.setSelectionRange(start + text.length, start + text.length)
              })
            }}>{key}</button>)}
        </div>}
        <textarea ref={editor} aria-label="命令正文" spellCheck={false} value={draft.command} maxLength={4096}
          placeholder={`${draft.shell === 'cmd' ? '单行 CMD' : 'PowerShell'} 命令，如 npm run dev -- --port {{port=8080}}`}
          onChange={event => patch({ command: event.target.value })} />
        {(parameters.length > 0 || template.problem) && <section className="dy-run-params" aria-label="运行参数">
          {parameters.map(field => <label key={field.name} className="dy-run-param">
            <span title={field.name}>{field.name}</span>
            <input aria-label={`参数 ${field.name}`} data-param={field.name} autoComplete="off" spellCheck={false}
              aria-invalid={!!field.error} placeholder={field.fallback ? `默认 ${field.fallback}` : '必填'}
              value={field.value} onChange={event => setValues({ ...values, [field.name]: event.target.value })} />
          </label>)}
          {problem && <div role="alert" className="dy-run-failed">{problem}</div>}
          <div className="dy-run-preview">
            <span>预览</span><code aria-label="命令预览">{template.preview}</code>
          </div>
        </section>}
        </div>
        <div className="dy-run-bar">
          <span className={production ? 'dy-run-failed' : 'dy-run-env'}>{production ? '生产环境' : env}</span>
          <span className="muted dy-run-flex dy-run-hint">{unsafeDraft ? '检测到敏感值，请改用环境变量，避免保存明文' : draft.id.startsWith('npm:') ? '请先审查 package.json 及生命周期脚本' : '运行前需系统确认，敏感命令不保存正文'}</span>
          <button className="primary" disabled={busy || !draft.command.trim()} onClick={runDraft}><Play />{busy ? '等待确认' : '运行'}<kbd>Ctrl ↵</kbd></button>
        </div>
      </div> : session ? <>
        <div className="dy-run-bar dy-run-session">
          <button className="icon" title="返回命令编辑器" onClick={() => navigate('scripts')}><ChevronLeft /></button>
          <strong className="dy-run-hint">{session.name}</strong>
          <span className={`dy-run-${session.status}`}>{session.task?.stopping ? '正在停止' : statusText[session.status]}</span>
          <span className="muted">{session.status !== 'running' && !session.ended ? '结束时间未知' : duration((session.ended ?? time) - session.started)}</span>
          <span className="dy-run-flex dy-run-hint muted">{session.status === 'running' && session.task
            ? `PID ${session.task.pid} · ${session.task.processes} 个进程` : session.code == null ? '' : `退出码 ${session.code}`}</span>
          {session.command && session.projectId === projectId && <>
            <button title="载入命令并编辑" onClick={() => edit(fromHistory(session, projectId))}><Pencil /><span>编辑</span></button>
            {session.status !== 'running' && <button disabled={busy} className={production ? 'dy-run-failed' : ''} title={`在当前环境 ${env} 重新执行`} onClick={() => rerun(session)}><RotateCw />重跑{session.environment !== env ? ` · ${env}` : ''}</button>}
          </>}
          {session.status === 'running'
            ? <button className="dy-run-failed" disabled={session.task?.stopping} onClick={() => stop([session]).catch(fail)}><Square />停止</button>
            : <button title="删除这次记录" className="icon" onClick={() => clear([session]).catch(fail)}><Trash2 /></button>}
        </div>
        <div className="dy-run-details mono" title={`${session.cwd}\n${session.command}`}>
          {runDate(session.started)} · {session.environment} · {session.cwd} {session.command ? `› ${session.command}` : '正文未保留'}
        </div>
        {session.task || session.status === 'running'
          ? <Output key={session.id} id={session.id} active={active} running={session.status === 'running'} />
          : <div className="dy-run-empty">仅保留执行记录，本次日志已释放</div>}
      </> : <div className="dy-run-empty"><Terminal />{tab === 'tasks' ? '从脚本页运行命令，任务将在后台继续执行' : '从左侧选择运行记录'}</div>}
    </section>
  </div>
}
