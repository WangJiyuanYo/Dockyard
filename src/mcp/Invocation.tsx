import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, CheckCircle2, Copy, Download, FileJson, Play, RotateCcw, Star, X, XCircle } from 'lucide-react'
import Markdown from 'react-markdown'
import { copy, exportText, notify } from '../bridge'
import { describeError, isObject, parseObject, pretty, resolveInput, safeInput, uid, type Json } from './config'
import { Dialog } from './Editor'
import { kindLabels, targetId, type HistoryItem, type McpProps, type Target } from './model'
import { fieldsOf, initialInput, requestFor, schemaFor, validate, type Item } from './schema'
import { responseData, ResultTable } from './Structured'
import { JsonTree } from '../JsonTree'
import { MaskButton } from '../privacy/MaskButton'
import { useDocumentVisible } from '../visibility'

type Response = { ok: boolean; duration: number; value: unknown; time: number }

function Content({ value }: { value: unknown }) {
  if (!isObject(value)) return <pre>{String(value)}</pre>
  if (isObject(value.resource)) return <Content value={value.resource} />
  if (isObject(value.content)) return <section><strong>{String(value.role ?? '')}</strong><Content value={value.content} /></section>
  const mime = String(value.mimeType ?? '')
  const data = value.data ?? value.blob
  if (typeof data === 'string') {
    if (/^image\/(?:png|jpe?g|gif|webp)$/.test(mime) && /^[\w+/=]+$/.test(data)) {
      return <img loading="lazy" alt="服务返回的图像" src={`data:${mime};base64,${data}`} />
    }
    return <p className="muted">{mime || '二进制内容'} · {Math.ceil(data.length * 0.75 / 1024)} KB · 可在原始 JSON 中查看</p>
  }
  if (typeof value.text !== 'string') return <pre>{pretty(value)}</pre>
  if (value.text.length > 100000) return <pre>{value.text.slice(0, 100000)}…（预览已截断）</pre>
  try {
    const json = JSON.parse(value.text)
    if (typeof json === 'object') return <pre>{pretty(json)}</pre>
  } catch {}
  return <Markdown skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: ({ alt }) => <span>{alt}</span> }}>{value.text}</Markdown>
}

const Output = memo(function Output({ response, active }: { response: Response; active: boolean }) {
  const [mode, setMode] = useState('预览')
  const [query, search] = useState('')
  const visible = useDocumentVisible()
  if (!active && visible) return null
  return <Result response={response} active={active} mode={mode} setMode={setMode} query={query} search={search} />
})

function Result({ response, active, mode, setMode, query, search }: {
  response: Response; active: boolean; mode: string; setMode: (mode: string) => void; query: string; search: (query: string) => void
}) {
  const output = active ? response.value : undefined
  const structuredMode = mode === '树形' || mode === '表格'
  const value = useMemo(() => structuredMode ? responseData(output) : output, [output, structuredMode])
  const blocks = isObject(output) ? output.content ?? output.contents ?? output.messages : null
  const preview = mode === '预览' && Array.isArray(blocks)
  const needsText = active && (!!query || !(preview || structuredMode))
  const text = useMemo(() => {
    if (!needsText) return ''
    if (mode === '纯文本' && Array.isArray(blocks)) {
      const plain = blocks.map(block => block?.text ?? block?.content?.text ?? block?.resource?.text ?? pretty(block)).join('\n\n')
      if (plain) return plain
    }
    return pretty(value)
  }, [needsText, mode, blocks, value])
  const matches: string[] = []
  if (active && query) {
    const needle = query.toLowerCase()
    for (const line of text.split('\n')) {
      if (line.toLowerCase().includes(needle)) matches.push(line.slice(0, 2000))
      if (matches.length === 200) break
    }
  }
  const filtered = matches.join('\n')
  return <div className="mh-output stack" aria-live="polite" hidden={!active}>
    <div className="row mh-wrap">
      <strong className={response.ok ? 'mh-good row' : 'mh-error row'}>{response.ok ? <CheckCircle2 /> : <XCircle />}{response.ok ? '执行成功' : '执行失败'}</strong>
      <span className="muted grow mono">{response.duration} ms</span>
      <div className="mh-segment">{['预览', '树形', '表格', '纯文本', '原始 JSON'].map(tab =>
        <button key={tab} aria-pressed={tab === mode} onClick={() => setMode(tab)}>{tab}</button>)}</div>
      <MaskButton key={`${mode}:${query}`} title="脱敏预览当前结果" disabled={!!query && !filtered}
        getText={() => query ? filtered : needsText ? text : pretty(value)} />
      <button title="复制当前内容" onClick={() => copy(needsText ? text : pretty(value))}><Copy /></button>
      <button title="导出完整结果" onClick={() => exportText(`mcp-${response.time}.json`, pretty(output)).catch(error => notify(describeError(error)))}><Download /></button>
    </div>
    <input type="search" placeholder="搜索响应内容，最多显示 200 行" value={query} onChange={event => search(event.target.value)} />
    {active && <div className="mh-result">
      {query ? <pre>{filtered || '没有匹配内容'}</pre> : mode === '树形' ? <JsonTree value={value} /> :
        mode === '表格' ? <ResultTable value={value} /> : preview ? <>
        {blocks.slice(0, 200).map((block, index) => <Content key={index} value={block} />)}
        {blocks.length > 200 && <small>仅预览前 200 个内容块，可导出完整结果</small>}
        {isObject(output) && output.structuredContent !== undefined && <><h4>结构化结果</h4><pre>{pretty(output.structuredContent)}</pre></>}
        {!blocks.length && !(isObject(output) && output.structuredContent) && <p className="muted">服务未返回内容</p>}
      </> : <pre>{text.length > 200000 ? `${text.slice(0, 200000)}…（预览已截断，可复制或导出全文）` : text}</pre>}
    </div>}
  </div>
}

