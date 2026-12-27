import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowDownToLine, Check, Copy, Download, Eraser, Search, Timer } from 'lucide-react'
import { confirmAction, exportText, notify } from '../bridge'
import { MaskButton } from '../privacy/MaskButton'

type Line = { seq: number, time: number, channel: 'stdout' | 'stderr' | 'system', text: string }
type Page = { first: number, lines: Line[], pending: Line[], more: boolean }
const channels = { stdout: '输出', stderr: '错误', system: '系统' }
const formatTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
export const clock = (time: number) => formatTime.format(time)
export const fail = (error: unknown) => notify(error instanceof Error ? error.message : String(error))

export function VirtualList({ count, height, follow, pause, render, label, focusIndex }: {
  count: number
  height: number
  follow?: boolean
  pause?: () => void
  render: (index: number) => ReactNode
  label: string
  focusIndex?: number
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [size, setSize] = useState(0)
  useLayoutEffect(() => {
    const element = viewport.current!
    const observer = new ResizeObserver(() => setSize(element.clientHeight))
    observer.observe(element)
    setSize(element.clientHeight)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const element = viewport.current!
    if (follow) element.scrollTop = element.scrollHeight
    else if (focusIndex != null && focusIndex >= 0) {
      const target = focusIndex * height
      if (target < element.scrollTop || target + height > element.scrollTop + size) element.scrollTop = target
    }
    setTop(element.scrollTop)
  }, [follow, count, size, height, focusIndex])
  const first = Math.max(0, Math.min(count, Math.floor(top / height)) - 6)
  const end = Math.min(count, Math.ceil((top + size) / height) + 6)
  return <div ref={viewport} className="dy-run-scroll" tabIndex={0} role="region" aria-label={label}
    onWheel={event => { if (event.deltaY < 0) pause?.() }}
    onScroll={event => {
      const node = event.currentTarget
      setTop(node.scrollTop)
      if (node.scrollTop + node.clientHeight < node.scrollHeight - height) pause?.()
    }}>
    <div style={{ height: count * height, paddingTop: first * height, boxSizing: 'border-box' }}>
      {Array.from({ length: end - first }, (_, offset) => render(first + offset))}
    </div>
  </div>
}

function clean(text: string) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/gu, '')
}

type LogView = { after: number; channel: string; search: string; follow: boolean; timestamps: boolean }
type LogProps = { id: string; running: boolean; canMask: boolean; visible: boolean }

export const Output = memo(function Output({ active, ...props }: LogProps & { active: boolean }) {
  const [view, setView] = useState<LogView>({ after: 0, channel: '', search: '', follow: true, timestamps: true })
  if (!active) return null
  return <Log {...props} view={view} change={patch => setView(previous => ({ ...previous, ...patch }))} />
})

