import { useMemo, useState } from 'react'
import { Boxes, ChevronLeft, ChevronRight, Coffee, Download, Search } from 'lucide-react'
import { exportText, failure } from '../bridge'
import { useDocumentVisible } from '../visibility'
import { exportInventory, filterInventory, pageSize, statistics, type Kind } from './inventory'
import type { Inventory } from './model'
import { DockerRow, JavaRow } from './Rows'

const sections = {
  java: { label: 'Java', icon: Coffee, noun: 'Java 进程', columns: ['进程 / 路径', 'PID', '监听端口'] },
  docker: { label: 'Docker', icon: Boxes, noun: 'Docker 容器', columns: ['容器 / 镜像', '状态', '端口 / 网络', '服务 / 项目'] },
}

export default function InventoryPanel({ data, checkedAt, active = true }: { data: Inventory; checkedAt?: number; active?: boolean }) {
  const [kind, setKind] = useState<Kind>(!data.java.length && data.docker.length ? 'docker' : 'java')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const visible = useDocumentVisible() && active
  const rows = useMemo(() => visible ? filterInventory(data, query) : null, [visible, data, query])
  const stats = useMemo(() => rows && statistics(rows), [rows])
  if (!rows || !stats) return null
  const pages = Math.ceil(rows[kind].length / pageSize)
  const current = Math.max(0, Math.min(page, pages - 1))
  const start = current * pageSize
  const { noun, columns } = sections[kind]
  const filtered = !!query.trim()
  const exportLabel = `导出${filtered ? '筛选后的' : '全部'}${noun}为 JSON`
  function search(value: string) {
    setQuery(value)
    setPage(0)
  }

  return <div className="ssh-inventory grow">
    <div className="ssh-tools row">
      <div className="ssh-tabs row" role="group" aria-label="检查结果">
        {(['java', 'docker'] as const).map(tab => {
          const { label, icon: Icon } = sections[tab]
          return <button key={tab} aria-pressed={kind === tab} data-testid={`ssh-tab-${tab}`}
            onClick={() => { setKind(tab); setPage(0) }}>
            <Icon size={15} />{label}
            <span>{filtered && `${rows[tab].length}/`}{data[tab].length}</span>
          </button>
        })}
      </div>
      <div className="ssh-search-tools row">
        <label className="dy-find row grow">
          <Search size={14} />
          <input type="search" data-testid="ssh-search" autoComplete="off" value={query} spellCheck={false}
            onChange={event => search(event.target.value)} aria-label="搜索 Java 和 Docker" placeholder="名称、路径、镜像、端口…" />
        </label>
        {checkedAt !== undefined && <button className="outline ssh-export" data-testid="ssh-export" disabled={!rows[kind].length}
          title={exportLabel} aria-label={exportLabel} onClick={() =>
            void exportText(`dockyard-${kind}-${checkedAt}.json`, exportInventory(data, query, kind, checkedAt)).catch(failure)}>
          <Download size={15} /><span>JSON</span>
        </button>}
      </div>
    </div>
    <section className={`ssh-results ssh-${kind} grow`} aria-label={noun} data-testid={`ssh-${kind}`}>
      {rows[kind].length ? <div className="ssh-scroll grow" key={`${kind}-${current}-${query}`}>
        <div className="ssh-columns ssh-head" aria-hidden="true">
          <span />{columns.map(column => <span key={column}>{column}</span>)}
        </div>
        <ul>{kind === 'java'
          ? rows.java.slice(start, start + pageSize).map(item => <JavaRow key={item.pid} item={item} />)
          : rows.docker.slice(start, start + pageSize).map(item => <DockerRow key={item.id} item={item} />)}
        </ul>
      </div> : <div className="ssh-empty grow muted" role="status">
        {data[kind].length ? <>
          没有匹配的 {noun}
          <button className="accent" onClick={() => search('')}>清除筛选</button>
        </> : data.warnings.length
          ? `本次未返回 ${noun}，请结合采集告警判断。` : `未发现 ${noun}。`}
      </div>}
      <footer className="ssh-foot row">
        <span className="grow" aria-live="polite">
          {kind === 'java'
            ? `${rows.java.length} 个进程 · ${stats.ports} 个监听端口`
            : `${stats.running} 个运行中 · ${stats.services} 个 Compose 服务${data.dockerVersion ? ` · Docker ${data.dockerVersion}` : ''}`}
        </span>
        {pages > 1 && <nav className="row" aria-label="清单分页">
          <button className="icon" aria-label="上一页" disabled={!current} data-testid="ssh-prev"
            onClick={() => setPage(current - 1)}><ChevronLeft /></button>
          <span className="mono">{current + 1} / {pages}</span>
          <button className="icon" aria-label="下一页" disabled={current + 1 >= pages} data-testid="ssh-next"
            onClick={() => setPage(current + 1)}><ChevronRight /></button>
        </nav>}
      </footer>
    </section>
  </div>
}
