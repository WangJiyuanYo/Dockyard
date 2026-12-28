import { useRef, useState, type RefObject } from 'react'
import { Check, Eraser, Eye, EyeOff, Fingerprint, FolderOpen, LockKeyhole, Plug, Plus, Save, Server, ShieldCheck, Trash2 } from 'lucide-react'
import { desktop } from '../bridge'
import { passwordAuth, savedCredential } from './model'
import type { Ssh } from './useSsh'

const phaseLabel = { idle: '未连接', connecting: '连接中', checking: '检查中', connected: '已连接', closing: '断开中' }

export function ServerPicker({ ssh }: { ssh: Ssh }) {
  const { draft, servers, temporary, phases, task, select, remove } = ssh
  const profiles = [...servers, ...temporary]
  if (!profiles.length) return null
  const count = Object.values(phases).filter(phase => phase === 'connected' || phase === 'checking').length
  return <div className="ssh-switcher row" aria-label="服务器连接">
    <label className="grow row"><Server size={16} />
      <select className="grow" data-testid="ssh-server" aria-label="切换服务器" value={draft.id}
        disabled={!!task} onChange={event => select(event.target.value)}>
        {!draft.id && <option value="">新服务器</option>}
        {profiles.map(item => {
          const phase = Object.hasOwn(phases, item.id) ? phases[item.id] ?? 'idle' : 'idle'
          return <option key={item.id} value={item.id}>{item.name} · {phaseLabel[phase]}{temporary.includes(item) ? ' · 临时' : ''}</option>
        })}
      </select>
    </label>
    <span className={`ssh-count ${count ? 'accent' : 'muted'}`} data-testid="ssh-count">{count} 台在线</span>
    <button type="button" className="outline" data-testid="ssh-add" disabled={!!task || !draft.id}
      onClick={() => select('')}><Plus size={14} />新增服务器</button>
    <button type="button" className="icon ssh-remove" data-testid="ssh-delete" aria-label="删除配置" title="删除配置"
      disabled={!!task || !draft.id} onClick={() => void remove()}><Trash2 /></button>
  </div>
}

export function Profiles({ ssh }: { ssh: Ssh }) {
  const { draft, servers, locked, edit, save } = ssh
  const saved = servers.find(item => item.id === draft.id)
  const connected = ssh.session.phase === 'connected' || ssh.session.phase === 'checking'
  const unchanged = saved && draft.name === saved.name && draft.host === saved.host && Number(draft.port) === saved.port
    && draft.user === saved.user && draft.auth === saved.auth && draft.keyPath === saved.keyPath
  if (connected && unchanged) return <small className="ssh-method row">
    <ShieldCheck size={14} />{draft.auth === passwordAuth ? '密码认证' : '私钥认证'} · 只读检查
  </small>
  return <div className="ssh-profiles row">
    <div className="ssh-server-field row grow">
      <Server size={15} className="muted" />
      <input className="grow" id="ssh-name" aria-label="服务器名称" data-testid="ssh-name" value={draft.name}
        autoComplete="off" spellCheck={false} disabled={locked} placeholder="服务器名称（可选）"
        title="留空时使用登录地址作为名称" onChange={event => edit('name', event.target.value)} />
    </div>
    <button type="button" className="outline ssh-save" data-testid="ssh-save" disabled={locked || unchanged} onClick={save}>
      {unchanged ? <><Check size={14} />已保存</> : <><Save size={14} />{saved ? '保存修改' : '保存配置'}</>}
    </button>
  </div>
}

function InlineKey({ input, locked, clear, remember }: {
  input: RefObject<HTMLTextAreaElement | null>; locked: boolean; clear: () => void; remember: boolean
}) {
  const [visible, setVisible] = useState(false)
  const toggle = visible ? '隐藏私钥' : '显示私钥'
  return <div className="ssh-inline">
    <div className="row">
      <label htmlFor="ssh-key-content">私钥内容</label>
      <small id="ssh-key-note" className="grow">{remember ? '登录成功后加密保存' : '仅本次连接使用，不保存'}</small>
      <button className="icon" type="button" data-testid="ssh-key-toggle" aria-label={toggle} title={toggle}
        disabled={locked} onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
      <button className="icon" type="button" data-testid="ssh-key-clear" aria-label="清空私钥和口令" title="清空私钥和口令"
        disabled={locked} onClick={clear}><Eraser /></button>
    </div>
    <textarea ref={input} id="ssh-key-content" data-testid="ssh-key-content" aria-describedby="ssh-key-note"
      className={`mono${visible ? '' : ' ssh-masked'}`} disabled={locked} rows={4} autoComplete="off"
      spellCheck={false} autoCorrect="off" autoCapitalize="off" placeholder="粘贴完整的 OpenSSH 或 PEM 私钥，包含 BEGIN 和 END 行"
      onKeyDown={event => {
        if (event.key === 'Enter' && event.ctrlKey && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.currentTarget.form?.requestSubmit()
        }
      }} />
  </div>
}

