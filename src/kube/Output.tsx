import { Copy, Search, WrapText } from 'lucide-react'
import { useMemo, useState } from 'react'
import { copy } from '../bridge'
import { filterLines } from './model'
import type { Execution } from './useKube'

export default function Output({ execution, error }: { execution?: Execution; error: string }) {
  const [query, setQuery] = useState('')
  const [wrap, setWrap] = useState(false)
  const { command, result, pending } = execution ?? {}
  const stdout = useMemo(() => filterLines(result?.stdout ?? '', query), [result, query])
  const stderr = useMemo(() => filterLines(result?.stderr ?? '', query), [result, query])
  const separator = stdout && stderr && !stdout.endsWith('\n') ? '\n' : ''
  const search = !!query.trim()
  const text = stdout + separator + stderr
  const cancelled = !result && error.includes('已取消')
  const status = pending === 'cancelling' ? '正在取消…' : pending ? '执行中…'
    : !execution ? '就绪' : result?.ok ? '成功' : cancelled ? '已取消' : '失败'
  const message = error || (result && !result.ok && !result.stderr ? '命令执行失败，请检查输出和退出码。' : '')

  return <section className="kube-output stack grow" aria-label="执行结果" aria-busy={!!pending}>
    <div className="kube-tools row">
      <div className="row grow" role="status">
        <strong className={result?.ok ? 'accent' : !pending && execution && !cancelled ? 'danger' : ''}>{status}</strong>
        {result && <>
          <small>{result.durationMs} ms</small>
          {result.code !== null && <small>退出码 {result.code}</small>}
          {result.truncated && <small className="kube-warn">输出已截断</small>}
        </>}
      </div>
      <div className="dy-find row"><Search size={14} />
        <input type="search" aria-label="搜索结果" data-testid="kube-search" placeholder="搜索结果" value={query}
          autoComplete="off" spellCheck={false} disabled={!result} onChange={event => setQuery(event.target.value)} />
      </div>
      <button className={`icon ${wrap ? 'selected' : ''}`} aria-pressed={wrap} title="自动换行" aria-label="自动换行"
        onClick={() => setWrap(!wrap)}><WrapText /></button>
      <button className="icon" title={search ? '复制匹配行' : '复制全部输出'} aria-label={search ? '复制匹配行' : '复制全部输出'}
        data-testid="kube-copy" onClick={() => void copy(text)} disabled={!text}><Copy /></button>
    </div>
    {command && <code className="kube-ran muted" title={`kubectl ${command}`}>kubectl {command}</code>}
    {message && <p className="kube-error danger" data-testid="kube-error" role="alert">{message}</p>}
    <pre className="dy-scroll grow" data-testid="kube-output" data-wrap={wrap} tabIndex={0} aria-label="命令输出">
      {text ? <>{stdout}{separator}{stderr && <span className={result?.ok ? 'kube-warn' : 'danger'}
        data-testid={!result?.ok && !message ? 'kube-error' : undefined}>{stderr}</span>}</>
        : <span className="muted">{pending ? '正在等待 kubectl 返回…' : search ? '没有匹配的行' : result ? '无输出' : ''}</span>}
    </pre>
  </section>
}
