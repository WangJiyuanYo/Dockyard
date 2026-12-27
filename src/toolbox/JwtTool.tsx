import { useContext, useEffect, useRef, useState } from 'react'
import { Eraser, Eye, EyeOff, LockKeyhole, ShieldAlert } from 'lucide-react'
import { decodeJwt, JwtInputError, jwtStatus } from './jwt'
import { Problem, ToolHeader } from './ui'
import { useField, WorkspaceContext } from './workspace'

type Decoded = ReturnType<typeof decodeJwt>
const claims = [['exp', '过期时间'], ['nbf', '生效时间'], ['iat', '签发时间']] as const
const local = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hour12: false })

function JwtStatus({ times }: { times: Decoded['times'] }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: number | undefined
    function tick() {
      const current = Date.now()
      setNow(current)
      if (Object.values(times).some(time => time != null && time * 1000 > current)) {
        timer = window.setTimeout(tick, 1000)
      }
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [times])
  const status = jwtStatus(times, now / 1000)
  return <strong data-testid="jwt-status" data-state={status.state}>{status.text}</strong>
}

function JwtTimes({ times, utc, setUtc }: {
  times: Decoded['times']; utc: boolean; setUtc: (value: boolean) => void
}) {
  return <section className="tb-jwt-times" aria-label="时间声明">
    <div className="tb-jwt-summary">
      <JwtStatus times={times} />
      <span className="tb-hint">按本机时钟判断</span>
      <div className="tb-switch">
        <button aria-pressed={!utc} onClick={() => setUtc(false)}>本地时间</button>
        <button aria-pressed={utc} onClick={() => setUtc(true)}>UTC</button>
      </div>
    </div>
    <div className="tb-jwt-claims">
      {claims.map(([name, label]) => {
        const seconds = times[name]
        const date = seconds == null ? null : new Date(seconds * 1000)
        return <div key={name} data-claim={name}>
          <span><code>{name}</code>{label}</span>
          {date ? <>
            <time dateTime={date.toISOString()}>{utc ? date.toISOString().replace('T', ' ') : local.format(date)}</time>
            <small>{seconds} 秒</small>
          </> : seconds === null ? <span className="tb-minus">应为有效的 Unix 秒数</span> : <span>未提供</span>}
        </div>
      })}
    </div>
  </section>
}

export function JwtDetails({ data }: { data: Decoded }) {
  const { visible } = useContext(WorkspaceContext)
  const [utc, setUtc] = useState(false)
  if (!visible) return null
  return <>
    <JwtTimes times={data.times} utc={utc} setUtc={setUtc} />
    <div className="tb-pair tb-jwt-pair">
      {(['header', 'payload'] as const).map(part => {
        const label = part === 'header' ? '头部' : '载荷'
        return <div className="tb-editor" key={part}>
          <div className="tb-caption"><strong>{label}</strong><span className="tb-hint">{part === 'header' ? 'Header' : 'Payload'}</span></div>
          <pre tabIndex={0} aria-label={`JWT ${label}`} data-testid={`jwt-${part}`}>{data[part]}</pre>
        </div>
      })}
    </div>
  </>
}

export function JwtTool() {
  const { visible } = useContext(WorkspaceContext)
  const input = useRef<HTMLInputElement>(null)
  const [result, setResult] = useField<Decoded | string | null>(null)
  const [reveal, setReveal] = useState(false)
  const shown = visible && reveal
  const data = typeof result === 'string' ? null : result
  useEffect(() => {
    if (!visible) setReveal(false)
    if (!visible || !reveal) return
    const hide = () => setReveal(false)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') hide() }
    window.addEventListener('blur', hide)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('blur', hide)
      window.removeEventListener('keydown', onKey)
    }
  }, [visible, reveal])

  function inspect(value: string) {
    setReveal(false)
    try {
      setResult(value ? decodeJwt(value) : null)
    } catch (error) {
      setResult(error instanceof JwtInputError ? error.message : '无法解码 JWT')
    }
  }

  return <>
    <ToolHeader title="JWT 内容查看">
      <span className="tb-jwt-warning"><ShieldAlert size={15} />{data?.emptySignature && '签名段为空 · '}仅解码，未验签</span>
    </ToolHeader>
    <div className="tb-jwt-source">
      <div className="tb-jwt-input">
        <input ref={input} type={shown ? 'text' : 'password'} className="mono" data-testid="jwt-input" aria-label="JWT 令牌"
          placeholder="粘贴 JWT，可带 Bearer 前缀" spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off"
          onChange={event => inspect(event.currentTarget.value)}
          onCopy={event => event.preventDefault()} onCut={event => event.preventDefault()} onDragStart={event => event.preventDefault()} />
        <button className="outline" data-testid="jwt-toggle" aria-pressed={shown} disabled={!result}
          onClick={() => setReveal(!shown)}>{shown ? <EyeOff size={15} /> : <Eye size={15} />}{shown ? '隐藏原文' : '显示原文'}</button>
        <button aria-label="清空 JWT" data-testid="jwt-clear" disabled={!result} onClick={() => {
          if (input.current) input.current.value = ''
          inspect('')
          input.current?.focus()
        }}><Eraser size={15} />清空</button>
      </div>
      <div className="tb-hint"><LockKeyhole size={13} />仅在本机处理，不保存、不外发。请勿依据解码内容判断身份或权限。</div>
    </div>
    {typeof result === 'string' && <Problem message={result} />}
    {!result && <div className="tb-empty tb-jwt-empty">
      <span>粘贴后查看头部、载荷和时间声明</span>
      <small>支持三段式 JWT，原文默认隐藏</small>
    </div>}
    {data && <JwtDetails data={data} />}
  </>
}
