import { Network } from 'lucide-react'
import type { KubeTarget } from '../../kube/session'
import { productionRisk } from '../../kube/model'
import {
  kubeKey, kubePermissions, kubeTools, publicText, toggleKube, type Draft, type KubeGrant,
} from './model'

function TargetDetails({ target, token }: { target: KubeTarget | KubeGrant; token?: string }) {
  const details = 'cluster' in target ? target : undefined
  const production = productionRisk(details?.environment, details?.cluster, target.context, target.namespace)
  return <>
    <span>上下文 {publicText(target.context, token)}{details && ` · 集群 ${publicText(details.cluster, token)}`}</span>
    <span>命名空间 {publicText(target.namespace, token)}
      {details && <> · 环境 <span className={production ? 'danger' : ''}>{publicText(details.environment || '未指定', token)}
        {production && details.environment !== 'Production' && ' · 生产保护'}</span>
        {` · kubectl ${publicText(details.clientVersion || '未知', token)} · 服务端 ${publicText(details.serverVersion || '未知', token)}`}</>}
    </span>
  </>
}

function TargetHint({ grants }: { grants: KubeGrant[] }) {
  if (!grants.length) return null
  if (grants.length > 1) return <p className="muted">
    用 <code>dockyard_kube_targets</code> 查看目标，操作时须显式指定 <code>target</code>（如 <code>k1</code>）。
  </p>
  return <p className="muted">
    单目标调用 <code>dockyard_kube_get</code> 可省略 <code>target</code>。
    {grants[0].changes && <>重启和扩缩容仍须指定 <code>target</code> 为 <code>k1</code>。</>}
  </p>
}

type KubeOptionsProps = {
  targets: KubeTarget[]
  selected: Draft['kube']
  grants: KubeGrant[]
  busy: boolean
  change: (next: Draft['kube']) => void
}

export function KubeOptions({ targets, selected, grants, busy, change }: KubeOptionsProps) {
  if (!targets.length) return null
  const tools = kubeTools(grants)
  return <div className="share-kube">
    <h3 className="row mh-wrap"><Network />Kubernetes<small>已选 {grants.length} / {targets.length} 个目标</small></h3>
    <p className="muted">基础权限仅列出已授权目标及其命名空间内的 Pods、Deployments 和 Services。诊断结果可能含敏感信息。</p>
    <TargetHint grants={grants} />
    <div className="share-kube-list share-kube-options">
      {targets.map((target, index) => {
        const key = kubeKey(target)
        const permissions = selected.get(key)
        const suffix = index ? `-${index}` : ''
        const label = publicText(target.label)
        return <div className="share-target" role="group" aria-label={label} key={key}>
          <label className="share-option">
            <input type="checkbox" data-testid={`share-kube${suffix}`} disabled={busy} checked={!!permissions}
              onChange={event => change(toggleKube(selected, key, event.target.checked))} />
            <span className="grow share-target-info">
              <strong>{label}</strong>
              <TargetDetails target={target} />
            </span>
          </label>
          <div className="share-permissions">
            {kubePermissions.map(permission => <label className="share-option" key={permission.key}
              title={permission.tools.join(' · ')}>
              <input type="checkbox" data-testid={`share-kube-${permission.key}${suffix}`}
                disabled={busy || !permissions} checked={!!permissions?.[permission.key]}
                onChange={event => change(toggleKube(selected, key, event.target.checked, permission.key))} />
              <span className="grow"><strong>{permission.label}</strong> · {permission.detail}</span>
            </label>)}
          </div>
        </div>
      })}
    </div>
    {!!tools.length && <details>
      <summary>已选 {tools.length} 个 Kubernetes 工具</summary>
      <div className="share-names row mh-wrap">
        {tools.map(name => <code className="mh-tag" key={name}>{name}</code>)}
      </div>
    </details>}
  </div>
}

export function KubeSummary({ targets, grants, token }: { targets: KubeTarget[]; grants: KubeGrant[]; token: string }) {
  if (!grants.length) return null
  return <div className="share-kube" data-testid="share-kube-summary">
    <h3 className="row mh-wrap"><Network />Kubernetes 授权<small>{grants.length} 个目标</small></h3>
    <TargetHint grants={grants} />
    <p className="muted">切换标签可保持共享。断开已授权连接、更换其上下文或命名空间将停止本次共享。</p>
    <div className="share-kube-list">
      {grants.map((grant, index) => {
        const key = kubeKey(grant)
        const target = targets.find(item => kubeKey(item) === key)
        return <div className="share-target share-target-info" key={key}>
          <strong><code>k{index + 1}</code> · {publicText(grant.label, token)}</strong>
          <TargetDetails target={target ?? grant} token={token} />
          <div className="row mh-wrap">
            <span className="mh-tag">基础查询</span>
            {kubePermissions.filter(({ key }) => grant[key]).map(({ key, label, detail }) =>
              <span className="mh-tag" key={key} title={detail}>{label}</span>)}
          </div>
        </div>
      })}
    </div>
  </div>
}
