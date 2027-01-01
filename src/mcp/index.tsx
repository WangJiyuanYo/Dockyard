import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark, Bot, Boxes, Braces, ChevronRight, CircleStop, Copy, Download, FileText, Globe, History,
  Link2, LoaderCircle, MessageSquareText, Pencil, Pin, Play, Plug, Plus, RefreshCw, Search,
  Server as ServerIcon, Share2, Star, Terminal, Trash2, Unplug, Upload, Wrench,
} from 'lucide-react'
import { confirmAction, exportText, importJson, notify } from '../bridge'
import { useDocumentVisible } from '../visibility'
import { describeError, exportServers, importServers, newServer, uid } from './config'
import { useConnections } from './connections'
import { useSharing } from './useSharing'
import Share from './share'
import Agents from './agents'
import { useAgents } from './agents/useAgents'
import Editor from './Editor'
import Invocation, { type Selection } from './Invocation'
import {
  inProject, kindLabels, parseTarget, targetId, type Kind, type McpProps, type Server, type Target,
} from './model'
import { emptyCatalog, itemKey, type Item } from './schema'
import './mcp.css'

const sections = { services: '服务', favorites: '收藏', templates: '参数模板', history: '调用历史', share: '对外共享', agents: '常驻 Agent' }
const icons = { services: ServerIcon, favorites: Star, templates: Bookmark, history: History, share: Share2, agents: Bot }
const kinds: Kind[] = ['tool', 'resource', 'template', 'prompt']
const kindIcons = { tool: Wrench, resource: FileText, prompt: MessageSquareText, template: Braces }
const states = { ready: '已连接', offline: '未连接', connecting: '等待授权或握手', error: '连接中断', waiting: '等待重连' }
const matches = (query: string, ...parts: (string | undefined)[]) => parts.join(' ').toLowerCase().includes(query.trim().toLowerCase())

function requestedTab(id: string) {
  if (id === 'dockyard:agents') return 'agents'
  if (id === 'dockyard:share') return 'share'
}

function SearchBox({ query, change, hint }: { query: string; change: (value: string) => void; hint: string }) {
  return <div className="mh-search row"><Search /><input type="search" aria-label={hint} placeholder={hint}
    value={query} onChange={event => change(event.target.value)} /></div>
}

