import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Copy, EyeOff, Globe2, LockKeyhole, Pencil, Plus, ScanText, ShieldCheck, Star, Trash2, Vault } from 'lucide-react'
import { desktop, notify } from '../bridge'
import type { Project } from '../model'
import { Empty, Find, Modal, Title } from '../ui'
import { onVisibilityChange } from '../visibility'
import { copied, errorText, filterEntries, kinds, request, scopeFor, splitSummaries, types, type Entry, type Field, type Kind, type Scope, type Summary } from './model'
import Editor from './Editor'
import MaskPanel from './MaskPanel'
import './privacy.css'

function Details({ entry, scope, busy, edit, remove, favorite, copy }: {
  entry: Entry; scope: Scope; busy: boolean; edit: () => void; remove: () => void
  favorite: () => void; copy: (field: Field) => void
}) {
  const { icon: Icon, title, field } = types[entry.kind]
  const fields: [Field, string][] = entry.kind === 'login' ? [['user', '用户名'], ['value', field]] : [['value', field]]
  if (entry.hasLink) fields.push(['link', '连接地址'])
  return <section className="pv-details stack">
    <div className="row"><Icon size={20} className="accent" /><h2 className="truncate grow">{entry.name}</h2>
      <button className="icon" aria-label={entry.favorite ? '取消收藏' : '收藏凭据'} aria-pressed={entry.favorite} disabled={busy} onClick={favorite}>
        <Star className={entry.favorite ? 'star' : ''} fill={entry.favorite ? 'currentColor' : 'none'} /></button>
      <button className="outline" disabled={busy} onClick={edit}><Pencil size={13} />编辑</button>
    </div>
    <small className="row">{title}<ChevronRight size={12} />{entry.global ? '全局 · 所有项目与环境' : `当前项目 · ${scope.environment}`}</small>
    <div className="pv-fields">{fields.map(([key, label]) => <div className="row" key={key}>
      <div className="grow"><small>{label}</small><div aria-label="加密保存" className="pv-bullets">••••••••••••</div></div>
      <button className="outline" disabled={busy} onClick={() => copy(key)}><Copy size={14} />复制{label}</button>
    </div>)}</div>
    <small className="row"><EyeOff size={14} />复制后 30 秒尝试清除，仅处理本次复制的内容。</small>
    <div className="row pv-delete"><button className="danger" disabled={busy} onClick={remove}><Trash2 size={14} />删除凭据</button></div>
  </section>
}