function Field({ name, definition, value, set, depth = 0 }: {
  name: string; definition: Json; value: unknown; set: (value: unknown) => void; depth?: number
}) {
  const type = definition.type
  const [draft, setDraft] = useState<string>()
  const editor = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (value === undefined) {
      setDraft(undefined)
      editor.current?.setCustomValidity('')
    }
  }, [value])
  if (Array.isArray(definition.enum)) {
    return <select aria-label={name} value={value === undefined ? '' : JSON.stringify(value)}
      onChange={event => set(event.target.value ? JSON.parse(event.target.value) : undefined)}>
      <option value="">未设置</option>
      {definition.enum.map(item => <option key={JSON.stringify(item)} value={JSON.stringify(item)}>{String(item)}</option>)}
    </select>
  }
  if (depth < 8 && isObject(definition.properties) && (value === undefined || isObject(value))) {
    const object = value ?? initialInput(definition)
    return <div className="mh-nested stack">{fieldsOf(definition).map(field =>
      <div key={field.name} className="mh-fields">
        <div className="row"><span className="grow">{field.name}{field.required && <span className="mh-error"> *</span>}</span>
          <button type="button" title="移除此参数" onClick={() => set({ ...object, [field.name]: undefined })}><X size={13} /></button></div>
        <Field name={`${name}.${field.name}`} depth={depth + 1} definition={field.definition}
          value={Object.hasOwn(object, field.name) ? object[field.name] : undefined} set={entry => set({ ...object, [field.name]: entry })} />
      </div>
    )}{value === undefined && <button type="button" className="outline" onClick={() => set(object)}>使用此对象</button>}</div>
  }
  if (depth < 8 && type === 'array' && isObject(definition.items) && (value === undefined || Array.isArray(value)) && (value?.length ?? 0) <= 100) {
    const items = value ?? []
    const child = definition.items
    const defaults: Json = { object: initialInput(child), array: [], string: '', number: 0, integer: 0, boolean: false }
    const initial = child.default ?? (Array.isArray(child.enum) ? child.enum[0] : defaults[String(child.type)] ?? null)
    const add = () => set([...items, /\{\{|\$\{/.test(JSON.stringify(initial)) ? null : initial])
    return <div className="mh-nested stack">
      {items.map((item, index) => <div key={index} className="row">
        <div className="grow mh-fields"><Field definition={child} name={`${name}[${index}]`} depth={depth + 1} value={item}
          set={entry => set(items.map((previous, position) => position === index ? entry : previous))} /></div>
        <button type="button" title="删除数组项" onClick={() => set(items.filter((_, position) => index !== position))}><X /></button>
      </div>)}
      <div className="row"><button type="button" className="outline" onClick={add}>添加数组项</button>
        {value === undefined && <button type="button" onClick={() => set([])}>使用空数组</button>}</div>
    </div>
  }
  if (type === 'boolean') return <select aria-label={name} value={value === undefined ? '' : String(value)}
    onChange={event => set(event.target.value ? event.target.value === 'true' : undefined)}>
    <option value="">未设置</option><option value="true">是 · true</option><option value="false">否 · false</option></select>
  if (type === 'integer' || type === 'number') return <input aria-label={name} type="number" step={type === 'integer' ? 1 : 'any'}
    min={typeof definition.minimum === 'number' ? definition.minimum : undefined}
    max={typeof definition.maximum === 'number' ? definition.maximum : undefined}
    value={String(value ?? '')} onChange={event => set(event.target.value ? Number(event.target.value) : undefined)} />
  if (type === 'string') return <input aria-label={name} type={/passw|secret|token|api.?key/i.test(name) ? 'password' : 'text'}
    autoComplete="off" value={String(value ?? '')} onChange={event => set(event.target.value)} />
  return <textarea ref={editor} aria-label={name} className="mono" rows={3} placeholder={type === 'array' ? '[]' : '{}'}
    value={draft ?? pretty(value) ?? ''} onChange={event => {
      const next = event.target.value
      setDraft(next)
      event.target.setCustomValidity('')
      try { set(next.trim() ? JSON.parse(next) : undefined) }
      catch { event.target.setCustomValidity('请填写有效 JSON') }
    }} />
}

export type Selection = Target & { input?: string; seq: number }

export default function Invocation({ item, target, context, data, update, request, stop, favorite, busy, active }: McpProps & {
  item: Item; target: Selection; request: (value: Json) => Promise<unknown>
  stop: () => void; favorite: (id: string) => void; busy: boolean
}) {
  const kind = target.kind
  const schema = useMemo(() => schemaFor(item, kind), [item, kind])
  const fields = fieldsOf(schema)
  const [input, setInput] = useState(() => target.input ?? pretty(initialInput(schema)))
  const [raw, setRaw] = useState(!fields.length || !!target.input)
  const [showSchema, setShowSchema] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Response>()
  const [name, setName] = useState<string>()
  const [shortcut, setShortcut] = useState(true)
  const [checking, setChecking] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const id = targetId(target)
  const starred = data.favorites.includes(id)
  const destination = { serverId: target.serverId, key: target.key, kind }
  const save = () => {
    if (!name?.trim()) return
    try {
      const template = {
        ...destination, id: uid(), name: name.trim(), shortcut, projectId: context.projectId,
        input: pretty(safeInput(parseObject(input))),
      }
      update(old => ({ ...old, templates: [template, ...old.templates] }))
      setName(undefined)
      notify('已保存模板，敏感字段需重新填写')
    } catch (error) { notify(describeError(error)) }
  }
  const execute = async () => {
    if (busy || checking) return
    setChecking(true)
    setError('')
    setResult(undefined)
    try {
      const parsed = parseObject(input)
      const resolved = resolveInput(parsed, context) as Json
      await validate(schema, resolved)
      if (!mounted.current) return
      const method = requestFor(kind, target.key, resolved)
      const time = Date.now()
      let value: unknown
      let ok = false
      try {
        value = await request(method)
        ok = !(isObject(value) && value.isError === true)
      } catch (error) {
        value = { error: describeError(error) }
      }
      const duration = Date.now() - time
      setResult({ value, ok, time, duration })
      const label = kind === 'tool' || kind === 'prompt' ? String(safeInput(target.key)).slice(0, 80) : ''
      const entry: HistoryItem = {
        ...destination, id: uid(), projectId: context.projectId, time, duration, ok,
        summary: `${kindLabels[kind]}${ok ? '成功' : '失败'} ${label}`.trim(), input: pretty(safeInput(parsed)),
      }
      if (entry.input.length > 32768) entry.input = '{}'
      update(old => old.servers.some(server => server.id === target.serverId)
        ? { ...old, history: [entry, ...old.history].slice(0, 300) } : old)
    } catch (error) { setError(describeError(error)) }
    finally { setChecking(false) }
  }
  const values = useMemo<Json>(() => {
    if (raw) return {}
    try { return parseObject(input) } catch { return {} }
  }, [input, raw])
  return <article className="mh-invoke stack">
    <div className="row"><div className="grow">
      <h3>{item.title || item.name}</h3>
      {item.title && <small className="mono muted">{item.name}</small>}
    </div><button title={starred ? '取消收藏' : '收藏'} onClick={() => favorite(id)}>
      <Star className={starred ? 'mh-star' : ''} /></button></div>
    {item.description && <p className="muted">{item.description}</p>}
    {(item.uri || item.uriTemplate) && <code>{target.key}</code>}
    {item.annotations?.destructiveHint && <p className="mh-warning">服务声明此操作可能修改或删除数据，请先检查输入。</p>}
    {kind === 'tool' && <details onToggle={event => setShowSchema(event.currentTarget.open)}>
      <summary><FileJson size={14} /> JSON Schema</summary>
      {active && showSchema && <pre>{pretty(schema)}</pre>}
      {active && showSchema && item.outputSchema && <><h4>输出 Schema</h4><pre>{pretty(item.outputSchema)}</pre></>}
    </details>}
    <form className="stack" onSubmit={event => { event.preventDefault(); void execute() }}>
      {kind !== 'resource' && <>
        <div className="row mh-wrap"><strong className="grow">请求参数</strong>
          <div className="mh-segment"><button type="button" disabled={!fields.length} aria-pressed={!raw} onClick={() => {
            try { parseObject(input); setRaw(false); setError('') } catch (error) { setError(describeError(error)) }
          }}>表单</button><button type="button" aria-pressed={raw} onClick={() => setRaw(true)}>JSON</button></div>
          <button title="恢复默认值" type="button" onClick={() => { setInput(pretty(initialInput(schema))); setRaw(true); setError('') }}><RotateCcw /></button>
        </div>
        {raw ? <textarea className="mono" aria-label="JSON 参数" rows={7} spellCheck={false} value={input} onChange={event => setInput(event.target.value)} />
          : fields.map(({ name, definition, required }) => <div className="mh-fields" key={name}>
            <div className="row"><strong>{String(definition.title ?? name)}{required && <span className="mh-error"> *</span>}</strong>
              <small className="mono muted grow">{definition.title ? `${name} · ` : ''}{String(definition.type ?? 'JSON')}</small>
              <button type="button" title="移除此参数" onClick={() => setInput(pretty({ ...values, [name]: undefined }))}><X size={12} /></button></div>
            <Field name={name} definition={definition}
              value={Object.hasOwn(values, name) ? values[name] : undefined} set={value => setInput(pretty({ ...values, [name]: value }))} />
            {typeof definition.description === 'string' && <small className="muted">{definition.description}</small>}
          </div>)}
        <details><summary>项目变量 · {context.env}</summary>
          <small className="mono">{'${project.name}  ${project.path}  ${git.branch}  ${git.commit}  ${env.name}  ${env.KEY}'}</small>
          <p className="muted">变量仅在发送时展开。只向可信服务发送必要信息，勿直接填写敏感数据。</p>
        </details>
      </>}
      <div className="row mh-wrap">
        <button type="submit" className="primary" disabled={busy || checking}><Play />{checking ? '处理中…' : kind === 'tool' ? '调用工具' : kind === 'prompt' ? '获取提示词' : '读取资源'}</button>
        {busy && <button type="button" className="outline" onClick={stop}>停止并断开</button>}
        <button type="button" onClick={() => setName(item.name)}><BookmarkPlus />保存模板</button>
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <Output response={result} active={active} />}
    {name !== undefined && <Dialog title="保存参数模板" close={() => setName(undefined)}>
      <form className="stack" onSubmit={event => { event.preventDefault(); save() }}>
        <label>模板名称<input autoFocus required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        <label className="mh-check"><input type="checkbox" checked={shortcut} onChange={event => setShortcut(event.target.checked)} />添加到首页快捷方式</label>
        <p className="muted">模板保存原始变量占位符，常见凭证字段会被遮盖。请检查其他参数是否包含隐私信息。</p>
        <div className="row"><button className="primary">保存</button><button type="button" onClick={() => setName(undefined)}>取消</button></div>
      </form>
    </Dialog>}
  </article>
}
