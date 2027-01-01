import { useEffect, useState } from 'react'
import {
  ArrowUpRight, Boxes, Braces, CircleStop, Copy, History, KeyRound, Link2, LoaderCircle, Network, Play, PlugZap,
  Search, Server, ShieldCheck, Wrench,
} from 'lucide-react'
import { copy } from '../../bridge'
import { navigate } from '../../store'
import { HttpOptions, HttpSummary } from './Http'
import { KubeOptions, KubeSummary } from './Kube'
import { SshOptions, SshSummary } from './Ssh'
import {
  choiceKey, clientConfig, initialDraft, maxSharePort, maxUpstreamTools, minSharePort, prepareShare, publicText,
  retainVerified, searchChoices, type Draft, type ShareProps,
} from './model'
import './share.css'

function ShareError({ message }: { message: string }) {
  return message ? <p role="alert" data-testid="share-error">{message}</p> : null
}

type ScopeProps = {
  testId: string
  label: string
  name: string
  source?: string
  children: string
  checked: boolean
  disabled: boolean
  change: (checked: boolean) => void
}

function Scope({ testId, label, name, source, children, checked, disabled, change }: ScopeProps) {
  return <label className="share-option">
    <input type="checkbox" data-testid={testId} disabled={disabled} checked={checked}
      onChange={event => change(event.target.checked)} />
    <span className="grow">
      <span className="row mh-wrap"><strong>{label}</strong><code>{name}</code></span>
      {source && <span className="share-source">{source}</span>}
      <small>{children}</small>
    </span>
  </label>
}

function Connections({ ssh, kube, busy, choices, openServices }: ShareProps) {
  if (ssh && kube.length && choices.length) return null
  return <div className="share-connections row mh-wrap">
    {!choices.length && openServices && <button type="button" disabled={busy} onClick={openServices}>
      <PlugZap />连接 MCP 服务<ArrowUpRight /></button>}
    {!ssh && <button type="button" data-testid="share-open-ssh" disabled={busy} onClick={() => navigate('ssh')}>
      <Server />连接 SSH 服务器<ArrowUpRight /></button>}
    {!kube.length && <button type="button" data-testid="share-open-kube" disabled={busy} onClick={() => navigate('kube')}>
      <Network />连接 Kubernetes 集群<ArrowUpRight /></button>}
  </div>
}

