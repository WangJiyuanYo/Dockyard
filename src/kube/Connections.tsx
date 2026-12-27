import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { Modal } from '../ui'
import { useKubeSession } from './session'
import { productionRisk } from './model'
import type { useKube } from './useKube'
import type { Entry } from './workspace'

type Kube = ReturnType<typeof useKube>

function ConnectionTab({ entry, selected, select }: { entry: Entry; selected: boolean; select: Kube['select'] }) {
  const ref = useRef<HTMLButtonElement>(null)
  const { label, settings, connection, task } = useStore(entry.store)
  const verified = useKubeSession(state => state.targets.some(item => item.session === connection?.session))
  const status = task ? '进行中' : verified ? '已连接' : connection ? '已载入配置' : '未连接'
  const production = settings.production || productionRisk(settings.context, settings.namespace,
    connection?.contexts.find(item => item.name === settings.context)?.cluster)
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  return <button type="button" role="tab" id={`kube-tab-${entry.id}`} ref={ref} data-testid="kube-tab"
    aria-selected={selected} aria-controls="kube-current" tabIndex={selected ? 0 : -1} onClick={() => select(entry.id)}
    title={[label, settings.context, production && '生产集群', status].filter(Boolean).join(' · ')}>
    <span aria-label={status} className={`kube-dot ${production ? 'danger' : task ? 'kube-warn' : verified ? 'accent' : 'muted'}`} />
    <span>{label}{settings.context && <bdi> · {settings.context}</bdi>}</span>
  </button>
}

function ConnectionDialog({ kube, remove, close }: { kube: Kube; remove: boolean; close: () => void }) {
  const [label, setLabel] = useState(kube.label)
  const [error, setError] = useState('')
  return <Modal title={remove ? '移除连接' : '重命名连接'} close={close}>
    <form className="kube-dialog stack" onSubmit={event => {
      event.preventDefault()
      if (remove) kube.remove()
      else {
        const warning = kube.rename(label)
        if (warning) return setError(warning)
      }
      close()
    }}>
      {remove ? <p className="kube-destination">移除「{kube.label}」会断开该连接并删除已保存的设置。其他连接保持在线。如果该目标已授权给 MCP，本次共享将停止。</p>
        : <label>连接名称
          <input autoFocus required maxLength={48} value={label} data-testid="kube-label" autoComplete="off"
            onChange={event => { setLabel(event.target.value); setError('') }} />
        </label>}
      {error && <p className="danger" role="alert">{error}</p>}
      <div className="row">
        <button type="button" onClick={close}>取消</button><span className="grow" />
        {remove ? <button type="submit" className="outline danger" data-testid="kube-remove-confirm">确认移除</button>
          : <button type="submit" className="primary" data-testid="kube-rename-save" disabled={!label.trim()}>保存</button>}
      </div>
    </form>
  </Modal>
}

export default function Connections({ kube, active }: { kube: Kube; active: boolean }) {
  const { connections, selected, connection, select, add } = kube
  const [dialog, setDialog] = useState<'rename' | 'remove'>()
  useEffect(() => { if (!active) setDialog(undefined) }, [active])

  return <div className="kube-connections row">
    <div className="kube-tabs row grow" role="tablist" aria-label="集群连接" onKeyDown={event => {
      const index = connections.indexOf(selected)
      const count = connections.length
      const next = event.key === 'ArrowLeft' ? (index + count - 1) % count
        : event.key === 'ArrowRight' ? (index + 1) % count : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : -1
      if (next < 0) return
      event.preventDefault()
      select(connections[next].id)
      event.currentTarget.querySelectorAll('button')[next].focus()
    }}>
      {connections.map(entry => <ConnectionTab key={entry.id} entry={entry} selected={entry === selected} select={select} />)}
    </div>
    <div className="kube-tab-actions row">
      <button type="button" className="icon" data-testid="kube-rename" aria-label="重命名连接" title="重命名连接"
        onClick={() => setDialog('rename')}><Pencil /></button>
      <button type="button" className="icon kube-remove" data-testid="kube-remove" aria-label="移除连接" title="移除连接"
        onClick={() => setDialog('remove')}><Trash2 /></button>
      {connection && <select value="" data-testid="kube-open-context" aria-label="从此配置新开连接"
        onChange={event => add(event.target.value)}>
        <option value="" disabled>从此配置新开…</option>
        {connection.contexts.filter(item => item.name.trim()).map(item =>
          <option key={item.name} value={item.name}>{item.name} · {item.cluster}</option>)}
      </select>}
      <button type="button" className="outline" data-testid="kube-add" onClick={() => add()}>
        <Plus size={14} />添加连接
      </button>
    </div>
    {active && dialog && <ConnectionDialog kube={kube} remove={dialog === 'remove'} close={() => setDialog(undefined)} />}
  </div>
}