export function Library({ scope, initial }: { scope: Scope; initial?: Summary[] }) {
  const [{ items, unavailable }, list] = useState(() => splitSummaries(initial ?? []))
  const [selected, select] = useState('')
  const [query, search] = useState('')
  const [kind, choose] = useState<Kind | ''>('')
  const [favorites, toggle] = useState(false)
  const [editor, edit] = useState<Entry | 'new'>()
  const [deleting, remove] = useState<Entry>()
  const [busy, wait] = useState(false)
  const [loading, load] = useState(initial === undefined)
  const [error, report] = useState('')
  const [attempt, retry] = useState(0)
  const results = useMemo(() => filterEntries(items, query, kind, favorites), [items, query, kind, favorites])
  const item = results.find(row => row.id === selected) ?? results[0]
  useEffect(() => onVisibilityChange(() => {
    if (document.documentElement.hasAttribute('data-tray')) {
      edit(undefined)
      remove(undefined)
      search('')
    }
  }), [])
  useEffect(() => {
    let active = true
    load(true)
    report('')
    void request<Summary[]>(scope, 'list').then(rows => {
      if (active) list(splitSummaries(rows))
    }, error => { if (active) report(errorText(error)) }).finally(() => { if (active) load(false) })
    return () => { active = false }
  }, [scope, attempt])
  const reset = () => { search(''); choose(''); toggle(false) }
  const store = (entry: Entry) => {
    list(previous => ({ ...previous, items: [entry, ...previous.items.filter(row => row.id !== entry.id)] }))
    select(entry.id)
    if (editor) {
      edit(undefined)
      reset()
      notify('凭据已在本机加密保存')
    }
  }
  async function act(action: () => Promise<void>) {
    if (busy) return
    wait(true)
    try { await action() } catch (error) { notify(errorText(error)) } finally { wait(false) }
  }
  const save = () => act(async () => {
    const { id, name, kind, global, favorite } = item
    store(await request<Entry>(scope, 'save', { change: { id, name, kind, global, favorite: !favorite } }))
  })
  const copy = (field: Field) => act(async () => {
    if (await request<boolean>(scope, 'copy', { id: item.id, field })) copied()
  })
  const erase = (id: string) => act(async () => {
    await request(scope, 'delete', { id })
    list(previous => ({ ...previous, items: previous.items.filter(row => row.id !== id) }))
    remove(undefined)
    notify('已删除凭据')
  })
  if (loading) return <div className="dy-hint">正在读取本机凭据…</div>
  if (error) return <Empty icon={LockKeyhole}><span role="alert">{error}</span>
    <button className="outline" onClick={() => retry(attempt + 1)}>重新读取</button></Empty>
  return <>
    <div className="pv-toolbar row">
      <Find value={query} change={search} hint="搜索名称、类型或范围" />
      <select aria-label="凭据类型" value={kind} onChange={event => choose(event.target.value as Kind | '')}>
        <option value="">全部类型</option>{kinds.map(type => <option value={type} key={type}>{types[type].title}</option>)}
      </select>
      <button className={favorites ? 'selected' : 'outline'} aria-pressed={favorites} onClick={() => toggle(!favorites)}><Star size={14} />收藏</button>
      <button className="primary" disabled={busy} onClick={() => edit('new')}><Plus size={15} />新建凭据</button>
    </div>
    {unavailable > 0 && <div className="row pv-toolbar pv-warning" role="status">
      <LockKeyhole size={15} /><span className="grow"><strong>凭据暂不可用</strong>（{unavailable} 条） · 自动脱敏需要读取全部凭据。</span>
      <button className="outline" disabled={busy} onClick={() => retry(attempt + 1)}>重试</button>
    </div>}
    {item ? <div className="pv-library">
      <nav aria-label="凭据列表">{results.map(row => {
        const { icon: Icon, title } = types[row.kind]
        return <button key={row.id} className={row === item ? 'selected' : ''} aria-pressed={row === item}
          onClick={() => select(row.id)} disabled={busy}>
          <Icon size={17} />
          <span className="grow"><strong className="block truncate">{row.name}</strong><small className="row">
            {title} · {row.global ? <><Globe2 size={11} />全局</> : scope.environment}
          </small></span>{row.favorite && <Star className="star" size={13} fill="currentColor" />}
        </button>
      })}</nav>
      <Details entry={item} scope={scope} busy={busy} edit={() => edit(item)} remove={() => remove(item)} favorite={save} copy={copy} />
    </div> : items.length ? <Empty icon={Vault}>没有匹配的凭据<button className="outline" onClick={reset}>清除筛选</button></Empty> : unavailable ? null :
      <div className="pv-empty stack">
        <h2>还没有凭据</h2>
        <p className="muted">选择一种类型开始。保存后，文本脱敏会在本机匹配这些值。</p>
        <div className="pv-examples">{kinds.map(type => {
          const { icon: Icon, title, hint } = types[type]
          return <div className="row" key={type}><Icon size={17} className="accent" /><strong>{title}</strong><small>{hint}</small></div>
        })}</div>
      </div>}
    {editor && <Editor scope={scope} entry={editor === 'new' ? undefined : editor} saved={store} close={() => edit(undefined)} />}
    {deleting && <Modal title="删除凭据" close={() => { if (!busy) remove(undefined) }}>
      <p className="break-all">删除{deleting.global ? '全局' : scope.environment}凭据「{deleting.name}」？删除后无法恢复。</p>
      <div className="row justify-end"><button disabled={busy} onClick={() => remove(undefined)}>取消</button>
        <button className="outline danger" disabled={busy} onClick={() => void erase(deleting.id)}>确认删除</button></div>
    </Modal>}
  </>
}

export default function Privacy({ project, masking }: { project?: Project; masking: boolean }) {
  const [mask, switchTab] = useState(masking)
  const scope = useMemo(() => scopeFor(project), [project?.id, project?.env])
  return <div className="dy-page pv-page">
    <Title title="私密空间" sub={project ? `${project.name} · ${project.env} 与全局凭据` : '全局凭据 · 添加项目后可按环境隔离'}>
      <small className="row pv-security"><ShieldCheck size={15} />Windows 账户加密</small>
    </Title>
    {desktop ? <>
      <div className="row pv-tabs">
        <button aria-pressed={!mask} onClick={() => switchTab(false)}><Vault size={15} />凭据库</button>
        <button aria-pressed={mask} onClick={() => switchTab(true)}><ScanText size={15} />文本脱敏</button>
      </div>
      {mask ? <MaskPanel scope={scope} /> : <Library scope={scope} />}
      <div className="pv-foot row"><LockKeyhole size={13} />仅供本机当前 Windows 账户使用。凭据不进入工作现场、搜索历史或 MCP 共享。</div>
    </> : <Empty icon={Vault}>请在 Windows 桌面端打开私密空间</Empty>}
  </div>
}
