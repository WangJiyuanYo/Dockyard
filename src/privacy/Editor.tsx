import { useEffect, useState } from 'react'
import { Eye, EyeOff, LockKeyhole, Star } from 'lucide-react'
import { Modal } from '../ui'
import { changes, errorText, fieldError, kinds, request, types, type Change, type Entry, type Scope } from './model'

function SecretField({ label, multiline, value, change, optional, existing }: {
  label: string; multiline?: boolean; value: string; change: (value: string) => void; optional?: boolean; existing?: boolean
}) {
  const [visible, show] = useState(false)
  useEffect(() => {
    if (!visible) return
    const cover = () => show(false)
    window.addEventListener('blur', cover)
    return () => window.removeEventListener('blur', cover)
  }, [visible])
  const common = {
    'aria-label': label, value, autoComplete: 'off', autoCapitalize: 'none', spellCheck: false,
    placeholder: existing ? '已保存，留空保持原值' : `输入${label}${multiline ? '，支持多行' : ''}`,
    required: !optional && !existing,
    onBlur: () => show(false),
    onCopy: (event: React.ClipboardEvent) => { if (!visible) event.preventDefault() },
    onCut: (event: React.ClipboardEvent) => { if (!visible) event.preventDefault() },
  }
  return <div className="pv-input">
    <div className="row"><span>{label}{optional && <small> · 可选</small>}</span>
      <button className="icon ml-auto" type="button" aria-label={`${visible ? '隐藏' : '显示'}${label}`} aria-pressed={visible}
        onMouseDown={event => event.preventDefault()} onClick={() => show(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
    </div>
    {multiline ? <textarea {...common} className={`mono ${visible ? '' : 'pv-covered'}`} rows={6}
      onChange={event => change(event.target.value)} /> :
      <input {...common} className="mono" type={visible ? 'text' : 'password'}
        onChange={event => change(event.target.value)} />}
  </div>
}

export default function Editor({ scope, entry, close, saved }: {
  scope: Scope; entry?: Entry; close: () => void; saved: (entry: Entry) => void
}) {
  const [form, set] = useState<Change>(() => entry ?? { name: '', global: !scope.projectId, kind: 'login', favorite: false })
  const [removeLink, clearLink] = useState(false)
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const patch = (data: Partial<Change>) => { report(''); set(previous => ({ ...previous, ...data })) }
  const login = form.kind === 'login'
  async function save() {
    if (busy) return
    const change = changes(entry, form, removeLink)
    const invalid = fieldError(change)
    if (invalid) return report(invalid)
    wait(true)
    report('')
    try {
      saved(await request<Entry>(scope, 'save', { change }))
    } catch (error) { report(errorText(error)) } finally { wait(false) }
  }
  return <Modal wide title={entry ? '编辑凭据' : '新建凭据'} close={() => { if (!busy) close() }}>
    <form className="stack pv-edit" autoComplete="off" onSubmit={event => { event.preventDefault(); void save() }}
      onKeyDown={event => {
        if (event.ctrlKey && event.key === 'Enter' && !event.nativeEvent.isComposing && !event.repeat) {
          event.preventDefault()
          event.currentTarget.requestSubmit()
        }
      }}>
      <fieldset className="stack" disabled={busy}>
        {!entry && <div className="pv-choices">{kinds.map(kind => {
          const { title, icon: Icon, hint } = types[kind]
          return <button type="button" key={kind} title={hint} className={form.kind === kind ? 'selected' : 'outline'}
            aria-pressed={form.kind === kind} onClick={() => {
              if (form.kind !== kind) { patch({ kind, user: '', value: '', link: '' }); report('') }
            }}><Icon size={15} />{title}</button>
        })}</div>}
        <label>显示名称<input autoFocus maxLength={80} required placeholder="例如 订单库只读账号 · 请勿在名称中写入敏感值"
          value={form.name} onChange={event => patch({ name: event.target.value })} /></label>
        <div className="row">
          <select className="grow" aria-label="保存范围" value={form.global ? 'global' : 'project'}
            disabled={!!entry || !scope.projectId} onChange={event => patch({ global: event.target.value === 'global' })}>
            {scope.projectId && <option value="project">当前项目 · {scope.environment}</option>}
            <option value="global">全局 · 所有项目与环境</option>
          </select>
          <button type="button" aria-pressed={form.favorite} onClick={() => patch({ favorite: !form.favorite })}>
            <Star size={15} className={form.favorite ? 'star' : ''} fill={form.favorite ? 'currentColor' : 'none'} />收藏</button>
        </div>
        {login && <SecretField label="用户名" existing={!!entry} value={form.user ?? ''} change={user => patch({ user })} />}
        <SecretField key={form.kind} label={types[form.kind].field} existing={!!entry} multiline={!login}
          value={form.value ?? ''} change={value => patch({ value })} />
        {login && !removeLink && <SecretField optional label="连接地址" existing={entry?.hasLink}
          value={form.link ?? ''} change={link => patch({ link })} />}
        {login && entry?.hasLink && <label className="row"><input type="checkbox" checked={removeLink}
          onChange={event => clearLink(event.target.checked)} />移除已保存的连接地址</label>}
        {error && <div role="alert" className="danger">{error}</div>}
        <div className="row"><small className="row grow"><LockKeyhole size={13} />仅在本机加密保存，保存后可单独复制</small>
          <button type="button" onClick={close}>取消</button>
          <button className="primary" title="Ctrl + Enter" disabled={!form.name.trim() || (!entry && (!form.value?.trim() || (login && !form.user?.trim())))}>
            {busy ? '正在保存…' : '保存凭据'}
          </button>
        </div>
      </fieldset>
    </form>
  </Modal>
}
