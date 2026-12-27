import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { CopyPlus, Plus, Save, Send, ShieldCheck, SlidersHorizontal, Square, Trash2, X } from 'lucide-react'
import { confirmAction, notify } from '../bridge'
import { uid, type Project } from '../model'
import { editProject } from '../store'
import { draftsFor, forgetDraft, rememberDraft } from './drafts'
import {
  acceptsBody, baseOrigin, containsCredential, describeFailure, displayResponse, duplicateRequest, emptyPair, methods, newRequest,
  prepareRequest, requestScope, savedTemplate, type DisplayResponse, type HttpResponse, type Method, type Pair, type SavedRequest,
} from './model'
import ProfilePanel from './ProfilePanel'
import ResponsePanel from './ResponsePanel'
import './http.css'

type Props = { project?: Project; initialUrl?: string; requestId?: string }
const tabs = { query: '查询参数', headers: '请求头', body: '请求体' } as const
const bodyOptions = { none: '无', text: '文本', json: 'JSON' } as const
const cancel = (id: string) => invoke<boolean>('http_cancel', { id })

export function requestShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing' | 'defaultPrevented'>) {
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.isComposing || event.defaultPrevented) return
  if (event.key.toLowerCase() === 's') return 'save'
  if (event.key === 'Enter') return 'send'
}

function Scope({ project, draft, busy, configure, inherit }: {
  project: Project; draft: SavedRequest; busy: boolean; configure: () => void; inherit: (enabled: boolean) => void
}) {
  const profile = project.httpProfiles?.[project.env]
  const scope = requestScope(draft.url, project)
  const enabled = scope === 'same' && draft.inheritProfile !== false
  const count = profile?.headers.filter(row => row.enabled).length ?? 0
  return <div className="http-scope row" data-testid="http-scope">
    <button className="outline" aria-haspopup="dialog" data-testid="http-profile-toggle" disabled={busy}
      onClick={configure}><SlidersHorizontal size={14} />环境设置</button>
    {profile && baseOrigin(profile.baseUrl) && <code className="http-base">{profile.baseUrl}</code>}
    <span className={`grow ${scope === 'cross' || scope === 'invalid' ? 'http-warning' : 'muted'}`} role="status">
      {scope === 'none' ? '设置 Base URL 后可用 /api 等相对路径' :
        scope === 'cross' ? '跨源请求，不继承公共请求头和 Token' :
        scope === 'invalid' ? '请检查地址、变量和 Base URL' :
        scope === 'same' && !enabled ? '同源 · 此请求已停用继承' :
        `${scope === 'same' ? '同源 · ' : ''}${count} 个公共请求头${profile?.hasToken ? ' · 已保存 Token' : ''}`}
    </span>
    {profile && <label className="row"><input type="checkbox" data-testid="http-inherit" disabled={busy || scope !== 'same'}
      checked={enabled} onChange={event => inherit(event.target.checked)} />继承环境设置</label>}
  </div>
}