export function Setup(props: ShareProps & { agent?: string; cancel?: () => void }) {
  const { project, env, kube, ssh, choices, busy, start, agent, cancel } = props
  const [draft, setDraft] = useState(() => initialDraft(agent ? '' : project, ssh))
  const [query, setQuery] = useState('')
  const change = (patch: Partial<Draft>) => setDraft(previous => ({ ...previous, ...patch }))
  useEffect(() => setDraft(previous => retainVerified(previous, kube)), [kube])
  const { workspace, grants, selected, tools, count, invalidPort, error, options } = prepareShare(
    agent ? { ...draft, ports: false, workspace: false, port: '0' } : draft, props,
  )
  const atLimit = tools.length >= maxUpstreamTools
  const visible = searchChoices(choices, query)
  const toggle = (key: string, checked: boolean) => {
    const selected = new Set(tools.map(choiceKey))
    if (checked) selected.add(key)
    else selected.delete(key)
    change({ tools: selected })
  }

  return <>
    <header className="share-bar row mh-wrap">
      <div className="share-status" role="status">
        <div className="row mh-wrap">
          <h2 className="row">{agent ? '选择工具' : <><span className="mh-dot" />共享未开启</>}</h2>
          <small>{agent || <>仅限本机 <code>127.0.0.1</code></>}</small>
        </div>
        <small>{count ? `已选 ${count} 个工具 · 开启前需确认` : '选择要共享的内容'}</small>
      </div>
      {!agent && <div className="share-listen">
        <label className="row">监听端口
          <input type="number" inputMode="numeric" min={0} max={maxSharePort} step={1} autoComplete="off"
            data-testid="share-port" aria-describedby="share-port-hint" aria-invalid={invalidPort} value={draft.port} disabled={busy}
            onChange={event => change({ port: event.target.value })} />
        </label>
        <small id="share-port-hint">{minSharePort}–{maxSharePort} · 0 自动分配</small>
      </div>}
      {cancel && <button type="button" disabled={busy} onClick={cancel}>取消</button>}
      <button type="button" className="primary" data-testid={agent ? 'agent-grant-save' : 'share-start'} disabled={busy || !options}
        onClick={() => options && start(options)}>
        {busy ? <LoaderCircle className="mh-spin" /> : <Play />}{agent ? '授权所选工具' : '开启共享'}
      </button>
    </header>
    <ShareError message={error || publicText(props.error)} />
    {ssh && <SshOptions target={ssh} targets={props.sshTargets} grant={draft.ssh.get(ssh.session)} granted={selected}
      busy={busy} change={grant => change({ ssh: new Map(draft.ssh).set(grant.session, grant) })} />}
    <KubeOptions targets={kube} selected={draft.kube} grants={grants} busy={busy} change={kube => change({ kube })} />
    {props.httpChoices && <HttpOptions choices={props.httpChoices} selected={draft.http} busy={busy} change={http => change({ http })} />}
    <div className="share-columns">
      {!agent && <section>
        <h3 className="row"><Boxes />本机信息<small>只读</small></h3>
        <Scope testId="share-workspace" label="项目摘要" name="dockyard_workspace"
          source={project.trim() ? [project, env].filter(Boolean).join(' · ') : '选择项目后可用'}
          disabled={busy || !project.trim()} checked={workspace} change={workspace => change({ workspace })}>
          技术栈、Git 分支、提交和改动数量
        </Scope>
        <Scope testId="share-ports" label="本机端口" name="dockyard_port"
          disabled={busy} checked={draft.ports} change={ports => change({ ports })}>
          按端口查询协议、地址、PID 和进程名
        </Scope>
      </section>}
      {choices.length ? <section data-testid="share-tools">
        <h3 className="row mh-wrap"><Wrench />上游工具<small>已选 {tools.length} / {choices.length} · 最多 {maxUpstreamTools} 个</small></h3>
        <p className="muted">每次调用都需在系统窗口确认。</p>
        {atLimit && choices.length > tools.length &&
          <p className="mh-warning" role="status">已达上限，请先取消勾选再添加其他工具。</p>}
        <label className="mh-search row"><Search />
          <input type="search" aria-label="搜索上游工具" placeholder="搜索工具、服务或描述" value={query}
            autoComplete="off" disabled={busy} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="share-list">
          {visible.map(choice => {
            const key = choiceKey(choice)
            const checked = draft.tools.has(key)
            return <label className="share-option" key={key}>
              <input type="checkbox" disabled={busy || (atLimit && !checked)} checked={checked}
                onChange={event => toggle(key, event.target.checked)} />
              <span className="grow">
                <span className="row mh-wrap"><code>{choice.name}</code><small>{choice.server}</small></span>
                {choice.description && <small>{publicText(choice.description)}</small>}
              </span>
            </label>
          })}
          {!visible.length && <p className="mh-empty muted">没有匹配的工具</p>}
        </div>
      </section> : <section className="share-more">
        <h3 className="row"><Wrench />更多工具</h3>
        <p className="muted">连接后可选择要共享的内容。</p>
        <Connections {...props} />
      </section>}
    </div>
    {!!choices.length && <Connections {...props} />}
  </>
}

type RunningProps = Pick<ShareProps, 'kube' | 'ssh' | 'sshTargets' | 'busy' | 'error' | 'stop'> & { published: NonNullable<ShareProps['published']> }

