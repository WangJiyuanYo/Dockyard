import { useMemo, useState } from 'react'
import { Copy, Eye, EyeOff, Inbox } from 'lucide-react'
import { copy } from '../bridge'
import { formatJson } from '../toolbox/data'
import type { HttpResponse } from './model'

const views = { pretty: '格式化', raw: '原文', headers: '响应头' } as const
type View = keyof typeof views
type Result = HttpResponse & { concealed: boolean }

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

function Output({ result }: { result: Result }) {
  const [view, setView] = useState<View>('pretty')
  const [revealed, reveal] = useState(false)
  const confidential = result.concealed && view !== 'headers'
  const hidden = confidential && !revealed
  const output = useMemo(() => hidden ? null : responseView(result, view), [result, view, hidden])
  return <>
    <div className="http-tabs row">
      {(Object.keys(views) as View[]).map(key => <button key={key} data-testid={`http-view-${key}`}
        aria-pressed={view === key} onClick={() => setView(key)}>{views[key]}</button>)}
      <span className="grow" />
      {confidential && revealed && <button className="icon" aria-label="隐藏正文" title="隐藏正文" data-testid="http-hide"
        onClick={() => reveal(false)}><EyeOff /></button>}
      <button className="icon" aria-label="复制当前视图" title="复制当前视图" data-testid="http-copy"
        disabled={!output?.text} onClick={() => output && copy(output.text)}><Copy /></button>
    </div>
    <div className="http-metrics row mono" role="status">
      <strong className={result.status >= 400 ? 'danger' : result.status >= 300 ? 'http-warning' : 'accent'}
        data-testid="http-status">{result.status} {result.reason}</strong>
      <span data-testid="http-elapsed">{result.elapsedMs} ms</span>
      <span data-testid="http-size">{result.size.toLocaleString()} B</span>
    </div>
    {!output ? <div className="http-empty stack">
      <EyeOff size={22} /><span>响应可能包含凭证，正文已隐藏。</span>
      <button className="outline" data-testid="http-reveal" onClick={() => reveal(true)}><Eye size={14} />显示正文</button>
    </div> : <>
      {output.hint && <small className="http-hint">{output.hint}</small>}
      <pre className="http-output dy-scroll" data-testid="http-output" tabIndex={0}>
        {output.text || <span className="muted">{view === 'headers' ? '无响应头' : '无响应正文'}</span>}
      </pre>
    </>}
  </>
}

export default function ResponsePanel({ result, busy }: { result?: Result; busy: boolean }) {
  return <section className="http-pane http-response" aria-label="响应" data-testid="http-response" aria-busy={busy}>
    {result ? <Output result={result} /> : <>
      <div className="http-tabs row"><h3>响应</h3></div>
      <div className="http-empty stack" role="status"><Inbox size={26} />
        <span>{busy ? '正在等待确认或响应…' : '点击发送后在这里查看响应'}</span>
        <small>结果仅在当前页面保留</small>
      </div>
    </>}
  </section>
}