function Pairs({ field, pairs, change, temporary }: {
  field: 'query' | 'headers'; pairs: Pair[]; change: (pairs: Pair[]) => void; temporary: boolean
}) {
  const header = field === 'headers'
  const prefix = header ? 'http-header' : 'http-query'
  const valueHint = temporary ? 'Bearer Token' : 'Bearer ${env.TOKEN}'
  const rows = pairs.length ? pairs : [emptyPair()]
  const update = (index: number, patch: Partial<Pair>) => change(rows.map((row, at) => at === index ? { ...row, ...patch } : row))
  return <div className="http-pairs">
    {rows.map((row, index) => {
      const label = `${tabs[field]} ${index + 1}`
      return <div key={index} className="http-pair" data-enabled={row.enabled}>
        <input type="checkbox" aria-label={`启用${label}`} data-testid={`${prefix}-enabled-${index}`} checked={row.enabled}
          onChange={event => update(index, { enabled: event.target.checked })} />
        <input className="mono" autoComplete="off" spellCheck={false} aria-label={`${label} 名称`} data-testid={`${prefix}-name-${index}`}
          placeholder={header ? 'Authorization' : '参数名'} value={row.name} onChange={event => update(index, { name: event.target.value })} />
        <input className={`mono ${containsCredential(row.name, row.value) ? 'http-secret' : ''}`}
          autoComplete="off" spellCheck={false} aria-label={`${label} 值`} data-testid={`${prefix}-value-${index}`}
          placeholder={header ? valueHint : '参数值'} value={row.value} onChange={event => update(index, { value: event.target.value })} />
        <button className="icon" title={`移除${label}`} aria-label={`移除${label}`} data-testid={`${prefix}-remove-${index}`}
          disabled={!pairs.length} onClick={() => change(rows.filter((_, at) => at !== index))}><X /></button>
      </div>
    })}
    <button className="http-add muted" data-testid={`${prefix}-add`} disabled={rows.length >= 96}
      onClick={() => change([...rows, emptyPair()])}><Plus size={14} />添加{tabs[field]}</button>
  </div>
}

function RequestPanel({ draft, change, temporary }: { draft: SavedRequest; change: (patch: Partial<SavedRequest>) => void; temporary: boolean }) {
  const [tab, select] = useState<keyof typeof tabs>('query')
  const count = (field: 'query' | 'headers') => draft[field].filter(pair => pair.enabled && pair.name.trim()).length
  return <section className="http-pane http-request" aria-label="请求设置">
    <div className="http-tabs row">
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map(field => <button key={field} data-testid={`http-tab-${field}`}
        aria-pressed={tab === field} onClick={() => select(field)}>
        {tabs[field]}{field !== 'body' && count(field) > 0 && <small>{count(field)}</small>}
      </button>)}
    </div>
    <div className="http-fields dy-scroll">
      {tab === 'body' ? acceptsBody(draft.method) ? <div className="http-body stack">
        <div className="row">
          {(Object.keys(bodyOptions) as (keyof typeof bodyOptions)[]).map(mode => <button key={mode}
            data-testid={`http-body-${mode}`} className={mode === draft.bodyType ? 'selected' : ''}
            aria-pressed={mode === draft.bodyType} onClick={() => change({ bodyType: mode })}>{bodyOptions[mode]}</button>)}
        </div>
        {draft.bodyType === 'none' ? <p className="dy-hint">不发送请求体。</p> :
          <textarea className="mono grow" data-testid="http-body" aria-label="请求体" autoComplete="off" spellCheck={false}
            placeholder={draft.bodyType === 'json' ? (temporary ? '{\n  "name": ""\n}' : '{\n  "name": "${env.NAME}"\n}') : (temporary ? '输入文本' : '输入文本或引用 ${env.KEY}')}
            value={draft.body} onChange={event => change({ body: event.target.value })} />}
      </div> : <p className="dy-hint">{draft.method} 不发送请求体。可在查询参数中传值。</p> :
        <Pairs field={tab} pairs={draft[tab]} temporary={temporary} change={pairs => change({ [tab]: pairs })} />}
    </div>
    <footer className="http-settings stack">
      <label className="row">超时
        <input type="number" min={100} max={120000} aria-label="超时毫秒" data-testid="http-timeout"
          value={draft.timeoutMs || ''} onChange={event => change({ timeoutMs: Number(event.target.value) })} />
        <small>ms</small><span className="grow" /><ShieldCheck size={14} /><small>校验证书 · 不跟随重定向</small>
      </label>
      {temporary ? <small>临时草稿只保留在内存中，打开项目或退出后清空。</small>
        : <small>凭证请用 <code>{'${env.KEY}'}</code> 引用当前环境变量。保存时保留原模板。</small>}
    </footer>
  </section>
}