function Running({ published, kube, ssh, sshTargets, busy, error, stop }: RunningProps) {
  const { token, calls } = published
  const tools = [...new Set(published.tools)]
  const url = publicText(published.url, token)
  return <>
    <header className="share-bar share-running row mh-wrap">
      <div className="share-status" role="status">
        <h2 className="row"><span className="mh-dot ready" />共享运行中</h2>
        <small>仅限本机 · HTTP</small>
      </div>
      <code data-testid="share-url">{url}</code>
      <button type="button" className="outline" data-testid="share-copy-url" disabled={busy}
        onClick={() => copy(url)}><Link2 />复制 URL</button>
      <button type="button" className="outline danger" data-testid="share-stop" disabled={busy} onClick={() => stop()}>
        {busy ? <LoaderCircle className="mh-spin" /> : <CircleStop />}停止共享
      </button>
    </header>
    <ShareError message={publicText(error, token)} />
    <div className="share-columns">
      <section>
        {published.ssh && [published.ssh, ...published.ssh_servers ?? []].map((grant, index) =>
          <SshSummary key={grant.session} target={sshTargets?.find(target => target.session === grant.session) ?? ssh}
            grant={grant} token={token} index={index} />)}
        <div className="share-client row mh-wrap">
          <h3 className="row"><Braces />客户端配置</h3>
          <button type="button" className="primary" data-testid="share-copy-config" disabled={busy}
            onClick={() => copy(clientConfig(url, token))}><Copy />复制配置</button>
          <button type="button" className="outline" data-testid="share-copy-token" disabled={busy}
            onClick={() => copy(token)}><KeyRound />复制 Token</button>
        </div>
        <p className="muted">复制的配置包含完整 Token，仅交给可信客户端。</p>
        <details className="share-preview">
          <summary>预览 JSON 配置（已隐藏 Token）</summary>
          <pre>{clientConfig(url)}</pre>
        </details>
        <KubeSummary targets={kube} grants={published.kube} token={token} />
        {published.http && <HttpSummary grants={published.http} token={token} />}
      </section>
      <section>
        <h3 className="row"><Wrench />已共享工具<small>{tools.length}</small></h3>
        <div className="share-names row mh-wrap">
          {tools.map(name => <code className="mh-tag" key={name}>{publicText(name, token)}</code>)}
        </div>
        <h3 className="row"><History />会话调用记录<small>{calls.length}</small></h3>
        <ol className="share-list" data-testid="share-calls">
          {[...calls].sort((left, right) => right.time - left.time).map((call, index) =>
            <li className="share-call" key={`${call.time}-${index}`}>
              <time>{new Date(call.time).toLocaleTimeString('zh-CN', { hour12: false })}</time>
              <div className="share-method">
                <code>{publicText(call.tool, token)}</code>
                {(call.target || call.namespace) && <small>{[
                  call.target && `目标 ${publicText(call.target, token)}`,
                  call.namespace && `命名空间 ${publicText(call.namespace, token)}`,
                ].filter(Boolean).join(' · ')}</small>}
              </div>
              <span className={call.ok ? 'mh-good' : 'mh-error'}>{call.ok ? '成功' : '失败'}</span>
              <span>{call.durationMs} ms</span>
            </li>)}
          {!calls.length && <li className="mh-empty muted">本次会话暂无调用记录</li>}
        </ol>
      </section>
    </div>
  </>
}

export default function Share(props: ShareProps) {
  const { published, project, env, busy, error, stop } = props
  return <section className="mh-share" data-testid="share-page" aria-label="对外共享" aria-busy={busy}>
    <div className="share-content">
      {published ? <Running published={published} kube={props.kube} ssh={props.ssh} sshTargets={props.sshTargets} busy={busy} error={error} stop={stop} />
        : <Setup key={JSON.stringify([project, env, !!props.ssh])} {...props} />}
      <div className="share-notice row"><ShieldCheck />
        <small>令牌仅限本次共享。切换项目或环境、停止共享或退出后失效。请勿明文保存。</small>
      </div>
    </div>
  </section>
}
