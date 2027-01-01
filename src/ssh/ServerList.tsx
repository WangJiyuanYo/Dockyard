import { Plus, Server, Trash2 } from 'lucide-react'
import { endpoint } from './model'
import type { Ssh } from './useSsh'

const phases = { idle: '未连接', connecting: '连接中', checking: '检查中', connected: '已连接', closing: '断开中' }

export default function ServerList({ ssh }: { ssh: Ssh }) {
  const { draft, servers, temporary, phases: states, task, select, remove } = ssh
  const profiles = [...servers, ...temporary]
  const count = Object.values(states).filter(phase => phase === 'connected' || phase === 'checking').length
  return <aside className="connection-sidebar" data-testid="ssh-server-list" aria-labelledby="ssh-server-heading">
    <div className="connection-sidebar-head row">
      <div className="grow">
        <h2 id="ssh-server-heading">服务器</h2>
        <span className={count ? 'accent' : 'muted'} data-testid="ssh-count">{count} 台在线</span>
      </div>
      <button type="button" className="icon" data-testid="ssh-add" aria-label="新增服务器" title="新增服务器"
        disabled={!!task || !draft.id} onClick={() => select('')}><Plus size={16} /></button>
      <button type="button" className="icon connection-remove" data-testid="ssh-delete" aria-label="删除配置" title="删除当前服务器配置"
        disabled={!!task || !draft.id} onClick={() => void remove()}><Trash2 size={15} /></button>
    </div>
    <ul className="connection-list">
      {profiles.map(server => {
        const selected = server.id === draft.id
        const phase = Object.hasOwn(states, server.id) ? states[server.id] ?? 'idle' : 'idle'
        const online = phase === 'connected' || phase === 'checking'
        const address = `${server.user}@${endpoint(server)}`
        return <li key={server.id}>
          <button type="button" className="connection-row row" data-testid="ssh-server" value={server.id}
            aria-current={selected ? 'true' : undefined} disabled={!!task} onClick={() => select(server.id)}>
            <Server size={15} className={online ? 'accent' : 'muted'} />
            <span className="grow connection-label">
              <bdi className="truncate" title={server.name}>{server.name}</bdi>
              {address !== server.name && <bdi className="mono truncate muted" title={address}>{address}</bdi>}
              <small className={`connection-status row ${online ? 'accent' : phase === 'idle' ? 'muted' : 'star'}`}>
                {phases[phase]}{temporary.includes(server) ? ' · 临时' : ''}
              </small>
            </span>
          </button>
        </li>
      })}
    </ul>
  </aside>
}