function Editor({ project, initialUrl, requestId }: Props) {
  const projectId = project?.id ?? ''
  const saved = project?.requests ?? []
  const pending = draftsFor(projectId)
  const [draft, setDraft] = useState(() => {
    if (requestId) {
      const match = saved.find(item => item.id === requestId)
      if (match) return match
    }
    if (initialUrl === undefined && !requestId && pending.length) return pending[0]
    return newRequest(uid(), initialUrl)
  })
  const draftIndex = pending.indexOf(draft)
  const dirty = draftIndex >= 0
  const [busy, setBusy] = useState(false)
  const [configuring, configure] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<DisplayResponse>()
  const active = useRef('')
  const selected = saved.some(item => item.id === draft.id)
  const production = project?.env === 'Production'
  const profileId = project?.httpProfiles?.[project.env]?.id

  useEffect(() => {
    setBusy(false)
    setResult(undefined)
    setError('')
    return () => {
      const id = active.current
      active.current = ''
      if (id) void cancel(id).catch(() => {})
    }
  }, [project?.env, profileId])

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    const action = requestShortcut(event)
    if (!action || configuring || document.querySelector('[role=dialog],[role=alertdialog],[role=menu]')) return
    if (event.target instanceof Element && !event.target.closest('.http-client') &&
      event.target.closest('input,textarea,select,[contenteditable=true],.dy-panel')) return
    event.preventDefault()
    if (busy || active.current || event.repeat) return
    if (action === 'save') save()
    else void send()
  })

  useEffect(() => {
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  function change(patch: Partial<SavedRequest>) {
    const next = { ...draft, ...patch }
    rememberDraft(projectId, next, draft)
    setDraft(next)
    setError('')
  }

  function open(next: SavedRequest) {
    forgetDraft(projectId, draft)
    setDraft(next)
    setError('')
    setResult(undefined)
  }

  function duplicate() {
    const next = duplicateRequest(draft, uid())
    rememberDraft(projectId, next)
    setDraft(next)
    setError('')
    setResult(undefined)
  }

  async function choose(id?: string) {
    try {
      if (dirty && !await confirmAction('放弃当前请求未保存的修改？')) return
      const next = id?.startsWith('draft:') ? pending[Number(id.slice(6))] : saved.find(item => item.id === id)
      open(next ?? newRequest(uid()))
    } catch { setError('未能确认切换，已保留当前请求。') }
  }

  function save() {
    if (!project) return notify('临时请求不会保存。打开项目后可以创建请求模板。')
    try {
      const next = savedTemplate(draft, project)
      const requests = selected ? saved.map(item => item.id === next.id ? next : item) : [...saved, next]
      editProject({ requests }, project.id)
      forgetDraft(project.id, draft)
      setDraft(next)
      setError('')
      notify('请求模板已保存到当前项目')
    } catch (error) { setError(describeFailure(error)) }
  }

  async function remove() {
    if (!project) return
    try {
      if (!await confirmAction('从当前项目删除此请求模板和未保存的修改？')) return
      editProject({ requests: saved.filter(item => item.id !== draft.id) }, project.id)
      forgetDraft(project.id, draft, true)
      open(newRequest(uid()))
    } catch { setError('删除未完成。') }
  }

  async function send() {
    if (active.current) return
    const id = uid()
    active.current = id
    setError('')
    setResult(undefined)
    try {
      const request = prepareRequest(draft, project, id)
      setBusy(true)
      const response = await invoke<HttpResponse>('http_send', { request })
      if (active.current !== id) return
      setResult(displayResponse(response, project, request))
    } catch (error) {
      if (active.current === id) setError(describeFailure(error))
    } finally {
      if (active.current === id) {
        active.current = ''
        setBusy(false)
      }
    }
  }

  async function stop() {
    const id = active.current
    try {
      if (!await cancel(id) && active.current === id) setError('暂未确认取消，请检查请求状态。')
    } catch {
      if (active.current === id) setError('取消未完成，仍在等待返回或超时。')
    }
  }

  return <section className="http-client" data-testid="http-client" aria-label="HTTP 调试器">
    <div className="http-layout">
      <div className="http-title row">
        <h1>HTTP 调试器</h1><span className="http-project muted grow">{project?.name}</span>
        <span className={`http-env ${production ? 'danger' : 'accent'}`} data-testid="http-env">{project?.env ?? '临时请求'}</span>
        <button className="outline" data-testid="http-new" disabled={busy} onClick={() => choose()}><Plus size={15} />新建</button>
      </div>
      {project && <div className="http-library">
        <select aria-label="已保存的请求" data-testid="http-saved" value={dirty ? `draft:${draftIndex}` : selected ? draft.id : ''} disabled={busy}
          onChange={event => choose(event.target.value)}>
          <option value="">项目请求 · {saved.length}</option>
          {pending.map((item, index) => <option key={`draft:${index}`} value={`draft:${index}`}>
            {item.method} · 草稿 {index + 1}（仅本次会话）
          </option>)}
          {saved.map(item => <option key={item.id} value={item.id}>{item.method} · {item.name}</option>)}
        </select>
        <input aria-label="请求名称" data-testid="http-name" disabled={busy} maxLength={100} autoComplete="off"
          placeholder="请求名称（保存时填写）" value={draft.name} onChange={event => change({ name: event.target.value })} />
        <button className="outline" disabled={busy} data-testid="http-save" onClick={save}
          title="保存请求（Ctrl+S）" aria-keyshortcuts="Control+S">
          <Save size={14} />保存{dirty && <span className="http-dirty" aria-label="未保存" />}</button>
        <button className="icon" aria-label="复制为新草稿" title="复制为新草稿" disabled={busy}
          data-testid="http-duplicate" onClick={duplicate}><CopyPlus /></button>
        <button className="icon" aria-label="删除请求" title="删除请求" disabled={busy || !selected}
          data-testid="http-delete" onClick={remove}><Trash2 /></button>
      </div>}
      <div className="http-address row">
        <select aria-label="请求方法" className="mono" data-testid="http-method" disabled={busy}
          value={draft.method} onChange={event => change({ method: event.target.value as Method })}>
          {methods.map(method => <option key={method}>{method}</option>)}
        </select>
        <input className="grow mono" aria-label="请求地址" data-testid="http-url" disabled={busy}
          autoComplete="off" spellCheck={false} placeholder={profileId ? '/api 或完整 HTTP(S) 地址' : 'http://127.0.0.1:8080/health'} value={draft.url}
          onChange={event => change({ url: event.target.value })} />
        {busy ? <button className="danger outline" onClick={stop} data-testid="http-cancel"><Square size={14} />取消</button> :
          <button className="primary" onClick={send} data-testid="http-send" title="发送请求（Ctrl+Enter）"
            aria-keyshortcuts="Control+Enter"><Send size={15} />发送</button>}
      </div>
      {project ? <Scope project={project} draft={draft} busy={busy} configure={() => configure(true)}
        inherit={inheritProfile => change({ inheritProfile })} /> :
        <small className="http-scope">可直接请求完整地址。添加项目后可以保存模板、配置环境和复用凭据。</small>}
      {project && configuring && <ProfilePanel key={project.env} project={project} close={() => configure(false)} />}
      {error && <p className="http-error danger" data-testid="http-error" role="alert">
        <span data-testid={result ? undefined : 'http-diagnosis'}>{error}</span>
      </p>}
      <div className="http-workspace">
        <fieldset disabled={busy} className="http-editor">
          <RequestPanel key={draft.id} draft={draft} change={change} temporary={!project} />
        </fieldset>
        <ResponsePanel result={result} busy={busy} temporary={!project} />
      </div>
    </div>
  </section>
}

export default function HttpClient({ project, initialUrl, requestId }: Props) {
  return <Editor key={JSON.stringify([project?.id, requestId, initialUrl])} project={project} initialUrl={initialUrl} requestId={requestId} />
}
