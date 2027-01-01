import { Pencil, Plus, ShipWheel, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { Modal } from '../ui'
import { useKubeSession } from './session'
import { productionRisk } from './model'
import type { useKube } from './useKube'
import type { Entry } from './workspace'

type Kube = ReturnType<typeof useKube>

function ConnectionTab({ entry, selected, active, productionEnvironment, select }: {
  entry: Entry; selected: boolean; active: boolean; productionEnvironment: boolean; select: Kube['select']
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const { label, settings, connection, task, disconnecting, versionError } = useStore(entry.store)
  const verified = useKubeSession(state => state.targets.some(item => item.session === connection?.session))
  const status = disconnecting ? '断开中' : task?.kind === 'connect' ? '连接中' : task?.kind === 'match' ? '检测版本中'
    : verified ? '已连接' : versionError ? '版本待确认' : connection ? '已载入配置' : '未连接'
  const scope = [settings.context, settings.namespace].filter(Boolean).join(' / ')
  const production = productionEnvironment || settings.production || productionRisk(settings.context, settings.namespace,
    connection?.contexts.find(item => item.name === settings.context)?.cluster)
  useEffect(() => {
    if (active && selected) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, selected])
  return <button type="button" className="connection-row row" role="tab" id={`kube-tab-${entry.id}`} ref={ref} data-testid="kube-tab"
    aria-selected={selected} aria-controls="kube-current" tabIndex={selected ? 0 : -1} onClick={() => select(entry.id)}
    title={[label, scope, production && '生产集群', status].filter(Boolean).join(' · ')}>
    <ShipWheel size={15} className={verified ? 'accent' : 'muted'} />
    <span className="grow connection-label">
      <bdi className="truncate">{label}</bdi>
      {scope && <bdi className="mono truncate muted">{scope}</bdi>}
      <small className={`connection-status row ${verified ? 'accent' : disconnecting || task || versionError ? 'star' : 'muted'}`}>
        {status}{production && <span className="danger">· 生产</span>}
      </small>
    </span>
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

export default function Connections({ kube, active, productionEnvironment = false }: {
  kube: Kube; active: boolean; productionEnvironment?: boolean
}) {
  const { connections, selected, connection, select, add } = kube
  const targets = useKubeSession(state => state.targets)
  const count = connections.filter(entry => targets.some(target => target.session === entry.store.getState().connection?.session)).length
  const [dialog, setDialog] = useState<'rename' | 'remove'>()
  useEffect(() => { if (!active) setDialog(undefined) }, [active])

  return <aside className="connection-sidebar" data-testid="kube-connection-list" aria-labelledby="kube-connections-heading">
    <div className="connection-sidebar-head row">
      <div className="grow">
        <h2 id="kube-connections-heading">集群连接</h2>
        <span className={count ? 'accent' : 'muted'} data-testid="kube-connection-count">{count} 个在线</span>
      </div>
      <button type="button" className="icon" data-testid="kube-add" aria-label="添加连接" title="添加连接" onClick={() => add()}>
        <Plus size={16} />
      </button>
      <button type="button" className="icon" data-testid="kube-rename" aria-label="重命名连接" title="重命名连接"
        onClick={() => setDialog('rename')}><Pencil size={15} /></button>
      <button type="button" className="icon connection-remove" data-testid="kube-remove" aria-label="移除连接" title="移除当前连接"
        onClick={() => setDialog('remove')}><Trash2 size={15} /></button>
    </div>
    <div className="connection-list" role="tablist" aria-label="集群连接" aria-orientation="vertical" onKeyDown={event => {
      const index = connections.indexOf(selected)
      const count = connections.length
      const next = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? (index + count - 1) % count
        : event.key === 'ArrowDown' || event.key === 'ArrowRight' ? (index + 1) % count
          : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : -1
      if (next < 0) return
      event.preventDefault()
      select(connections[next].id)
      event.currentTarget.querySelectorAll('button')[next].focus()
    }}>
      {connections.map(entry => <ConnectionTab key={entry.id} entry={entry} selected={entry === selected}
        active={active} productionEnvironment={productionEnvironment} select={select} />)}
    </div>
    {connection && <div className="kube-open-context"><select value="" data-testid="kube-open-context" aria-label="从此配置新开连接"
        onChange={event => add(event.target.value)}>
        <option value="" disabled>从此配置新开…</option>
        {connection.contexts.filter(item => item.name.trim()).map(item =>
          <option key={item.name} value={item.name}>{item.name} · {item.cluster}</option>)}
      </select></div>}
    {active && dialog && <ConnectionDialog kube={kube} remove={dialog === 'remove'} close={() => setDialog(undefined)} />}
  </aside>
}
