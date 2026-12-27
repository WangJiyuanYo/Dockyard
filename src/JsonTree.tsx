import { useState } from 'react'

export function JsonTree({ value, label = 'root', depth = 0 }: { value: unknown; label?: string; depth?: number }) {
  const [open, toggle] = useState(depth === 0)
  const [limit, more] = useState(60)
  if (value === null || typeof value !== 'object') {
    const text = String(JSON.stringify(value))
    return <div className="mono dy-leaf"><span className="muted">{label}</span> · {text.length > 2000 ? `${text.slice(0, 2000)}…` : text}</div>
  }
  const keys = Object.keys(value)
  return <details open={open} onToggle={event => toggle(event.currentTarget.open)}>
    <summary className="mono">{label} <small>{Array.isArray(value) ? `[${keys.length}]` : `{${keys.length}}`}</small></summary>
    {open && <div className="dy-subtree">
      {keys.slice(0, limit).map(key => <JsonTree key={key} label={key} depth={depth + 1} value={(value as Record<string, unknown>)[key]} />)}
      {keys.length > limit && <button onClick={() => more(limit + 60)}>展开更多</button>}
    </div>}
  </details>
}
