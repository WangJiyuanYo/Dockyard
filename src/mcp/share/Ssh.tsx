import { ArrowUpRight, Server } from 'lucide-react'
import { endpoint } from '../../ssh/model'
import { preferTarget, useSshTarget, type SshTarget } from '../../ssh/target'
import { navigate } from '../../store'
import { publicText, type SshGrant } from './model'

const permissions = [
  { key: 'java', label: 'Java 进程', detail: '名称、PID、监听端口' },
  { key: 'paths', label: '完整路径', detail: '应用、工作目录、Java 程序' },
  { key: 'docker', label: 'Docker 容器', detail: '镜像、状态、端口、网络、Compose' },
] as const

function Address({ target, token }: { target: SshTarget; token?: string }) {
  const label = publicText(`${target.user}@${endpoint(target)}`, token)
  return <button type="button" className="share-address" title={`返回 SSH · ${label}`} onClick={() => {
    useSshTarget.setState({ requested: target.session })
    navigate('ssh')
  }}>
    <bdi className="truncate mono">{label}</bdi><ArrowUpRight />
  </button>
}

type OptionsProps = {
  target: SshTarget
  targets?: SshTarget[]
  grant?: SshGrant
  granted?: SshGrant[]
  busy: boolean
  change: (next: SshGrant) => void
}

export function SshOptions({ target, targets, grant, granted = [], busy, change }: OptionsProps) {
  const selected = grant ?? { session: target.session, java: false, paths: false, docker: false }
  const toggle = (key: keyof Omit<SshGrant, 'session'>, checked: boolean) => {
    const next = { ...selected, [key]: checked }
    if (!next.java) next.paths = false
    change(next)
  }
  return <section className="share-ssh" data-testid="share-ssh" aria-label="SSH 只读授权">
    <h3 className="row mh-wrap"><Server />SSH <Address target={target} /><small>只读 · 断开即停止共享</small></h3>
    {targets && targets.length > 1 && <label className="row share-ssh-picker">授权服务器
      <select value={targets.indexOf(target)} disabled={busy} data-testid="share-ssh-target"
        onChange={event => {
          const next = targets[Number(event.target.value)]
          if (!next) return
          preferTarget(next.session)
        }}>
        {targets.map((item, index) => <option key={item.session} value={index}>{item.user}@{endpoint(item)}
          {granted.some(grant => grant.session === item.session) ? ' · 已选' : ''}</option>)}
      </select>
      <small>已选 {granted.length} 台，可分别勾选权限</small>
    </label>}
    <div className="share-ssh-options">
      {permissions.map(({ key, label, detail }) =>
        <label className="share-option" key={key}>
          <input type="checkbox" data-testid={`share-ssh-${key}`} checked={selected[key]}
            disabled={busy || (key === 'paths' && !selected.java)} onChange={event => toggle(key, event.target.checked)} />
          <span className="grow"><strong>{label}</strong><small>{key === 'paths' && !selected.java ? '需先选择 Java 进程' : detail}</small></span>
        </label>)}
    </div>
  </section>
}

export function SshSummary({ target, grant, token, index }: { target?: SshTarget | null; grant?: SshGrant; token: string; index: number }) {
  if (!grant || target?.session !== grant.session) return null
  return <section className="share-ssh-summary" data-testid="share-ssh-summary">
    <h3 className="row mh-wrap"><Server />SSH <code>s{index + 1}</code><Address target={target} token={token} /></h3>
    <p className="muted">{permissions.filter(({ key }) => grant[key]).map(item => item.label).join('、')} · 允许只读刷新</p>
  </section>
}
