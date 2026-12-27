import { invoke } from '@tauri-apps/api/core'
import { Check, CircleStop, Download, RefreshCw, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { desktop } from '../bridge'
import type { Task } from './controller'
import { errorMessage, mergeVersions, validVersion, versionHint, type InstalledVersion } from './model'
import type { useKube } from './useKube'

const stages = {
  detect: '检测集群版本', resolve: '解析发行版本', download: '下载 kubectl', verify: '校验 kubectl', cache: '检查本地缓存',
}
const sources = { selected: '已选程序', cache: '本地缓存', download: '自动下载' }
const releases = Array.from({ length: 11 }, (_, index) => `1.${20 + index}`)

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

export function Automatic({ checked, disabled, change }: {
  checked: boolean; disabled?: boolean; change?: (automatic: boolean) => void
}) {
  return <label className="kube-auto row">
    <input type="checkbox" data-testid="kube-auto" checked={checked} disabled={disabled}
      onChange={event => change?.(event.target.checked)} />
    自动匹配 kubectl
  </label>
}

export function VersionTask({ task, cancel }: { task: Task; cancel: () => Promise<void> }) {
  const { progress, cancelling, kind } = task
  const label = progress ? stages[progress.stage] : kind === 'connect' ? '等待信任确认或连接'
    : kind === 'match' ? '检测集群版本' : '准备下载'
  const download = progress?.stage === 'download'
  const percent = download && progress.total && progress.total > 0
    ? Math.min(100, Math.floor(progress.received * 100 / progress.total)) : undefined
  return <div className="kube-progress row" data-testid="kube-version-progress">
    <div className="grow">
      <div role="status">{cancelling ? '正在取消…' : label} {progress?.version}
        {download && <> · {size(progress.received)}{percent !== undefined && <> / {size(progress.total!)} · {percent}%</>}</>}
      </div>
      <progress aria-label={label} value={percent} max={100} />
    </div>
    <button type="button" className="outline danger" data-testid="kube-cancel" disabled={cancelling}
      onClick={() => void cancel()}><CircleStop size={14} />取消</button>
  </div>
}

type Kube = ReturnType<typeof useKube>

export function VersionManager({ kube, active, locked, executable, select }: {
  kube: Kube; active: boolean; locked: boolean; executable: string; select: (path: string) => void
}) {
  const { installed, install, setError } = kube
  const [version, setVersion] = useState('')
  const [cached, setCached] = useState<InstalledVersion[]>()
  const [recent, setRecent] = useState<InstalledVersion[]>(installed ? [installed] : [])
  const [listError, setListError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const valid = validVersion(version)
  const invalid = !!version.trim() && !valid

  useEffect(() => {
    if (!desktop || !active) return
    let ignore = false
    setRecent([])
    setListError('')
    void invoke<InstalledVersion[]>('kube_versions').then(result => {
      if (!ignore) setCached(result)
    }).catch(reason => {
      if (!ignore) setListError(`无法读取已下载版本。${errorMessage(reason)}`)
    })
    return () => { ignore = true }
  }, [active, refresh])

  useEffect(() => {
    if (installed) setRecent(previous => mergeVersions([installed], previous))
  }, [installed])

  const versions = mergeVersions(recent, cached)
  return <section className="kube-manager stack" id="kube-manager" aria-label="kubectl 版本管理">
    <div className="row">
      <label htmlFor="kube-version-input">下载版本</label>
      <input id="kube-version-input" data-testid="kube-version-input" className="grow mono" list="kube-releases"
        placeholder="1.23 / v1.23.17 / stable" value={version} disabled={locked} aria-invalid={invalid}
        autoComplete="off" spellCheck={false} onChange={event => { setVersion(event.target.value); setError('') }}
        onKeyDown={event => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          if (!locked && valid) void install(version)
        }} />
      <datalist id="kube-releases">
        {releases.map(line => <option key={line} value={line} />)}
        <option value="stable" />
      </datalist>
      <button type="button" className="outline" data-testid="kube-install" disabled={locked || !valid}
        onClick={() => void install(version)}><Download size={14} />下载</button>
    </div>
    {invalid && <p className="danger" role="alert">{versionHint}</p>}
    <div className="muted">
      <p>KubeSphere 3.4.1 对应的 Kubernetes 范围为 1.20–1.26。也可匹配 1.27–1.30 及更高版本。</p>
      <p>最低下载版本为 1.20。<span className="kube-warn">旧版本可能已停止安全更新。</span></p>
    </div>
    <div className="kube-list-title row">
      <strong>已下载 ({versions.length})</strong>
      <small className="grow">点击“使用”切换至手动模式</small>
      <button type="button" className="icon" disabled={locked} aria-label="刷新已下载版本" title="刷新已下载版本"
        onClick={() => setRefresh(previous => previous + 1)}><RefreshCw /></button>
    </div>
    {installed && !listError && versions.some(item => item.version === installed.version) &&
      <p className="accent" role="status" data-testid="kube-version-ready">已校验 {installed.version}，可在下方选择使用。</p>}
    {listError && <p className="kube-error danger" role="alert">{listError}</p>}
    <ul className="kube-versions" data-testid="kube-versions">
      {versions.map(item => <li key={item.version} className="row">
        <code>{item.version}</code>
        <small>{size(item.size)}</small>
        <bdi className="mono muted grow" title={item.executable}>{item.executable}</bdi>
        {executable === item.executable && <Check className="accent" size={14} aria-label="当前选择" />}
        <button type="button" className="outline" disabled={locked} onClick={() => select(item.executable)}>使用</button>
      </li>)}
    </ul>
    {!listError && !versions.length && <span className="muted">
      {!desktop ? '请在桌面端管理 kubectl。' : cached ? '暂无已下载版本。' : '正在读取版本…'}
    </span>}
  </section>
}

export function VersionStatus({ kube, active }: { kube: Kube; active: boolean }) {
  const { settings, match, versionError, task, cancel, retry, error } = kube
  const warning = match && (match.warning || (match.compatible === false
    ? '客户端与服务端版本不兼容，请检查所选 kubectl。' : match.compatible === null ? '无法确认客户端与服务端的兼容性。' : ''))
  return <div className="kube-version-status stack">
    <div className="kube-summary row">
      <Automatic checked={settings.automatic} disabled />
      {match && <>
        <span>服务端 <code data-testid="kube-server-version" title={match.serverVersion}>{match.serverVersion || '未知'}</code></span>
        <span>客户端 <code data-testid="kube-client-version" title={match.executable}>{match.clientVersion}</code></span>
        <span data-testid="kube-version-source" title={match.executable}>{sources[match.source]}</span>
      </>}
    </div>
    {warning && <p className="kube-warn row" role="status"><TriangleAlert size={14} />{warning}</p>}
    {task?.kind === 'match' && <VersionTask task={task} cancel={cancel} />}
    {versionError && <div className="kube-match-error row">
      <div className="grow">
        <p className={`kube-error ${versionError.includes('取消') ? 'muted' : 'danger'}`} data-testid="kube-error" role="alert">{versionError}</p>
        <small>版本检测未完成，已暂停命令。可重试、切换上下文或断开连接。</small>
      </div>
      <button type="button" className="outline" data-testid="kube-version-retry" disabled={!active || !!task}
        onClick={() => void retry()}><RefreshCw size={14} />重试</button>
    </div>}
    {!match && error && <p className="kube-error danger" data-testid="kube-error" role="alert">{error}</p>}
  </div>
}
