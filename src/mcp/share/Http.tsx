import { ArrowUpRight, Globe } from 'lucide-react'
import { navigate } from '../../store'
import { publicText, type Draft, type HttpChoice, type Options } from './model'

export function HttpOptions({ choices, selected, busy, change }: {
  choices: HttpChoice[]; selected: Draft['http']; busy: boolean; change: (next: Draft['http']) => void
}) {
  return <section className="share-http" aria-label="HTTP 请求授权">
    <h3 className="row mh-wrap"><Globe />HTTP 调用</h3>
    {!choices.length ? <button type="button" className="share-address" disabled={busy} onClick={() => navigate('http')}>
      在 HTTP 调试中保存项目请求 <ArrowUpRight />
    </button> : <>
      <p className="muted">Agent 可发送选中的固定请求。写操作和生产环境请求逐次确认。</p>
      <div className="share-list">
        {choices.map((item, index) => <div className="share-http-row row mh-wrap" key={item.id}>
          <label className="share-option grow"><input type="checkbox" data-testid={`share-http-${index}`} disabled={busy}
            checked={selected.has(item.id)} onChange={event => {
              const next = new Map(selected)
              if (event.target.checked) next.set(item.id, false)
              else next.delete(item.id)
              change(next)
            }} /><span className="grow"><strong>{publicText(item.name)}</strong><small>{item.method}</small></span></label>
          <label className="row muted"><input type="checkbox" data-testid={`share-http-body-${index}`}
            disabled={busy || !selected.has(item.id)} checked={selected.get(item.id) === true}
            onChange={event => change(new Map(selected).set(item.id, event.target.checked))} />返回脱敏正文</label>
        </div>)}
      </div>
    </>}
  </section>
}

export function HttpSummary({ grants, token }: { grants: NonNullable<Options['http']>; token: string }) {
  return <section className="share-http" data-testid="share-http-summary">
    <h3 className="row"><Globe />HTTP 调用</h3>
    {grants.map((item, index) => <p className="muted" key={item.id}>
      <code>h{index + 1}</code> · {item.method} · {publicText(item.name, token)} · {item.includeBody ? '返回脱敏正文' : '仅状态和耗时'}
    </p>)}
  </section>
}
