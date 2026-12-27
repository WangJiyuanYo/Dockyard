import { CircleArrowUp, Download, RefreshCw, RotateCw } from 'lucide-react'
import { desktop } from './bridge'
import { formatDate } from './model'
import { set, useStore } from './store'
import { Heading } from './ui'
import { automaticBuild, checkUpdates, downloadUpdate, installUpdate, saveUpdatePreferences, toggleSkip, useUpdater, type UpdatePhase } from './updater'

const versionLabel = (version: string) => /^v/i.test(version) ? version : `v${version}`
const errorTitles = { check: '检查失败', download: '下载失败', cancel: '取消失败', install: '未能安装' }
const staged = (phase: UpdatePhase) => phase === 'downloaded' || phase === 'installing' || phase === 'restarting'
const transferring = (phase: UpdatePhase) => phase === 'downloading' || phase === 'cancelling'

export function UpdateAvailable() {
  const phase = useUpdater(state => state.phase)
  const release = useUpdater(state => state.release)
  const skipped = useStore(state => state.data.updates?.skippedVersion)
  if (!release || (release.version === skipped && !staged(phase) && !transferring(phase))) return null
  const title = staged(phase) ? '待安装' : transferring(phase) ? '下载中' : '发现新版'
  const open = () => {
    set({ page: 'settings', panel: null, modal: null, highlight: '' })
    requestAnimationFrame(() => {
      const panel = document.getElementById('dy-updates')
      panel?.focus({ preventScroll: true })
      panel?.scrollIntoView({ block: 'nearest' })
    })
  }
  return <button data-testid="update-available" className="dy-update-available accent" onClick={open}
    title={`${title} ${versionLabel(release.version)} · 查看应用更新`}>
    <CircleArrowUp />{title}<span className="truncate">{versionLabel(release.version)}</span>
  </button>
}

function bytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function DownloadProgress() {
  const { progress, cancel, phase, error } = useUpdater()
  const { received = 0, total } = progress ?? {}
  const known = total != null && total > 0
  const percent = known ? Math.min(100, Math.floor(received * 100 / total)) : undefined
  return <div className="row flex-wrap">
    <progress className="grow" max={100} value={percent} aria-label="下载进度" />
    <small>{known ? `${percent}% · ${bytes(received)} / ${bytes(total)}` : `已下载 ${bytes(received)}`}</small>
    <button className="outline" data-testid="update-cancel" disabled={!cancel || phase === 'cancelling'} onClick={cancel}>
      {phase === 'cancelling' ? '正在取消…' : error?.retry === 'cancel' ? '重试取消' : '取消下载'}
    </button>
  </div>
}

export function UpdatePanel() {
  const { info, release, phase, revealSkipped, notice, error } = useUpdater()
  const { autoCheck = true, direct = false, lastCheckedAt, skippedVersion } = useStore(state => state.data.updates) ?? {}
  const skipped = skippedVersion && (!release || skippedVersion === release.version)
  const ready = staged(phase)
  const downloading = transferring(phase)
  const showRelease = release && (!skipped || revealSkipped || downloading || ready)
  const hint = !desktop ? '浏览器预览' : info && !automaticBuild(info) ? '当前构建仅支持手动检查' : '每 24 小时最多一次'
  const skip = <button data-testid="update-skip" onClick={toggleSkip}>{skipped ? '撤销跳过' : '跳过此版'}</button>
  return <section id="dy-updates" className="dy-updates stack" data-testid="update-panel" aria-label="应用更新" tabIndex={-1}>
    <Heading icon={CircleArrowUp} title="应用更新">
      {info && <small>当前版本 {versionLabel(info.version)}{info.portable && ' · 便携版'}</small>}
      <button className="outline" data-testid="update-check" disabled={phase !== 'idle'} onClick={() => void checkUpdates()}>
        <RefreshCw size={14} />{phase === 'checking' ? '正在检查…' : error?.retry === 'check' ? '重试检查' : '检查更新'}
      </button>
    </Heading>
    <div className="row flex-wrap">
      <label className="row"><input type="checkbox" data-testid="update-auto" checked={autoCheck}
        onChange={event => saveUpdatePreferences({ autoCheck: event.target.checked })} />启动时自动检查更新</label>
      <small>{hint}</small>
      {lastCheckedAt != null && <small className="ml-auto">上次检查 {formatDate(lastCheckedAt)}</small>}
    </div>
    <div className="row flex-wrap">
      <label className="row"><input type="checkbox" data-testid="update-direct" checked={direct} aria-describedby="dy-update-network"
        onChange={event => saveUpdatePreferences({ direct: event.target.checked })} />GitHub 下载站直连</label>
      <small id="dy-update-network">仅对 release-assets.githubusercontent.com 不使用系统代理</small>
    </div>
    {phase === 'idle' && skipped && !showRelease && <div className="row muted">已跳过 {versionLabel(skippedVersion)}{skip}</div>}
    {showRelease && <div className="dy-update-release stack">
      <div className="row flex-wrap">
        <strong className="accent">{ready ? '已下载' : '新版本'} {versionLabel(release.version)}</strong>
        {release.date && <small>{release.date.split('T')[0]}</small>}
        {skipped && !ready && !downloading && <small>已跳过</small>}
        <div className="grow" />
        {phase === 'idle' && <>{skip}<button className="primary" data-testid="update-download" onClick={() => void downloadUpdate()}>
          <Download size={14} />{error?.retry === 'download' ? '重试下载' : '下载更新'}
        </button></>}
      </div>
      <div className="dy-update-notes" data-testid="update-notes" role="region" aria-label="更新说明" tabIndex={0}>
        {release.notes.trim() ? release.notes : '此版本暂无更新说明'}
      </div>
      {downloading && <DownloadProgress />}
      {ready && <div className="row flex-wrap">
        <span className="grow">请先保存 HTTP 请求、脚本和工具中的临时草稿，重启后这些草稿将丢失。</span>
        <button className="primary" data-testid="update-install" disabled={phase !== 'downloaded'} onClick={() => void installUpdate()}>
          <RotateCw size={14} />{phase === 'installing' ? '正在确认…' : phase === 'restarting' ? '正在重启…' : error ? '重试安装并重启' : '安装并重启'}
        </button>
      </div>}
    </div>}
    {error ? <p className="danger" role="status">{errorTitles[error.retry]} · {error.text}</p>
      : notice ? <p className="muted" role="status">{notice}</p>
      : phase === 'idle' && release === null && <p className="accent" role="status">已是最新版本</p>}
  </section>
}
