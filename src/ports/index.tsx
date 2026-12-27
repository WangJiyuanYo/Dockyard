import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, CircleStop, Copy, Network, OctagonX, RefreshCw, Search, X } from 'lucide-react'
import { copy, desktop } from '../bridge'
import type { Project } from '../model'
import { Empty } from '../ui'
import { endpoint, externalTarget, family, findPorts, httpUrl, managed, processLabel, rowKey, type Family, type Port, type Protocol } from './model'
import { usePorts } from './usePorts'
import './ports.css'

const pageSize = 80

type Props = { project?: Project; onHttp: (url: string) => void }
type TableProps = Props & {
  rows: Port[]
  locked: boolean
  search: (query: string) => void
  release: (row: Port) => void
}

export function PortTable({ rows, project, locked, onHttp, search, release }: TableProps) {
  return <table className="ports-table" aria-label="本机端口列表">
    <thead><tr>
      <th>端口</th><th>协议</th><th>本地地址</th><th>进程</th><th>PID</th><th>操作</th>
    </tr></thead>
    <tbody>{rows.map(row => {
      const address = endpoint(row)
      const process = processLabel(row)
      const url = httpUrl(row)
      const canStop = managed(row)
      const httpHint = !url ? '此地址无法填入 HTTP 请求' : !project ? '选择项目后可填入请求页' : `填入请求页，不发送 · ${url}`
      return <tr key={rowKey(row)} data-testid="ports-row" data-port={row.port} data-pid={row.pid}
        data-protocol={row.protocol} data-family={family(row)} data-address={row.address} data-process={row.process} data-managed={canStop}>
        <td className="ports-number">
          <button type="button" className="mono" title={`只查端口 ${row.port}`} onClick={() => search(`port:${row.port}`)}>
            {row.port}
          </button>
        </td>
        <td className="ports-protocol"><span>{row.protocol}</span></td>
        <td className="ports-address" title={`${family(row)} · ${address}`}><code>{row.address}</code></td>
        <td className="ports-process">
          <div className="row">
            <button type="button" title={process} disabled={!row.process}
              onClick={() => search(`name:${process}`)}><bdi>{process}</bdi></button>
            {canStop && <small className="accent">受管</small>}
          </div>
        </td>
        <td className="ports-pid">
          <button type="button" className="mono" title={`只查 PID ${row.pid}`} onClick={() => search(`pid:${row.pid}`)}>
            <span>PID </span>{row.pid}
          </button>
        </td>
        <td className="ports-actions">
          <div className="row">
            <button type="button" className="icon" data-testid="ports-copy" aria-label={`复制地址 ${address}`}
              title={`复制地址 · ${address}`} onClick={() => void copy(address)}><Copy /></button>
            {row.protocol === 'TCP' && <button type="button" className="ports-http" data-testid="ports-http"
              disabled={!url || !project} title={httpHint} aria-label={`填入 HTTP 请求页 ${address}`}
              onClick={() => { if (url) onHttp(url) }}>HTTP<ArrowUpRight size={13} /></button>}
            {canStop
              ? <button type="button" className="ports-stop" data-testid="ports-release" disabled={locked}
                title="停止整个受管任务及其所有子进程" aria-label={`释放端口 ${row.port}，停止受管任务`}
                onClick={() => release(row)}><CircleStop size={14} />释放</button>
              : externalTarget(row)
                ? <button type="button" className="ports-stop" data-testid="ports-kill" disabled={locked}
                  title={`强制结束 ${process}（PID ${row.pid}），会中断该进程的所有连接`}
                  aria-label={`结束进程 ${process}，PID ${row.pid}，${row.protocol} ${address}`}
                  onClick={() => release(row)}><OctagonX size={14} />结束进程</button>
                : <small title="受保护、属于其他登录会话或无法核验身份的进程仅可查看">只读</small>}
          </div>
        </td>
      </tr>
    })}</tbody>
  </table>
}

