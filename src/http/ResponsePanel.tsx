import { useMemo, useState } from 'react'
import { Copy, Eye, EyeOff, Filter, Inbox, X } from 'lucide-react'
import { copy } from '../bridge'
import { MaskButton } from '../privacy/MaskButton'
import { formatJson } from '../toolbox/data'
import { createJsonQuery } from '../toolbox/jsonPath'
import { diagnose } from './diagnostics'
import type { DisplayResponse, HttpResponse } from './model'

const views = { pretty: '格式化', raw: '原文', headers: '响应头' } as const
type View = keyof typeof views

export function responseView(result: HttpResponse, view: View) {
  if (view === 'headers') {
    return { text: result.headers.map(([key, value]) => `${key}: ${value}`).join('\n'), hint: '敏感响应头已遮盖' }
  }
  if (result.lossy) return { text: result.body, hint: '包含无效 UTF-8 字节，已用 � 替代' }
  if (view === 'raw' || !result.body) return { text: result.body, hint: '' }
  if (result.size > 512 * 1024) return { text: result.body, hint: '超过 512 KiB，显示原文' }
  try { return { text: formatJson(result.body, 2), hint: '' } }
  catch { return { text: result.body, hint: '无法格式化为 JSON，显示原文' } }
}

export function selectFields(query: ReturnType<typeof createJsonQuery>, path: string) {
  try {
    const { value, count } = query(path)
    return { text: value, hint: `匹配 ${count} 项` }
  } catch (error) {
    return { text: '', hint: error instanceof Error ? error.message : '路径无效', failed: true }
  }
}

function Output({ result }: { result: DisplayResponse }) {
  const [view, setView] = useState<View>('pretty')
  const [revealed, reveal] = useState(false)
  const [path, setPath] = useState<string | null>(null)
  const confidential = result.concealed && view !== 'headers'
  const hidden = confidential && !revealed
  const original = useMemo(() => hidden ? null : responseView(result, view), [result, view, hidden])
  const canFilter = view === 'pretty' && !!original?.text && !original.hint
  const filtering = canFilter && path !== null
  const query = useMemo(() => filtering ? createJsonQuery(result.body) : null, [filtering, result.body])
  const output = useMemo(() => query && path?.trim() ? selectFields(query, path) : original, [original, query, path])
  const maskUnavailable = view !== 'headers' && result.echoes === null
  const diagnosis = useMemo(() => diagnose(result), [result])
  const tone = result.status >= 400 ? 'danger' : result.status >= 300 ? 'http-warning' : 'accent'
  return <>
    <div className="http-tabs row">
      {(Object.keys(views) as View[]).map(key => <button key={key} data-testid={`http-view-${key}`}
        aria-pressed={view === key} onClick={() => setView(key)}>{views[key]}</button>)}
      <span className="grow" />
      {canFilter && <button className={`icon ${filtering ? 'accent' : ''}`} aria-label="筛选 JSON 路径"
        title="筛选 JSON 路径" aria-expanded={filtering} data-testid="http-filter"
        onClick={() => setPath(filtering ? null : '')}><Filter /></button>}
      {confidential && revealed && <button className="icon" aria-label="隐藏正文" title="隐藏正文" data-testid="http-hide"
        onClick={() => { setPath(null); reveal(false) }}><EyeOff /></button>}
      <MaskButton key={JSON.stringify([view, hidden, path])} disabled={!output?.text || maskUnavailable}
        title={maskUnavailable ? '内容超出安全检查范围，无法脱敏预览' : '脱敏预览当前视图'}
        getText={() => output?.text ?? ''} echoes={view === 'headers' ? undefined : result.echoes ?? undefined} />
      <button className="icon" aria-label="复制当前视图" title="复制当前视图" data-testid="http-copy"
        disabled={!output?.text} onClick={() => output && copy(output.text)}><Copy /></button>
    </div>
    <div className="http-result dy-scroll" role="status">
      <div className="http-metrics row mono">
        <strong className={tone} data-testid="http-status">{result.status} {result.reason}</strong>
        <span data-testid="http-elapsed">{result.elapsedMs} ms</span>
        <span data-testid="http-size">{result.size.toLocaleString()} B</span>
      </div>
      <div className="http-diagnosis" data-testid="http-diagnosis">
        <span>{diagnosis.hint}</span>
        {(diagnosis.code || diagnosis.message) && <p>
          {diagnosis.code && <code>{diagnosis.code}</code>} {diagnosis.message}
        </p>}
        {diagnosis.trace && <div>追踪 ID <code data-testid="http-trace">{diagnosis.trace}</code></div>}
      </div>
    </div>
    {!output ? <div className="http-empty stack">
      <EyeOff size={22} /><span>响应可能包含凭证，正文已隐藏。</span>
      <button className="outline" data-testid="http-reveal" onClick={() => reveal(true)}><Eye size={14} />显示正文</button>
    </div> : <>
      {filtering && <div className="http-path row">
        <input autoFocus className="mono grow" data-testid="http-path" aria-label="响应 JSON 路径"
          autoComplete="off" spellCheck={false} value={path} placeholder="$.items[*].id" maxLength={4096}
          onChange={event => setPath(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Escape') setPath(null) }} />
        <button className="icon" title="取消筛选" aria-label="取消筛选" onClick={() => setPath(null)}><X /></button>
      </div>}
      {output.hint && <small className={`http-hint ${'failed' in output ? 'danger' : ''}`} role="status">{output.hint}</small>}
      {!('failed' in output) && <pre className="http-output dy-scroll" data-testid="http-output" tabIndex={0}>
        {output.text || <span className="muted">{view === 'headers' ? '无响应头' : '无响应正文'}</span>}
      </pre>}
    </>}
  </>
}

export default function ResponsePanel({ result, busy, temporary }: { result?: DisplayResponse; busy: boolean; temporary?: boolean }) {
  return <section className="http-pane http-response" aria-label="响应" data-testid="http-response" aria-busy={busy}>
    {result ? <Output result={result} /> : <>
      <div className="http-tabs row"><h3>响应</h3></div>
      <div className="http-empty stack" role="status"><Inbox size={26} />
        <span>{busy ? '正在等待确认或响应…' : '发送请求后在这里查看结果'}</span>
        <small>{busy ? '结果仅在当前页面保留' : temporary ? 'Ctrl+Enter 发送' : 'Ctrl+Enter 发送 · Ctrl+S 保存模板'}</small>
      </div>
    </>}
  </section>
}
