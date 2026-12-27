import { useContext, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { dateInput, parseTimestamp, uuidBatch, type TimeUnit } from './generate'
import { Editor } from './editor'
import { Actions, Problem, ToolHeader } from './ui'
import { useField, WorkspaceContext } from './workspace'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

export function TimeTool() {
  const { visible, transfer } = useContext(WorkspaceContext)
  const [now, setNow] = useState(Date.now)
  const [unit, setUnit] = useState<TimeUnit>(transfer?.id === 'timestamp' ? transfer.unit : 'ms')
  const [raw, setRaw] = useField(transfer?.text.trim() ?? String(now))
  const [utc, setUtc] = useState(false)
  const time = parseTimestamp(raw, unit)
  const valid = time !== null && Math.abs(time) < 8640000000000000 - 86400000
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [visible])
  const scale = unit === 's' ? 1000 : 1
  const fields = valid ? [
    ['Unix 秒', String(Math.floor(time / 1000))],
    ['Unix 毫秒', String(time)],
    ['本地时间', dateInput(time, false).replace('T', ' ')],
    ['UTC · ISO 8601', new Date(time).toISOString()],
  ] : []
  return <>
    <ToolHeader title="时间戳转换">
      <span className="tb-hint">{zone}</span>
    </ToolHeader>
    <div className="tb-form">
      <div className="tb-now">
        <span>当前时间戳（秒）</span><code>{Math.floor(now / 1000)}</code>
        <Actions label="当前时间戳" text={String(Math.floor(now / 1000))} />
        <button className="outline" onClick={() => setRaw(String(Math.floor(Date.now() / scale)))}>使用当前时间</button>
      </div>
      <div className="tb-fields">
        <label>Unix 时间戳
          <span>
            <input type="text" className="mono" value={raw} onChange={event => setRaw(event.target.value)} />
            <select aria-label="时间戳单位" value={unit} onChange={event => setUnit(event.target.value as TimeUnit)}>
              <option value="ms">毫秒</option><option value="s">秒</option>
            </select>
          </span>
        </label>
        <label>日期与时间
          <span>
            <input type="datetime-local" step="0.001" value={valid ? dateInput(time, utc) : ''}
              onChange={event => {
                const date = event.target.value
                setRaw(date ? String(Date.parse(date + (utc ? 'Z' : '')) / scale) : '')
              }} />
            <select aria-label="时区" value={utc ? 'utc' : 'local'} onChange={event => setUtc(event.target.value === 'utc')}>
              <option value="local">本地</option><option value="utc">UTC</option>
            </select>
          </span>
        </label>
      </div>
      <Problem message={valid ? '' : `请输入有效的${unit === 's' ? '秒级' : '毫秒级'}时间戳或选择日期`} />
      {valid && <div className="tb-table">
        {fields.map(([title, value]) => <div key={title}>
          <span>{title}</span><code>{value}</code><Actions label={title} text={value} />
        </div>)}
      </div>}
    </div>
  </>
}

export function UuidTool() {
  const [count, setCount] = useState('1')
  const [upper, setUpper] = useState(false)
  const [hyphens, setHyphens] = useState(true)
  const [values, setValues] = useField<string[]>([])
  const [error, setError] = useState('')
  function generate() {
    try {
      setValues(uuidBatch(Number(count)))
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }
  const output = values.map(value => {
    const formatted = hyphens ? value : value.replace(/-/g, '')
    return upper ? formatted.toUpperCase() : formatted
  }).join('\n')
  return <>
    <ToolHeader title="UUID 生成">
      <span className="tb-hint">版本 4 · 随机生成</span>
    </ToolHeader>
    <form className="tb-options" onSubmit={event => { event.preventDefault(); generate() }}>
      <label>数量<input type="number" min={1} max={1000} required value={count} onChange={event => setCount(event.target.value)} /></label>
      <label><input type="checkbox" checked={hyphens} onChange={event => setHyphens(event.target.checked)} />保留连字符</label>
      <label><input type="checkbox" checked={upper} onChange={event => setUpper(event.target.checked)} />大写字母</label>
      <button className="primary" type="submit"><RefreshCw size={14} />{values.length ? '重新生成' : '生成 UUID'}</button>
    </form>
    <Editor label={`生成结果 · ${values.length} 条`} value={output} error={error} file="uuid.txt" placeholder="设置数量后点击生成，最多 1,000 条" />
  </>
}
