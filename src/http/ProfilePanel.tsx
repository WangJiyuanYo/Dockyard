import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Plus, X } from 'lucide-react'
import { confirmAction, notify } from '../bridge'
import { uid, type Project } from '../model'
import { editProject, flush, get } from '../store'
import { Modal } from '../ui'
import { baseOrigin, describeFailure, prepareProfile, RequestError, type HttpProfile } from './model'

type HeaderRow = { key: string; name: string; enabled: boolean; originalName?: string }

export async function storeProfile(project: Project, profile?: HttpProfile) {
  const current = get().data.projects.find(item => item.id === project.id)
  const env = project.env
  if (!current || current.httpProfiles?.[env]?.id !== project.httpProfiles?.[env]?.id) {
    throw new RequestError(describeFailure('profileScope'))
  }
  const httpProfiles = { ...current.httpProfiles }
  if (profile) {
    const { id, baseUrl, headers, hasToken } = profile
    httpProfiles[env] = { id, baseUrl, hasToken, headers: headers.map(({ name, enabled }) => ({ name, enabled })) }
  } else delete httpProfiles[env]
  editProject({ httpProfiles }, project.id)
  return await flush()
}

export default function ProfilePanel({ project, close }: { project: Project; close: () => void }) {
  const profile = project.httpProfiles?.[project.env]
  const [baseUrl, setBase] = useState(profile?.baseUrl ?? '')
  const [headers, setHeaders] = useState<HeaderRow[]>(() => profile?.headers.map(({ name, enabled }) =>
    ({ key: uid(), originalName: name, name, enabled })) ?? [])
  const [forgetToken, forget] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(false)
  const [error, setError] = useState('')
  const origin = baseOrigin(baseUrl)
  const same = !!profile && !!origin && origin === baseOrigin(profile.baseUrl)
  const update = (index: number, patch: Partial<HeaderRow>) =>
    setHeaders(headers.map((row, at) => index === at ? { ...row, ...patch } : row))

  async function submit(form: HTMLFormElement, clear = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      let saved: boolean
      if (retry) saved = await flush()
      else {
        let next: HttpProfile | undefined
        if (clear) {
          if (!await confirmAction(`清除 ${project.env} 的 Base URL、公共请求头和 Token？请求模板将保留。`)) return
        } else {
          const fields = new FormData(form)
          const input = prepareProfile(project, {
            baseUrl, forgetToken, token: String(fields.get('token') ?? ''),
            headers: headers.map(row => ({ ...row, value: String(fields.get(row.key) ?? '') })),
          })
          next = await invoke<HttpProfile>('http_save_profile', { input })
        }
        form.reset()
        saved = await storeProfile(project, next)
      }
      if (!saved) {
        setRetry(true)
        setError('当前修改仅在内存中生效，本地保存失败，请重试。')
        return
      }
      notify(`${project.env} 的 HTTP 环境设置已${clear ? '清除' : '保存'}`)
      close()
    } catch (error) { setError(describeFailure(error)) }
    finally { setBusy(false) }
  }

  return <Modal title={`HTTP 环境设置 · ${project.env}`} wide close={() => { if (!busy) close() }}>
    <form className="http-profile stack" data-testid="http-profile" autoComplete="off"
      onSubmit={event => { event.preventDefault(); void submit(event.currentTarget) }}
      onChange={() => setError('')} onKeyDown={event => {
        if (event.ctrlKey && event.key.toLowerCase() === 's' && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault()
          if (!busy && !event.repeat) event.currentTarget.requestSubmit()
        }
      }}>
      {!retry && <fieldset className="stack" disabled={busy}>
        <label>Base URL
          <input className="mono" aria-label="Base URL" data-testid="http-profile-base" value={baseUrl} spellCheck={false}
            placeholder="https://example.com/v1" onChange={event => setBase(event.target.value)} />
        </label>
        {profile && origin && !same ?
          <small className="http-warning" role="status">已跨源，原有凭证不会带到新地址。请重新输入或移除。</small> :
          <small>允许路径前缀，不含查询、凭证和片段。仅对当前项目的同源请求生效。</small>}
        <div className="row">
          <strong className="grow">公共请求头</strong>
          <button type="button" className="muted" data-testid="http-profile-header-add" disabled={headers.length >= 96}
            onClick={() => setHeaders([...headers, { key: uid(), name: '', enabled: true }])}><Plus size={14} />添加请求头</button>
        </div>
        {!!headers.length && <div className="http-profile-headers dy-scroll">
          {headers.map((row, index) => {
            const label = `公共请求头 ${index + 1}`
            const keep = same && row.originalName === row.name.trim()
            return <div className="http-pair" key={row.key} data-enabled={row.enabled}>
              <input type="checkbox" aria-label={`启用${label}`} data-testid={`http-profile-header-enabled-${index}`}
                checked={row.enabled} onChange={event => update(index, { enabled: event.target.checked })} />
              <input className="mono" aria-label={`${label} 名称`} data-testid={`http-profile-header-name-${index}`}
                placeholder="X-Project" spellCheck={false} value={row.name} onChange={event => update(index, { name: event.target.value })} />
              <input type="password" className="mono" autoComplete="new-password" key={`${origin} ${row.name}`} name={row.key}
                aria-label={`${label} 值`} data-testid={`http-profile-header-value-${index}`} placeholder={keep ? '已保存，留空保留' : '输入新值'} />
              <button type="button" className="icon" aria-label={`移除${label}`} data-testid={`http-profile-header-remove-${index}`}
                onClick={() => setHeaders(headers.filter(item => item.key !== row.key))}><X /></button>
            </div>
          })}
        </div>}
        <div className="row">
          <strong>Bearer Token</strong>
          {profile?.hasToken && <small className={forgetToken ? 'http-warning' : 'accent'}>{forgetToken ? '保存后删除' : '已保存'}</small>}
          <span className="grow" />
          {profile?.hasToken && <button type="button" className="muted" aria-pressed={forgetToken} data-testid="http-profile-forget"
            onClick={() => forget(!forgetToken)}>{forgetToken ? '撤销忘记' : '忘记 Token'}</button>}
        </div>
        <input type="password" className="mono" autoComplete="new-password" name="token" key={`${origin} ${forgetToken}`}
          aria-label="Bearer Token" data-testid="http-profile-token" disabled={forgetToken}
          placeholder={forgetToken ? '已标记忘记' : same && profile?.hasToken ? '留空保留，输入新值替换' : '可选，仅输入令牌'} />
        <small>请求内的同名头优先。公共头值和令牌仅在本机保存，无法回显。</small>
      </fieldset>}
      {error && <p className="http-error danger" data-testid="http-profile-error" role="alert">{error}</p>}
      <div className="row">
        {profile && !retry && <button type="button" className="danger" data-testid="http-profile-clear"
          disabled={busy} onClick={event => void submit(event.currentTarget.form!, true)}>清除配置</button>}
        <span className="grow" />
        <button type="button" className="outline" onClick={close} disabled={busy}>{retry ? '关闭' : '取消'}</button>
        <button type="submit" className="primary" data-testid="http-profile-save" disabled={busy}>
          {busy ? '正在保存…' : retry ? '重试保存' : '保存设置'}</button>
      </div>
    </form>
  </Modal>
}
