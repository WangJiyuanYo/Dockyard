import { memo, useState } from 'react'
import { CircleStop, Clock3, Fingerprint, RefreshCw, Share2, TriangleAlert, Unplug } from 'lucide-react'
import type { Project } from '../model'
import { openMcp } from '../store'
import ConnectForm, { Profiles } from './ConnectForm'
import InventoryPanel from './InventoryPanel'
import { endpoint } from './model'
import { CopyButton } from './Rows'
import ServerList from './ServerList'
import { useSsh, type Ssh } from './useSsh'
import '../connection-layout.css'
import './ssh.css'

type Props = { project?: Project; active: boolean }

const phases = { idle: '未连接', connecting: '连接中…', checking: '检查中…', connected: '已连接', closing: '断开中…' }

function Header({ ssh, project }: { ssh: Ssh; project?: Project }) {
  const { phase, error, statusError, inventory } = ssh.session
  const { draft } = ssh
  const production = project?.env === 'Production'
  const cancel = phase === 'connecting' || phase === 'checking'
  const online = phase === 'connected' || phase === 'checking'
  const address = `${draft.user}@${endpoint({ host: draft.host, port: Number(draft.port) })}`
  const refresh = error ? '重试检查' : '刷新'
  return <header className="ssh-header row">
    <h1>SSH</h1>
    {online ? <bdi className="ssh-host grow mono" title={address}>{address}</bdi> : <>
      <span className="ssh-caption muted">只读检查 Java 进程和 Docker 容器</span>
      <bdi className="ssh-project grow muted" title={project?.name}>{project?.name ?? '独立连接'}</bdi>
    </>}
    {project && <span className={`ssh-env row ${production ? 'danger' : 'accent'}`} title={project.name}>
      {production && <TriangleAlert size={13} />}{project.env}
    </span>}
    <span role="status" data-testid="ssh-status" className={`ssh-state row ${statusError ? 'star' : online ? 'accent' : 'muted'}`}>
      {statusError ? '状态未知' : phases[phase]}
    </span>
    {online && inventory && <button className="outline ssh-share" data-testid="ssh-share" disabled={ssh.locked}
      title="前往 MCP 共享设置" onClick={() => { ssh.prefer(); openMcp('dockyard:share') }}><Share2 size={14} />MCP 共享</button>}
    {online && <button className="outline ssh-action" data-testid="ssh-refresh" disabled={ssh.locked || cancel}
      title={refresh} aria-label={refresh} onClick={() => void ssh.refresh()}><RefreshCw size={14} /><span>{refresh}</span></button>}
    {cancel ? <button className="outline" data-testid="ssh-cancel" onClick={() => void ssh.disconnect()}>
      <CircleStop size={14} />{online ? '取消并断开' : '取消连接'}
    </button> : online && <button className="outline ssh-action" data-testid="ssh-disconnect" disabled={ssh.locked}
      title="断开连接" aria-label="断开连接" onClick={() => void ssh.disconnect()}><Unplug size={14} /><span>断开</span></button>}
  </header>
}

function Identity({ ssh }: { ssh: Ssh }) {
  const [expanded, setExpanded] = useState(false)
  const { fingerprint, checkedAt } = ssh.session
  const time = checkedAt === undefined ? null : new Date(checkedAt)
  return <div className="ssh-identity row">
    <Profiles ssh={ssh} />
    <div className={`ssh-fingerprint row ${expanded ? 'ssh-expanded' : ''}`}>
      <button data-testid="ssh-fingerprint" aria-expanded={expanded} title={`主机指纹 ${fingerprint}`}
        aria-label={expanded ? '收起主机指纹' : '查看完整主机指纹'} onClick={() => setExpanded(!expanded)}>
        <Fingerprint size={15} /><bdi className="mono">{fingerprint}</bdi>
      </button>
      <CopyButton label="主机指纹" value={fingerprint} />
    </div>
    {time && <time className="muted row" dateTime={time.toISOString()} title={`上次检查 ${time.toLocaleString('zh-CN')}`} data-testid="ssh-checked">
      <Clock3 size={13} /><span>上次检查</span>{time.toLocaleTimeString('zh-CN', { hour12: false })}
    </time>}
  </div>
}

function Messages({ ssh }: { ssh: Ssh }) {
  const { session, notice, error } = ssh
  const warnings = [session.statusError, ...(session.inventory?.warnings ?? [])].filter(Boolean)
  return <>
    {(error || session.error) && <p className="ssh-error danger" role="alert" data-testid="ssh-error">{error || session.error}</p>}
    {notice && <p className="ssh-notice accent" role="status">{notice}</p>}
    {!!warnings.length && <div className="ssh-warning row" data-testid="ssh-warning" role="status">
      <TriangleAlert size={15} /><ul>{warnings.map((value, index) => <li key={index}>{value}</li>)}</ul>
    </div>}
  </>
}

export function Panel({ project, active, ssh }: Props & { ssh: Ssh }) {
  const { phase, inventory } = ssh.session
  const online = phase === 'connected' || phase === 'checking'
  const hasServers = ssh.servers.length + ssh.temporary.length > 0
  return <section className="dy-ssh connection-page" data-testid="ssh-page" aria-label="SSH 工作区" hidden={!active}>
    <div className={`connection-layout${hasServers ? ' with-connections' : ''}`}>
      {hasServers && <ServerList ssh={ssh} />}
      <div className="ssh-content connection-content">
        <div className={`ssh-wrap stack ${online ? 'ssh-online' : ''}`}>
          <Header ssh={ssh} project={project} />
          {online ? <>
            <Identity key={ssh.draft.id} ssh={ssh} />
            <Messages ssh={ssh} />
            {inventory ? <InventoryPanel key={ssh.draft.id} active={active} data={inventory} checkedAt={ssh.session.checkedAt} /> : phase === 'checking' &&
              <p className="ssh-empty muted" role="status">正在检查 Java 进程和 Docker 容器…</p>}
          </> : active && <div className="ssh-login stack">
            <Profiles ssh={ssh} />
            <Messages ssh={ssh} />
            <ConnectForm ssh={ssh} />
          </div>}
        </div>
      </div>
    </div>
  </section>
}

export default memo(function SshWorkspace({ project, active }: Props) {
  const ssh = useSsh(project, active)
  return <Panel project={project} active={active} ssh={ssh} />
})
