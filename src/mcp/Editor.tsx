import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Eye, EyeOff, FolderOpen, Globe, Plus, Terminal, X } from 'lucide-react'
import { notify, pickPath } from '../bridge'
import { checkServer, describeError } from './config'
import type { McpContext, Server } from './model'

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const node = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = node.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={node} className="mh-dialog" onCancel={close} aria-label={title}>
    <div className="row mh-heading"><h3 className="grow">{title}</h3>
      <button type="button" className="icon" aria-label="关闭" onClick={close}><X /></button></div>
    {children}
  </dialog>
}

type Pair = [string, string]

function Pairs({ value, change, label }: { value: Pair[]; change: (value: Pair[]) => void; label: string }) {
  const [visible, setVisible] = useState(false)
  return <div className="mh-fields">
    <div className="row"><strong className="grow">{label}</strong>
      <button type="button" title={visible ? '隐藏值' : '显示值'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
      <button type="button" onClick={() => change([...value, ['', '']])}><Plus />添加</button></div>
    {value.map(([key, item], index) => <div className="row" key={index}>
      <input aria-label={`${label}名称 ${index + 1}`} placeholder="名称" value={key} onChange={event =>
        change(value.map((pair, position) => position === index ? [event.target.value, item] : pair))} />
      <input aria-label={`${label}值 ${index + 1}`} autoComplete="off" type={visible ? 'text' : 'password'}
        placeholder="值或 {{env.KEY}}" value={item} onChange={event =>
          change(value.map((pair, position) => position === index ? [key, event.target.value] : pair))} />
      <button type="button" title="删除此行" onClick={() => change(value.filter((_, position) => position !== index))}><X /></button>
    </div>)}
  </div>
}

export default function Editor({ initial, context, bound, save, close }: {
  initial: Server; context: McpContext; bound: boolean
  save: (value: Server, bound: boolean) => void; close: () => void
}) {
  const [server, setServer] = useState(initial)
  const [env, setEnv] = useState(Object.entries(initial.env))
  const [headers, setHeaders] = useState(Object.entries(initial.headers))
  const [tags, setTags] = useState(initial.tags.join(', '))
  const [local, setLocal] = useState(bound)
  const [error, setError] = useState('')
  const change = (value: Partial<Server>) => setServer(old => ({ ...old, ...value }))
  const choose = async (folder: boolean) => {
    try {
      const path = await pickPath(folder)
      if (path) change(folder ? { cwd: path } : { command: path })
    } catch (error) { notify(describeError(error)) }
  }
  const submit = () => {
    try {
      const pairs = server.transport === 'stdio' ? env : headers
      const keys = pairs.map(([key]) => key.trim().toLowerCase())
      if (keys.includes('') || new Set(keys).size !== keys.length) throw new Error('名称不能为空或重复')
      const values = Object.fromEntries(pairs.map(([key, value]) => [key.trim(), value]))
      const transport = server.transport === 'stdio'
        ? { env: values, url: '', headers: {} }
        : { headers: values, command: '', cwd: '', env: {}, args: [] }
      save(checkServer({ ...server, ...transport, tags: tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) }), local)
    } catch (error) { setError(describeError(error)) }
  }
  return <Dialog title={initial.name ? '编辑服务' : '添加 MCP 服务'} close={close}>
    <form className="stack" onSubmit={event => { event.preventDefault(); submit() }}>
      <div className="mh-segment">
        <button type="button" aria-pressed={server.transport === 'stdio'} onClick={() => change({ transport: 'stdio' })}><Terminal />stdio</button>
        <button type="button" aria-pressed={server.transport === 'http'} onClick={() => change({ transport: 'http' })}><Globe />Streamable HTTP</button>
      </div>
      <div className="row"><label className="grow">服务名称<input required value={server.name} placeholder="例如 代码检索" onChange={event => change({ name: event.target.value })} /></label>
        <label>超时（秒）<input required type="number" min={1} max={300} value={server.timeout || ''} onChange={event => change({ timeout: Number(event.target.value) })} /></label></div>
      {server.transport === 'stdio' ? <>
        <label>可执行程序<div className="row"><input required className="mono" value={server.command} placeholder="node 或 .exe 绝对路径" onChange={event => change({ command: event.target.value })} />
          <button type="button" title="选择程序" onClick={() => choose(false)}><FolderOpen /></button></div></label>
        <label>启动参数 · 每行一个，无需额外引号<textarea className="mono" rows={3} value={server.args.join('\n')}
          placeholder={'D:\\codes\\Dockyard\\examples\\mcp\\server.mjs'} onChange={event => change({ args: event.target.value ? event.target.value.split('\n') : [] })} /></label>
        <label>工作目录<div className="row"><input className="mono" value={server.cwd} placeholder="留空使用应用当前目录，或填 {{project.path}}" onChange={event => change({ cwd: event.target.value })} />
          <button type="button" title="选择目录" onClick={() => choose(true)}><FolderOpen /></button></div></label>
        <Pairs value={env} change={setEnv} label="环境变量" />
        <small className="mh-warning">本地程序拥有当前用户权限。启动参数会出现在系统对话框和进程列表，密钥请通过环境变量传递。</small>
      </> : <>
        <label>服务地址<input required className="mono" placeholder="https://example.com/mcp" value={server.url} onChange={event => change({ url: event.target.value })} /></label>
        <Pairs value={headers} change={setHeaders} label="自定义请求头" />
        <small className="muted">{'认证示例  Authorization → Bearer {{env.MCP_TOKEN}}。仅回环地址可用 HTTP。'}</small>
      </>}
      <label>标签<input value={tags} placeholder="用逗号分隔" onChange={event => setTags(event.target.value)} /></label>
      <div className="row mh-wrap"><label className="mh-check"><input type="checkbox" checked={server.enabled} onChange={event => change({ enabled: event.target.checked })} />启用服务</label>
        {context.projectId && <label className="mh-check"><input type="checkbox" checked={local} onChange={event => setLocal(event.target.checked)} />仅绑定当前项目 · {context.name}</label>}</div>
      <div className="mh-fields">
        <label className="mh-check"><input type="checkbox" checked={server.autoReconnect === true}
          onChange={event => change({ autoReconnect: event.target.checked })} />意外断开时自动重连</label>
        <small className="muted">首次手动连接成功后生效，最多重试 3 次。每次都需系统确认，不会重放请求。</small>
        <small className="muted">{'当前环境名可用 ${env.name}，环境变量可用 ${env.KEY}。'}</small>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="row"><small className="grow muted">保存将断开现有连接，不会自动启动。</small><button type="button" onClick={close}>取消</button>
        <button className="primary" type="submit">保存配置</button></div>
    </form>
  </Dialog>
}