function Log({ id, running, canMask, visible, view, change }: LogProps & {
  view: LogView; change: (patch: Partial<LogView>) => void
}) {
  const { channel, search, follow, timestamps } = view
  const cursor = useRef(view.after)
  const [lines, setLines] = useState<Line[]>([])
  const [pending, setPending] = useState<Line[]>([])
  const [error, setError] = useState('')
  const [clipped, setClipped] = useState(false)
  const [caughtUp, setCaughtUp] = useState(false)
  useEffect(() => {
    if (!visible) {
      cursor.current = view.after
      setLines([])
      setPending([])
      setError('')
      setClipped(false)
      setCaughtUp(false)
      return
    }
    let closed = false
    let timer = 0
    setCaughtUp(false)
    async function poll() {
      try {
        const after = cursor.current
        const page = await invoke<Page>('runner_output', { id, after })
        if (closed) return
        setError('')
        if (page.first > 1) setClipped(true)
        if (page.lines.length) {
          const incoming = page.lines.map(line => ({ ...line, text: clean(line.text) }))
          cursor.current = incoming[incoming.length - 1].seq
          setLines(previous => {
            const from = previous.length ? Math.max(0, page.first - previous[0].seq) : 0
            return previous.slice(from).concat(incoming)
          })
        }
        setPending(previous => {
          if (!page.pending.length && !previous.length) return previous
          return page.more ? [] : page.pending.map(line => ({ ...line, text: clean(line.text) }))
        })
        setCaughtUp(!page.more)
        if (page.more || running) timer = window.setTimeout(poll, page.more ? 10 : 250)
      } catch (reason) {
        if (!closed) setError(String(reason))
      }
    }
    void poll()
    return () => { closed = true; window.clearTimeout(timer) }
  }, [id, running, visible])
  const filtered = useMemo(() => {
    if (!visible) return []
    const query = search.trim().toLowerCase()
    const all = pending.length ? lines.concat(pending) : lines
    if (!channel && !query) return all
    return all.filter(line =>
      (!channel || channel === line.channel) && (!query || line.text.toLowerCase().includes(query)))
  }, [lines, pending, channel, search, visible])
  const output = () => filtered.map(line => `${timestamps ? `${clock(line.time)} ` : ''}[${line.channel}] ${line.text}`).join('\r\n')
  async function send(save: boolean) {
    const text = output()
    if (!await confirmAction(`将${save ? '导出' : '复制'}当前筛选的 ${filtered.length} 行日志，可能包含凭据或个人信息。继续吗？`)) return
    if (save) await exportText(`Dockyard-${id}.log`, text)
    else {
      await navigator.clipboard.writeText(text)
      notify('已复制筛选结果')
    }
  }
  return <div className="dy-run-output" hidden={!visible}>
    <div className="dy-run-bar">
      <select aria-label="日志通道" value={channel} onChange={event => change({ channel: event.target.value })}>
        <option value="">全部输出</option>
        {Object.entries(channels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <div className="dy-run-find"><Search size={13} /><input type="search" aria-label="查找日志" placeholder="查找日志" value={search} onChange={event => change({ search: event.target.value })} /></div>
      <span className="muted dy-run-count">{clipped ? '已截断 · ' : ''}{filtered.length} 行</span>
      <button className="icon" title="显示时间" aria-pressed={timestamps} onClick={() => change({ timestamps: !timestamps })}><Timer /></button>
      <button className="icon" title={follow ? '暂停跟随' : '跟随最新输出'} aria-pressed={follow} onClick={() => change({ follow: !follow })}><ArrowDownToLine /></button>
      <MaskButton title={canMask ? '脱敏预览筛选日志' : '脱敏预览不可用，请切回任务所属项目和环境'}
        disabled={!canMask || !filtered.length || !caughtUp} getText={output} />
      <button className="icon" title="复制筛选结果" disabled={!filtered.length || !caughtUp} onClick={() => send(false).catch(fail)}><Copy /></button>
      <button className="icon" title="导出筛选结果" disabled={!filtered.length || !caughtUp} onClick={() => send(true).catch(fail)}><Download /></button>
      <button className="icon" title="清屏，仅清空当前视图" onClick={() => { setLines([]); setPending([]); change({ after: cursor.current, follow: true }) }}><Eraser /></button>
    </div>
    {error ? <div className="dy-run-empty">{error}</div> : !filtered.length ?
      <div className="dy-run-empty">{search || channel ? '没有匹配的日志' : !caughtUp ? '正在读取输出…' : running ? '等待进程输出…' : <><Check size={15} />暂无输出</>}</div>
      : <VirtualList count={filtered.length} height={21} follow={follow} pause={follow ? () => change({ follow: false }) : undefined} label="运行日志"
        render={index => {
          const line = filtered[index]
          return <div key={line.seq || line.channel} className={`dy-run-line dy-run-${line.channel}`}>
            {timestamps && <time>{clock(line.time)}</time>}
            <span>{channels[line.channel]}</span>{line.text}
          </div>
        }} />}
  </div>
}
