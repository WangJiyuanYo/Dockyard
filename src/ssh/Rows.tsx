import { useState, type ReactNode } from 'react'
import { ChevronRight, Copy } from 'lucide-react'
import { copy } from '../bridge'
import type { Kind } from './inventory'
import type { Container, JavaProcess } from './model'

type Field = [string, string]

export function CopyButton({ label, value }: { label: string; value: string }) {
  return <button className="icon" title={`复制${label}`} aria-label={`复制${label}`} data-testid="ssh-copy"
    onClick={() => void copy(value)}><Copy /></button>
}

function Pair({ primary, secondary, tone, path }: { primary: string; secondary: string; tone?: string; path?: boolean }) {
  const slash = path ? secondary.lastIndexOf('/') : -1
  return <span className="ssh-pair">
    <bdi title={primary} className={tone}>{primary || '—'}</bdi>
    {slash > 0 ? <bdi className="ssh-path mono muted" title={secondary}>
      <span>{secondary.slice(0, slash)}</span><span>{secondary.slice(slash)}</span>
    </bdi> : <bdi className="mono muted" title={secondary}>{secondary || '—'}</bdi>}
  </span>
}

function RecordRow({ kind, fields, quickCopy, children }: {
  kind: Kind; fields: Field[]; quickCopy?: Field; children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const details = fields.filter(([, value]) => value)
  const [label, text] = quickCopy ?? [
    kind === 'java' ? '进程信息' : '容器信息',
    details.map(([name, value]) => `${name}：${value}`).join('\n'),
  ]
  return <li className="ssh-record" data-testid={`ssh-${kind}-row`}>
    <div className="ssh-line row">
      <button className="ssh-columns grow" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className="muted" />{children}
      </button>
      <CopyButton label={label} value={text} />
    </div>
    {open && <dl className="ssh-detail">
      {details.map(([name, value]) => <div key={name} className={value.length > 36 || name === '端口映射' ? 'ssh-long' : undefined}>
        <dt>{name}</dt>
        <dd className="row"><bdi className="mono">{value}</bdi><CopyButton label={name} value={value} /></dd>
      </div>)}
    </dl>}
  </li>
}

export function JavaRow({ item }: { item: JavaProcess }) {
  const ports = item.ports.join(', ')
  const paths: Field[] = [['启动路径', item.path], ['工作目录', item.cwd], ['可执行文件', item.executable]]
  const fields: Field[] = [
    ['进程名称', item.name], ['PID', String(item.pid)], ...paths, ['监听端口', ports],
  ]
  const path = paths.find(([, value]) => value)
  return <RecordRow kind="java" fields={fields} quickCopy={path}>
    <Pair primary={item.name} secondary={path?.[1] ?? ''} path />
    <code>{item.pid}</code>
    <code className="accent" title={ports}>{ports || '—'}</code>
  </RecordRow>
}

export function DockerRow({ item }: { item: Container }) {
  const fields: Field[] = [
    ['容器名称', item.name], ['容器 ID', item.id], ['镜像', item.image], ['状态', item.state],
    ['状态详情', item.status], ['端口映射', item.ports], ['网络', item.networks],
    ['Compose 项目', item.project], ['Compose 服务', item.service],
  ]
  const state = item.state.toLowerCase()
  const tone = state === 'running' ? 'accent' : state === 'dead' ? 'danger' : state === 'restarting' ? 'star' : 'muted'
  return <RecordRow kind="docker" fields={fields}>
    <Pair primary={item.name || item.id} secondary={item.image} path />
    <Pair primary={item.state} secondary={item.status} tone={tone} />
    <Pair primary={item.ports} secondary={item.networks} />
    <Pair primary={item.service} secondary={item.project} />
  </RecordRow>
}