export default function ConnectForm({ ssh }: { ssh: Ssh }) {
  const { draft, edit, locked, task, pick, connect, forget, session, revision } = ssh
  const input = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLTextAreaElement>(null)
  const [attempt, setAttempt] = useState(0)
  const inline = draft.auth === 'inline'
  const key = draft.auth !== passwordAuth
  const stored = !!savedCredential(ssh.servers, draft)
  const reuse = stored && !ssh.manual
  const replacing = !stored && ssh.servers.some(item => item.id === draft.id && item.credentialId)
  const remember = draft.auth === 'key' ? '记住私钥口令' : '记住凭据'
  const identity = JSON.stringify([revision, attempt, draft.auth, draft.user, draft.host, draft.port, draft.keyPath])
  function clear() {
    if (input.current) input.current.value = ''
    if (content.current) content.current.value = ''
    setAttempt(value => value + 1)
  }
  return <form className="ssh-setup stack" autoComplete="off" onSubmit={event => {
    event.preventDefault()
    if (locked || !desktop) return
    const secret = input.current?.value ?? ''
    const keyContent = content.current?.value
    clear()
    void connect(secret, keyContent)
  }}>
    <div className="ssh-address">
      <label>主机地址
        <input className="mono" data-testid="ssh-host" value={draft.host} spellCheck={false}
          placeholder="主机名或 IP 地址" disabled={locked} onChange={event => edit('host', event.target.value)} />
      </label>
      <label>端口
        <input className="mono" data-testid="ssh-port" value={draft.port} inputMode="numeric"
          disabled={locked} onChange={event => edit('port', event.target.value)} />
      </label>
      <label>用户名
        <input className="mono" data-testid="ssh-user" value={draft.user} spellCheck={false}
          placeholder="登录用户" disabled={locked} onChange={event => edit('user', event.target.value)} />
      </label>
    </div>
    <div className="ssh-credentials">
      <label>认证方式
        <select data-testid="ssh-auth" value={draft.auth} disabled={locked} onChange={event => edit('auth', event.target.value)}>
          <option value={passwordAuth}>密码</option>
          <option value="key">私钥文件</option>
          <option value="inline">粘贴私钥</option>
        </select>
      </label>
      {draft.auth === 'key' && <div className="ssh-key">
        <label htmlFor="ssh-key-path">私钥文件</label>
        <div className="row">
          <input className="mono grow" id="ssh-key-path" data-testid="ssh-key-path" value={draft.keyPath}
            title={draft.keyPath} disabled={locked} spellCheck={false} placeholder="本机私钥文件路径"
            onChange={event => edit('keyPath', event.target.value)} />
          <button type="button" className="outline" data-testid="ssh-browse" disabled={!desktop || locked}
            aria-label="选择私钥文件" onClick={() => void pick()}><FolderOpen size={15} />浏览</button>
        </div>
      </div>}
      {reuse ? <div className="ssh-stored" data-testid="ssh-stored">
        <span>{draft.auth === 'key' ? '私钥口令' : inline ? '私钥与口令' : '登录密码'}</span>
        <div className="row">
          <LockKeyhole size={14} className="accent" /><span className="grow">已加密保存</span>
          <button type="button" data-testid="ssh-replace" disabled={locked} onClick={() => ssh.setManual(true)}>重新输入</button>
          <button type="button" data-testid="ssh-erase" disabled={locked} onClick={() => void ssh.eraseCredential()}>忘记凭据</button>
        </div>
      </div> : <label>{key ? '私钥口令（可选）' : '登录密码'}
        <input key={identity} ref={input} data-testid="ssh-secret" type="password" autoComplete="off"
          disabled={locked} placeholder={key ? '未加密可留空' : '请输入登录密码'} />
      </label>}
      {inline && !reuse && <InlineKey key={identity} input={content} locked={locked} clear={clear} remember={ssh.remember} />}
    </div>
    <div className="ssh-security row">
      {reuse ? <><ShieldCheck size={16} /><p className="grow">仅当前 Windows 账户可用，连接时核对主机指纹。</p></> : <>
        <label className="ssh-remember" title="登录成功后，使用当前 Windows 账户加密保存。私钥文件仍从原路径读取。">
          <input type="checkbox" data-testid="ssh-remember" disabled={locked || !desktop} checked={ssh.remember}
            onChange={event => ssh.rememberCredential(event.target.checked)} />
          {stored ? '更新已保存凭据' : remember}
        </label>
        {stored ? <button type="button" data-testid="ssh-reuse" disabled={locked} onClick={() => ssh.setManual(false)}>使用已保存凭据</button>
          : <p className={`grow ${replacing ? 'star' : ''}`}>{replacing ? '保存新配置会移除原凭据' : ssh.remember
            ? '登录成功后保存配置，由 Windows 加密凭据' : '首次连接请核对主机指纹'}</p>}
      </>}
      <button type="button" data-testid="ssh-forget" disabled={locked || !desktop || !draft.host.trim()}
        title="更换主机密钥时，清除该主机和端口已信任的指纹" onClick={() => void forget()}>
        <Fingerprint size={15} />{task === 'forget' ? '等待确认…' : '忘记指纹'}
      </button>
    </div>
    <div className="ssh-submit row">
      <button className="primary" data-testid="ssh-connect" disabled={!desktop || locked} title={desktop ? undefined : '请在桌面端连接 SSH'}>
        <Plug size={15} />{session.error ? '重新连接' : '连接并检查'}
      </button>
      <small className="grow">{session.phase === 'connecting' ? '正在连接，请留意系统确认窗口。'
        : '切换页面保留连接，切换服务器也可同时在线。15 分钟未刷新自动断开。'}</small>
    </div>
  </form>
}