function Workspace(props: McpProps) {
  const { data, update, context, openRequest, active } = props
  const projectId = context.projectId
  const view = !useDocumentVisible() ? 'hidden' : active ? 'active' : 'inactive'
  const foreground = view === 'active'
  const servers = useMemo(() => data.servers.filter(server => inProject(data, server.id, projectId)),
    [data.servers, data.bindings, projectId])
  const { connections, connect, disconnect, request, discover } = useConnections(servers, context, view)
  const [serverId, setServerId] = useState(servers[0]?.id)
  const [selectedSection, setSection] = useState<keyof typeof sections>('services')
  const [seen, markSeen] = useState<number>()
  const pendingRequest = active && openRequest?.seq !== seen ? openRequest : null
  const section = pendingRequest ? requestedTab(pendingRequest.id) ?? 'services' : selectedSection
  const publishing = section === 'share' || section === 'agents'
  const sharing = useSharing(context, servers, connections, foreground && publishing)
  const agents = useAgents(foreground && section === 'agents')
  const [edit, setEdit] = useState<Server>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<Selection>()
  const [kind, setKind] = useState<Kind>('tool')
  const [management, setManagement] = useState(false)
  const [tag, setTag] = useState('')
  const serial = useRef(0)
  const visible = management ? data.servers : servers
  const server = visible.find(item => item.id === serverId) ?? visible[0]
  const connection = server && connections[server.id]
  const ready = connection?.status === 'ready'
  const linking = connection?.status === 'connecting'
  const waiting = connection?.status === 'waiting'
  const catalog = connection?.catalog ?? emptyCatalog
  const online = servers.filter(item => connections[item.id]?.status === 'ready').length
  const target = selected?.serverId === server?.id ? selected : undefined
  const current = target && catalog[target.kind].find(item => itemKey(target.kind, item) === target.key)
  const templates = data.templates.filter(item => item.projectId === projectId && servers.some(server => server.id === item.serverId))
  const history = data.history.filter(entry => entry.projectId === projectId)
  const favorites = data.favorites.flatMap(id => {
    const target = parseTarget(id)
    const server = servers.find(item => item.id === (target?.serverId ?? id))
    return server ? [{ id, server, target }] : []
  })
  const switchServer = (id: string, target?: Target, input?: string) => {
    setSection('services')
    setServerId(id)
    setFilter('')
    setSelected(target ? { ...target, input, seq: ++serial.current } : undefined)
    setKind(target?.kind ?? 'tool')
  }
  const locate = (id: string) => {
    const tab = requestedTab(id)
    if (tab) return setSection(tab)
    const preset = templates.find(item => item.id === id) ?? history.find(item => item.id === id)
    const target = preset ?? parseTarget(id)
    const destination = target?.serverId ?? id
    if (!servers.some(item => item.id === destination)) return notify('此服务不属于当前项目或已删除')
    setQuery('')
    setManagement(false)
    setTag('')
    switchServer(destination, target, preset?.input)
  }
  useEffect(() => {
    if (!pendingRequest) return
    markSeen(pendingRequest.seq)
    locate(pendingRequest.id)
  }, [pendingRequest])
  useEffect(() => {
    if (!active) setEdit(undefined)
  }, [active])

  const favorite = (id: string) => update(old => ({
    ...old, favorites: old.favorites.includes(id) ? old.favorites.filter(value => value !== id) : [id, ...old.favorites],
  }))
  const save = (item: Server, bound: boolean) => {
    if (data.servers.some(other => other.name === item.name && other.id !== item.id)) throw new Error('服务名已存在，请换一个名称')
    void disconnect(item.id)
    update(old => ({
      ...old,
      servers: old.servers.some(other => other.id === item.id)
        ? old.servers.map(other => other.id === item.id ? item : other) : [...old.servers, item],
      bindings: { ...old.bindings, [item.id]: bound && projectId ? [projectId] : [] },
    }))
    setEdit(undefined)
    setQuery('')
    setTag('')
    setManagement(false)
    switchServer(item.id)
  }
  const remove = async (item: Server) => {
    if (!await confirmAction(`删除服务「${item.name}」及其所有项目中的模板、收藏和调用历史？`)) return
    void disconnect(item.id)
    update(old => {
      const bindings = { ...old.bindings }
      delete bindings[item.id]
      return {
        ...old, bindings, servers: old.servers.filter(other => other.id !== item.id),
        favorites: old.favorites.filter(id => id !== item.id && parseTarget(id)?.serverId !== item.id),
        templates: old.templates.filter(entry => entry.serverId !== item.id),
        history: old.history.filter(entry => entry.serverId !== item.id),
      }
    })
    setSelected(undefined)
  }
  const importConfig = async () => {
    try {
      const text = await importJson()
      if (!text) return
      const imported = importServers(text)
      const names = new Set(data.servers.map(item => item.name))
      for (const item of imported) {
        const base = item.name
        let suffix = 2
        while (names.has(item.name)) item.name = `${base.slice(0, 70)} (${suffix++})`
        names.add(item.name)
      }
      if (!await confirmAction(`导入 ${imported.length} 个服务？所有导入项默认停用。启用前请逐项检查程序、参数、变量及地址。`)) return
      update(old => ({ ...old, servers: [...old.servers, ...imported] }))
      setQuery('')
      setTag('')
      switchServer(imported[0].id)
      notify('已导入，请编辑并启用所需服务')
    } catch (error) { notify(describeError(error)) }
  }
  const exportConfig = async () => {
    try {
      if (await confirmAction('导出当前列表范围的服务配置？环境变量和请求头值将被遮盖，程序路径、启动参数和地址可能仍含隐私信息，请检查后再分享。')) {
        await exportText('mcp-servers.json', exportServers(visible))
      }
    } catch (error) { notify(describeError(error)) }
  }
  const chooseItem = (item: Item) => {
    setSelected({ serverId: server.id, kind, key: itemKey(kind, item), seq: ++serial.current })
  }
  const add = (transport: Server['transport']) => setEdit(newServer(transport))
  const showServices = foreground && section === 'services'
  const filtered = showServices ? visible.filter(item => (!tag || item.tags.includes(tag)) && matches(query, item.name, item.transport, ...item.tags))
    .sort((left, right) => Number(data.favorites.includes(right.id)) - Number(data.favorites.includes(left.id))) : []
  const tags = [...new Set(visible.flatMap(item => item.tags))]
  const list = showServices
    ? catalog[kind].filter(item => matches(filter, item.name, item.description, item.title, itemKey(kind, item))) : []
  const isBound = !!server && data.bindings[server.id]?.length > 0
  const allowed = !!server && inProject(data, server.id, projectId)
  const noEntries = <p className="mh-empty muted">没有符合条件的记录</p>
  return <div className="mh-root">
    <header className={`mh-top row mh-wrap${publishing ? ' mh-share-title' : ''}`}>
      <div className="grow"><h1>MCP 中心</h1>
        <p className="muted">{context.name || '全局工作区'} · {context.env}{!publishing && ` · ${online} 个服务在线`}</p></div>
      {!publishing && <><button title="导入 JSON" onClick={importConfig}><Upload />导入</button>
      <button title="脱敏导出 JSON" disabled={!visible.length} onClick={exportConfig}><Download />导出</button>
      <button className="primary" onClick={() => add('stdio')}><Plus />添加服务</button></>}
    </header>
    <nav className="mh-tabs">
      {(Object.keys(sections) as (keyof typeof sections)[]).map(tab => {
        const Icon = icons[tab]
        return <button key={tab} data-testid={tab === 'agents' ? 'agents-tab' : undefined}
          aria-pressed={section === tab} onClick={() => { setSection(tab); setQuery('') }}>
          <Icon />{sections[tab]}{tab === 'share' && sharing.published && <span className="mh-dot ready" />}</button>
      })}
    </nav>
    {section === 'agents' ? <Agents {...agents} sharedTools={sharing.published?.tools} sharingBusy={sharing.busy}
       authorization={{ ...sharing, openServices: () => setSection('services') }} /> : section === 'share' ? <Share {...sharing} openServices={() => setSection('services')} /> : section === 'services' ? <>
      {!data.servers.length ? <section className="mh-start stack">
        <h2>连接第一个 MCP 服务</h2><p className="muted">选择服务的运行方式。连接前会显示系统授权窗口。</p>
        <button className="mh-option" onClick={() => add('stdio')}><Terminal /><span className="grow"><strong>本地程序 · stdio</strong>
          <small>通过标准输入输出通信，支持工作目录和环境变量</small></span><ChevronRight /></button>
        <button className="mh-option" onClick={() => add('http')}><Globe /><span className="grow"><strong>网络服务 · Streamable HTTP</strong>
          <small>连接 HTTPS 或本机测试地址，可配置认证请求头</small></span><ChevronRight /></button>
        <button onClick={importConfig}><Upload />从 mcpServers 文件导入</button>
      </section> : <div className="mh-body">
        <aside className="mh-sidebar stack">
          <SearchBox query={query} change={setQuery} hint="搜索服务或标签" />
          <div className="row mh-wrap">
            <select aria-label="项目范围" value={management ? 'all' : 'project'} onChange={event => { setManagement(event.target.value === 'all'); setTag('') }}>
              <option value="project">当前可用</option><option value="all">管理全部</option></select>
            {!!tags.length && <select aria-label="筛选标签" value={tag} onChange={event => setTag(event.target.value)}>
              <option value="">全部标签</option>{tags.map(tag => <option key={tag}>{tag}</option>)}</select>}
          </div>
          <div className="mh-server-list">
            {filtered.map(item => {
              const state = connections[item.id]?.status ?? 'offline'
              return <button className="mh-option" aria-pressed={server?.id === item.id} key={item.id} onClick={() => switchServer(item.id)}>
                <span className={`mh-dot ${state}`} />
                <span className="grow"><strong>{item.name}</strong><small>{item.transport === 'http' ? 'HTTP' : 'stdio'} · {!item.enabled ? '已停用' : states[state]}</small></span>
                {data.favorites.includes(item.id) && <Star className="mh-star" />}
              </button>
            })}
            {!filtered.length && <p className="muted mh-empty">{!visible.length ? '当前项目没有服务，切换到「管理全部」可修改绑定。' : '未找到服务'}</p>}
          </div>
        </aside>
        {server && <main className="mh-work stack">
          <div className="row mh-wrap">
            <div className="grow"><h2>{server.name}</h2>
              <small className="muted">{server.transport === 'http' ? 'Streamable HTTP' : 'stdio'} · {server.timeout}s · {isBound ? '项目专属' : '全局共享'}{server.autoReconnect ? ' · 自动重连' : ''}</small></div>
            <button title="收藏服务" aria-label="收藏服务" onClick={() => favorite(server.id)}><Star className={data.favorites.includes(server.id) ? 'mh-star' : ''} /></button>
            <button title="编辑配置" onClick={async () => {
              if (!allowed && !await confirmAction('此服务属于其他项目。保存会将绑定改为当前项目或全局共享，确定编辑？')) return
              setEdit(server)
            }}><Pencil /></button>
            <button title="复制配置" onClick={() => setEdit({ ...server, id: uid(), name: `${server.name} 副本`, enabled: false })}><Copy /></button>
            <button title="删除服务" onClick={() => void remove(server)}><Trash2 /></button>
            {ready && <button disabled={!!connection.busy} title="刷新能力" onClick={() => void discover(server.id, connection.id, connection.identity!)}><RefreshCw /></button>}
            {ready || linking || waiting
              ? <button className="outline" onClick={() => void disconnect(server.id)}>{ready ? <Unplug /> : <CircleStop />}{ready ? '断开' : waiting ? '停止重连' : '取消连接'}</button>
              : <button className="primary" disabled={!server.enabled || !allowed} onClick={() => void connect(server)}><Plug />连接</button>}
          </div>
          {!!server.tags.length && <div className="row mh-wrap">{server.tags.map((tag, index) => <span className="mh-tag" key={index}>{tag}</span>)}</div>}
          {connection?.message && <p role="alert">{connection.message}</p>}
          {!ready && <div className="mh-offline stack">
            {waiting ? <><RefreshCw /><strong>等待第 {connection.retry?.attempt} / 3 次重连</strong>
              <p>本次等待 {connection.retry?.seconds} 秒，随后需要系统确认。不会重放上一次请求。</p></>
              : linking ? <><LoaderCircle className="mh-spin" /><strong>等待系统授权与 MCP 握手</strong></>
              : !allowed ? <><Link2 /><strong>已绑定其他项目</strong><p>仅可管理配置。要在此使用，请修改项目绑定。</p></>
                : !server.enabled ? <><Unplug /><strong>服务已停用</strong><button className="outline" onClick={() => setEdit(server)}>检查配置并启用</button></>
                  : <><Boxes /><strong>{target ? '已定位待打开的能力' : '连接后发现服务能力'}</strong>
                    <p>{target ? `${kindLabels[target.kind]} · ${target.key}，连接后可检查参数，再手动执行。` : '支持工具、资源、资源模板和提示词。请只连接可信服务。'}</p></>}
          </div>}
          {ready && <>
            <details><summary><span className="mh-good">已连接</span> {connection.identity?.serverInfo?.name} {connection.identity?.serverInfo?.version} · {connection.identity?.protocolVersion}</summary>
              {foreground && <pre>{JSON.stringify(connection.identity, null, 2)}</pre>}</details>
            <div className="mh-tabs">{kinds.map(type => {
              const Icon = kindIcons[type]
              return <button key={type} aria-pressed={kind === type} onClick={() => { setKind(type); setSelected(undefined); setFilter('') }}>
                <Icon />{kindLabels[type]} <span>{catalog[type].length}</span></button>
            })}</div>
            {connection.busy === 'refresh' && <span className="row muted"><LoaderCircle className="mh-spin" />正在发现服务能力…</span>}
            <div className={`mh-discovery ${target ? 'has-selection' : ''}`}>
              <div className="mh-list stack">
                <SearchBox query={filter} change={setFilter} hint={`搜索${kindLabels[kind]}`} />
                {list.map(item => {
                  const key = itemKey(kind, item)
                  const id = targetId({ serverId: server.id, kind, key })
                  return <div key={key} className="row mh-item" data-active={target?.key === key}>
                    <button className="grow" onClick={() => chooseItem(item)}><strong>{item.title || item.name}</strong>
                      <small>{item.title ? item.name : item.description || item.uri || item.uriTemplate || kindLabels[kind]}</small></button>
                    <button title="切换收藏" onClick={() => favorite(id)}><Star className={data.favorites.includes(id) ? 'mh-star' : ''} /></button>
                  </div>
                })}
                {!list.length && !connection.busy && <p className="muted mh-empty">{filter ? '无匹配项' : `未发现${kindLabels[kind]}`}</p>}
              </div>
              {target && current && <Invocation {...props} active={foreground} key={`${connection.id}-${target.seq}`} item={current} target={target}
                request={value => request(server.id, value)} busy={!!connection.busy} favorite={favorite} stop={() => void disconnect(server.id)} />}
              {target && !current && !connection.busy && <p className="muted">服务未返回该能力，请刷新后重试。</p>}
            </div>
          </>}
        </main>}
      </div>}
    </> : foreground && <section className="mh-records stack">
      <div className="row mh-wrap"><SearchBox query={query} change={setQuery} hint={`搜索${sections[section]}`} />
        {section === 'history' && !!history.length && <button onClick={async () => {
          if (await confirmAction('清空当前项目的 MCP 调用历史？')) update(old => ({ ...old, history: old.history.filter(entry => entry.projectId !== projectId) }))
        }}><Trash2 />清空历史</button>}</div>
      {section === 'favorites' && <>
        {favorites.filter(entry => matches(query, entry.server.name, entry.target?.key)).map(({ server, id, target }) =>
          <div className="row mh-record" key={id}><button className="grow" onClick={() => locate(id)}>
            <strong>{target?.key || server.name}</strong><small>{target ? `${server.name} · ${kindLabels[target.kind]}` : '服务'}</small></button>
            <button title="取消收藏" onClick={() => favorite(id)}><Star className="mh-star" /></button></div>)}
        {!favorites.some(entry => matches(query, entry.server.name, entry.target?.key)) && noEntries}
      </>}
      {section === 'templates' && <>
        {templates.filter(entry => matches(query, entry.name, entry.key)).map(entry =>
          <div className="row mh-record" key={entry.id}>
            <button className="grow" onClick={() => locate(entry.id)}><strong>{entry.name}</strong>
              <small>{servers.find(item => item.id === entry.serverId)?.name} · {entry.key}</small></button>
            <button title="首页快捷方式" aria-pressed={entry.shortcut} onClick={() => update(old => ({
              ...old, templates: old.templates.map(item => item.id === entry.id ? { ...item, shortcut: !item.shortcut } : item),
            }))}><Pin className={entry.shortcut ? 'mh-good' : ''} /></button>
            <button title="删除模板" onClick={async () => {
              if (await confirmAction('删除此模板和对应快捷方式？')) update(old => ({ ...old, templates: old.templates.filter(item => item.id !== entry.id) }))
            }}><Trash2 /></button>
          </div>)}
        {!templates.some(entry => matches(query, entry.name, entry.key)) && noEntries}
      </>}
      {section === 'history' && <>
        {history.filter(entry => matches(query, entry.key, entry.summary, servers.find(server => server.id === entry.serverId)?.name)).map(entry =>
          <div className="row mh-record" key={entry.id}>
            <div className="grow"><strong>{entry.key}</strong>
              <small>{new Date(entry.time).toLocaleString('zh-CN')} · {servers.find(item => item.id === entry.serverId)?.name} · {entry.duration} ms</small></div>
            <span className={entry.ok ? 'mh-good' : 'mh-error'}>{entry.summary}</span>
            <button title="回填参数，不会自动执行" onClick={() => switchServer(entry.serverId, entry, entry.input)}><Play />回填</button>
            <button title="删除记录" onClick={() => update(old => ({ ...old, history: old.history.filter(item => item.id !== entry.id) }))}><Trash2 /></button>
          </div>)}
        {!history.some(entry => matches(query, entry.key, entry.summary, servers.find(server => server.id === entry.serverId)?.name)) && noEntries}
      </>}
    </section>}
    {active && edit && <Editor initial={edit} context={context} bound={!!projectId && (data.bindings[edit.id]?.length > 0 || (!edit.name && !!projectId))}
      save={save} close={() => setEdit(undefined)} />}
  </div>
}

export default memo(function McpHub(props: McpProps) {
  const { projectId, env } = props.context
  return <Workspace key={JSON.stringify([projectId, env])} {...props} />
})
