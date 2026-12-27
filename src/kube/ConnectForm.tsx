import { invoke } from '@tauri-apps/api/core'
import { ChevronDown, FolderOpen, Plug, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { desktop, pickPath } from '../bridge'
import { errorMessage, resolvePaths, type Paths } from './model'
import type { useKube } from './useKube'
import { Automatic, VersionManager, VersionTask } from './Versions'

type Props = {
  active: boolean; project: boolean; production?: boolean; kube: ReturnType<typeof useKube>
}

const fields = [
  ['executable', 'kubectl 可执行文件', 'exe'],
  ['config', 'kubeconfig 配置文件', 'config'],
] as const

export default function ConnectForm({ active, project, production, kube }: Props) {
  const { settings, task, disconnecting, connect, configure, cancel, error, setError } = kube
  const [paths, setPaths] = useState<Paths>({ executable: settings.executable, config: settings.config })
  const [expanded, setExpanded] = useState(false)
  const [picking, setPicking] = useState(false)
  const [detected, setDetected] = useState<Paths>()
  const known = kube.connections.map(entry => entry.store.getState())
    .find(item => item.connection && item.settings.config === paths.config.trim())?.connection?.contexts
  const needsProbe = !paths.executable.trim() || !paths.config.trim()
  const probing = desktop && active && needsProbe && !detected
  const busy = !!task || disconnecting
  const locked = !desktop || !active || busy || picking

  useEffect(() => {
    if (!probing) return
    let ignore = false
    void invoke<Paths>('kube_probe').then(found => {
      if (ignore) return
      setDetected(found)
      setPaths(previous => resolvePaths(previous, found))
    }).catch(reason => {
      if (ignore) return
      setDetected({ executable: '', config: '' })
      if (!error) setError(`自动探测失败，请手动选择文件。${errorMessage(reason)}`)
    })
    return () => { ignore = true }
  }, [probing, error, setError])

  function change(field: keyof Paths, value: string) {
    configure({ [field]: value })
    setPaths(previous => ({ ...previous, [field]: value }))
  }

  async function browse(field: keyof Paths) {
    setPicking(true)
    try {
      const path = await pickPath(false)
      if (path) change(field, path)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally { setPicking(false) }
  }

  function submit() {
    if (locked || probing) return
    const resolved = resolvePaths(paths, detected)
    setPaths(resolved)
    void connect(resolved, !!settings.executable.trim())
  }

  return <form className="kube-setup stack" onSubmit={event => { event.preventDefault(); submit() }}>
    <div className="kube-intro row">
      <h2>连接到集群</h2>
      <p className="muted">选定上下文后自动查询 Pods，不会修改本机配置。</p>
    </div>
    {fields.map(([field, label, id]) => <div key={field} className="kube-path">
      <label htmlFor={`kube-${id}`}>{label}</label>
      <div className="row">
        <input className="grow mono" id={`kube-${id}`} data-testid={`kube-${id}`} value={paths[field]} title={paths[field]}
          onChange={event => change(field, event.target.value)} disabled={busy || picking}
          placeholder={detected?.[field] || (probing ? '正在探测…' : field === 'executable' && settings.automatic
            ? '留空自动探测，未找到时按需下载' : '留空自动探测，也可输入绝对路径')}
          autoComplete="off" spellCheck={false} />
        <button className="outline" type="button" disabled={locked} aria-label={`浏览${label}`}
          onClick={() => void browse(field)}><FolderOpen size={15} />浏览</button>
      </div>
    </div>)}
    <div className="kube-path">
      <label htmlFor="kube-preselect">预选上下文</label>
      {known ? <select id="kube-preselect" data-testid="kube-preselect" className="mono" value={settings.context}
        disabled={busy || picking} onChange={event => configure({ config: paths.config, context: event.target.value })}>
        <option value="">使用配置的当前上下文</option>
        {settings.context && !known.some(item => item.name === settings.context) &&
          <option value={settings.context}>{settings.context}（配置中未找到）</option>}
        {known.filter(item => item.name.trim()).map(item =>
          <option key={item.name} value={item.name}>{item.name} · {item.cluster}</option>)}
      </select> : <input id="kube-preselect" data-testid="kube-preselect" className="mono" value={settings.context}
        disabled={busy || picking || probing} placeholder="可选，留空使用配置的当前上下文" autoComplete="off" spellCheck={false}
        onChange={event => configure({ config: paths.config, context: event.target.value })} />}
    </div>
    <div className="kube-mode row">
      <label className={`kube-auto row ${production || settings.production ? 'danger' : ''}`}>
        <input type="checkbox" data-testid="kube-production" checked={!!(production || settings.production)}
          disabled={busy || picking || production} onChange={event => configure({ production: event.target.checked })} />
        标记为生产集群
      </label>
      <small className="grow">{production ? '当前项目环境为 Production，所有连接均启用生产保护。'
        : '仅影响此连接。MCP 变更需额外确认一次。'}</small>
    </div>
    <div className="kube-mode row">
      <Automatic checked={settings.automatic} disabled={busy || picking} change={automatic => configure({ automatic })} />
      <small className="grow">{settings.automatic ? '按集群版本选择，缺少时自动下载。' : '始终使用所选的 kubectl。'}</small>
      <button className="outline" type="button" data-testid="kube-versions-toggle" aria-expanded={expanded}
        aria-controls="kube-manager" disabled={busy || picking} onClick={() => setExpanded(!expanded)}>
        版本管理<ChevronDown size={14} />
      </button>
    </div>
    {expanded && <VersionManager kube={kube} active={active} locked={locked} executable={paths.executable}
      select={executable => {
        configure({ automatic: false, executable })
        setPaths(previous => ({ ...previous, executable }))
      }} />}
    {task && <VersionTask task={task} cancel={cancel} />}
    {error && <p className="kube-error danger" data-testid="kube-error" role="alert">{error}</p>}
    <div className="kube-trust row">
      <ShieldCheck size={17} />
      <p>请使用来自可信来源的 kubectl 和 kubeconfig。配置中的认证插件可能在本机执行程序，请在系统窗口核对文件路径。</p>
    </div>
    <div className="kube-submit row">
      <small className="grow" role="status">{!desktop ? '请在 Dockyard 桌面端连接集群。'
        : project ? '按项目和环境记住模式与连接设置。切换环境将断开连接。' : '独立连接仅在本次会话中保留设置。'}</small>
      <button type="submit" className="primary" data-testid="kube-connect" disabled={locked || probing}>
        <Plug size={15} />{task?.kind === 'connect' ? '连接中…' : '连接集群'}
      </button>
    </div>
  </form>
}