export default function Ports({ project, onHttp, initialQuery = '' }: Props & { initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery)
  const [protocol, setProtocol] = useState<Protocol | ''>('')
  const [version, setVersion] = useState<Family | ''>('')
  const [automatic, setAutomatic] = useState(false)
  const [page, setPage] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const { rows, updated, busy, error, refresh } = usePorts(automatic)
  const result = useMemo(() => findPorts(rows, query, protocol, version), [rows, query, protocol, version])
  const { filtered, port, tcp, udp } = result
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const index = Math.min(page, pages - 1)
  const visible = filtered.slice(index * pageSize, (index + 1) * pageSize)
  const search = (value: string) => { setQuery(value); setPage(0) }
  const clear = () => { search(''); setProtocol(''); setVersion('') }
  const occupied = tcp + udp > 0
  const empty = !desktop ? '请在 Dockyard 桌面端查看本机端口'
    : !updated ? (error ? '暂时无法读取本机端口' : '正在读取本机端口…')
      : rows.length ? '没有符合筛选条件的记录' : '未发现 TCP 监听或 UDP 绑定'
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [query, protocol, version, index])

  return <section className="dy-ports" data-testid="ports-page" aria-label="本机端口">
    <div className="ports-wrap stack">
      <header className="ports-title row">
        <div className="grow">
          <h1>本机端口</h1>
          <p className="muted">所有项目的 TCP 监听与 UDP 绑定</p>
        </div>
        <label className="row" title="仅页面可见时自动刷新">
          <input type="checkbox" data-testid="ports-auto" disabled={!desktop} checked={automatic}
            onChange={event => setAutomatic(event.target.checked)} />每 5 秒刷新
        </label>
        <button type="button" className="outline" data-testid="ports-refresh" disabled={!desktop || !!busy}
          onClick={() => void refresh()}><RefreshCw size={14} />{busy === 'read' ? '读取中' : '刷新'}</button>
      </header>
      <div className="ports-filters row">
        <div className="dy-find row grow">
          <Search size={15} />
          <input type="search" data-testid="ports-search" aria-label="搜索端口、PID、进程名或地址" value={query}
            placeholder="端口、PID、进程名或地址" spellCheck={false} autoComplete="off"
            onChange={event => search(event.target.value)} />
          {query && <button type="button" className="icon" aria-label="清空搜索" onClick={() => search('')}><X /></button>}
        </div>
        <select aria-label="筛选协议" data-testid="ports-protocol" value={protocol}
          onChange={event => { setProtocol(event.target.value as Protocol | ''); setPage(0) }}>
          <option value="">全部协议</option><option value="TCP">TCP 监听</option><option value="UDP">UDP 绑定</option>
        </select>
        <select aria-label="筛选地址族" data-testid="ports-family" value={version}
          onChange={event => { setVersion(event.target.value as Family | ''); setPage(0) }}>
          <option value="">全部 IP</option><option>IPv4</option><option>IPv6</option>
        </select>
        <button type="button" className="ports-reset" data-testid="ports-reset" onClick={clear}
          disabled={!query && !protocol && !version}>重置</button>
      </div>
      {error && <p className="ports-warning danger" role="alert" data-testid="ports-error">
        刷新失败 · {error}{updated && ' · 下方保留上次结果，暂不可停止任务或进程'}
      </p>}
      <div className="ports-summary row">
        <div className="grow" role="status">
          {result.error ? <span className="danger">{result.error}</span>
            : port && updated && !error ? <span data-testid="ports-occupancy" data-occupied={occupied}>
              <strong>{port} {occupied ? '已占用' : '未发现占用'}</strong>
              <span>全机 · TCP {tcp} · UDP {udp}</span>
            </span>
              : <span>可用 <code>port:8080</code> 或 <code>pid:1234</code> 精确查找</span>}
        </div>
        <span data-testid="ports-count">{filtered.length} / {rows.length} 条</span>
        {updated && <time data-testid="ports-updated" dateTime={updated.toISOString()}>
          {updated.toLocaleTimeString('zh-CN', { hour12: false })} 更新
        </time>}
      </div>
      <div ref={list} className="ports-list" aria-busy={!!busy}>
        {visible.length
          ? <PortTable rows={visible} project={project} onHttp={onHttp} locked={!!busy || !!error}
            search={search} release={row => void refresh(row)} />
          : <Empty icon={Network}>{empty}</Empty>}
      </div>
      <footer className="ports-footer row">
        <small className="grow">「结束进程」仅停止所选 PID，「释放」会停止整个受管任务。HTTP 仅填入地址。</small>
        {pages > 1 && <div className="row">
          <button type="button" className="icon" aria-label="上一页" disabled={!index}
            onClick={() => setPage(index - 1)}><ChevronLeft /></button>
          <span>{index + 1} / {pages}</span>
          <button type="button" className="icon" aria-label="下一页" disabled={index + 1 >= pages}
            onClick={() => setPage(index + 1)}><ChevronRight /></button>
        </div>}
      </footer>
    </div>
  </section>
}
