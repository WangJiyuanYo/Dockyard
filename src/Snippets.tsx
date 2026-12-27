import { useRef, useState } from 'react'
import { Braces, ClipboardCopy, CopyPlus, FileCode2, Pencil, Plus, Star, Trash2 } from 'lucide-react'
import { copy } from './bridge'
import { uid, type Project, type Snippet } from './model'
import { fields, filterSnippets, renderSnippet } from './snippetModel'
import { editProject, useStore } from './store'
import { Empty, Find, Modal, Title } from './ui'
import './snippets.css'

function createSnippet(handoff = false): Snippet {
  return {
    id: uid(), favorite: false, dynamic: handoff, group: handoff ? '协作' : '', name: handoff ? '工作交接' : '',
    body: handoff ? '## ${project.name} · ${env.name}\n\n- 当前任务：${work.task}\n- 下一步：${work.next}' : '',
  }
}

function Editor({ initial, save, close, exists }: {
  initial: Snippet; save: (value: Snippet) => void; close: () => void; exists: boolean
}) {
  const [draft, change] = useState(initial)
  const area = useRef<HTMLTextAreaElement>(null)
  function insert(token: string) {
    const input = area.current!
    const pos = input.selectionStart
    const body = draft.body.slice(0, pos) + token + draft.body.slice(input.selectionEnd)
    if (body.length > 32768) return
    change({ ...draft, body })
    input.focus()
    requestAnimationFrame(() => input.setSelectionRange(pos + token.length, pos + token.length))
  }
  return <Modal wide title={exists ? '编辑片段' : '新建片段'} close={close}>
    <form className="stack sn-edit" onSubmit={event => {
      event.preventDefault()
      if (draft.name.trim() && draft.body.trim()) save({ ...draft, name: draft.name.trim(), group: draft.group.trim() })
    }}>
      <div className="dy-fields">
        <label>片段名称<input autoFocus placeholder="例如 查询最近订单" maxLength={80} value={draft.name} onChange={event => change({ ...draft, name: event.target.value })} /></label>
        <label>分组<input placeholder="例如 SQL、接口、协作" maxLength={40} value={draft.group} onChange={event => change({ ...draft, group: event.target.value })} /></label>
      </div>
      <textarea aria-label="片段正文" className="mono" ref={area} value={draft.body} spellCheck={false} maxLength={32768}
        placeholder="粘贴代码、日志查询或经常使用的文本" onChange={event => change({ ...draft, body: event.target.value })}
        onKeyDown={event => {
          if (event.ctrlKey && event.key === 'Enter') event.currentTarget.form?.requestSubmit()
        }} />
      <label className="row"><input type="checkbox" checked={draft.dynamic} onChange={event => change({ ...draft, dynamic: event.target.checked })} />替换项目变量</label>
      {draft.dynamic && <div className="sn-fields row flex-wrap">{fields.map(([key, title]) =>
        <button type="button" className="outline" key={key} title={`\${${key}}`} onClick={() => insert(`\${${key}}`)}>{title}</button>)}</div>}
      <div className="row">
        <small className="grow">仅保存在本机，请勿写入密钥。</small>
        <button type="button" onClick={close}>取消</button>
        <button className="primary" disabled={!draft.name.trim() || !draft.body.trim()} title="Ctrl + Enter">保存片段</button>
      </div>
    </form>
  </Modal>
}

export default function Snippets({ project, focus }: { project: Project; focus: string }) {
  const [query, search] = useState('')
  const [favorites, toggle] = useState(false)
  const [selected, select] = useState(focus)
  const [draft, edit] = useState<Snippet>()
  const [deleting, remove] = useState<Snippet>()
  const git = useStore(state => state.info?.git)
  const snippets = project.snippets ?? []
  const results = filterSnippets(project, query, favorites)
  const item = results.find(entry => entry.id === selected) ?? results[0]
  const preview = item && renderSnippet(item, project, git)
  const store = (value: Snippet) => {
    editProject({ snippets: [value, ...snippets.filter(entry => entry.id !== value.id)] }, project.id)
    select(value.id)
  }
  return <div className="dy-page sn-page">
    <Title title="项目片段" sub={`${project.name} · ${project.env}`}>
      <button className="outline" onClick={() => edit(createSnippet(true))}><Braces size={15} />交接模板</button>
      <button className="primary" onClick={() => edit(createSnippet())}><Plus size={15} />新建片段</button>
    </Title>
    <div className="row mb-4">
      <div className="grow"><Find value={query} change={search} hint="搜索名称、分组或正文" /></div>
      <button className={favorites ? 'selected' : 'outline'} aria-pressed={favorites} onClick={() => toggle(!favorites)}><Star size={14} />仅收藏</button>
    </div>
    {!item ? <Empty icon={FileCode2}>{snippets.length ? '没有匹配的片段' : <>
      <strong>把常用代码、查询和回复留在这个项目</strong>
      <span>点击「交接模板」可用当前任务和下一步生成工作摘要。</span>
    </>}</Empty> : <div className="sn-browser">
      <nav aria-label="片段列表">{results.map(entry =>
        <button key={entry.id} aria-current={entry.id === item.id} className={entry.id === item.id ? 'selected' : ''} onClick={() => select(entry.id)}>
          <span className="grow truncate">{entry.name}<small className="truncate">{entry.group || '未分组'}</small></span>
          {entry.favorite && <Star size={13} className="star" fill="currentColor" />}
        </button>)}</nav>
      <div className="sn-detail">
        <div className="row"><h2 className="grow truncate" title={item.name}>{item.name}</h2>
          <button className="icon" title={item.favorite ? '取消收藏片段' : '收藏片段'} onClick={() => store({ ...item, favorite: !item.favorite })}><Star className={item.favorite ? 'star' : ''} fill={item.favorite ? 'currentColor' : 'none'} /></button>
          <button className="icon" title="编辑片段" onClick={() => edit(item)}><Pencil /></button>
          <button className="icon" title="另存为新片段" onClick={() => edit({ ...item, id: uid(), name: `${item.name.slice(0, 75)} · 副本`, favorite: false })}><CopyPlus /></button>
          <button className="icon" title="删除片段" onClick={() => remove(item)}><Trash2 /></button>
        </div>
        <div className="row sn-copy"><small className="grow">{item.dynamic ? '替换预览' : '原始文本'}</small>
          {item.dynamic && <button onClick={() => void copy(item.body)}>复制原文</button>}
          <button className="primary" disabled={!!preview.warning} onClick={() => void copy(preview.text)}><ClipboardCopy size={14} />{item.dynamic ? '复制结果' : '复制片段'}</button>
        </div>
        {preview.warning && <div role="alert" className="dy-warning">{preview.warning}</div>}
        <pre className="sn-code" tabIndex={0}>{preview.text}</pre>
        {item.dynamic && <details><summary className="muted">查看模板原文</summary><pre className="sn-code">{item.body}</pre></details>}
      </div>
    </div>}
    {draft && <Editor initial={draft} exists={snippets.some(entry => entry.id === draft.id)} close={() => edit(undefined)}
      save={value => { store(value); edit(undefined); search(''); toggle(false) }} />}
    {deleting && <Modal title="删除片段" close={() => remove(undefined)}>
      <p className="break-all">确定删除「{deleting.name}」？删除后无法恢复。</p>
      <div className="row justify-end"><button onClick={() => remove(undefined)}>取消</button>
        <button className="outline danger" onClick={() => {
          editProject({ snippets: snippets.filter(entry => entry.id !== deleting.id) }, project.id)
          remove(undefined)
        }}>确认删除</button></div>
    </Modal>}
  </div>
}
