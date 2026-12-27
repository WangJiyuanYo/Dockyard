import { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { pinyin } from 'pinyin-pro'
import { Bookmark, Box, Code2, FileCode2, Folder, FolderOpen, History, LayoutDashboard, Link2, Network, PlugZap, ScanText, Search, Send, Server, Settings, ShipWheel, SquareTerminal, Terminal, Vault, Workflow, type LucideIcon } from 'lucide-react'
import { addProject } from './Projects'
import { current, focusItem, launch, navigate, openMcp, openRun, openTool, set, switchProject, update, useStore } from './store'
import { mcpEntries } from './mcp/model'
import { runEntries, runHistory } from './runner/model'
import { tools } from './toolbox/registry'
import { suggestions } from './suggestions'

type Entry = { id: string; title: string; category: string; action: () => void; icon: LucideIcon; extra?: string; prefix?: string }
export type Discovered = { id: string; name: string; detail: string }
function searchable(value: string) {
  const plain = value.toLowerCase()
  if (!/\p{Script=Han}/u.test(plain)) return plain
  const syllables = pinyin(plain, { toneType: 'none', type: 'array' })
  return `${plain} ${syllables.join('')} ${syllables.map(word => word[0]).join('')}`
}
export function rank(text: string, query: string) {
  if (!query) return 0
  const position = text.indexOf(query)
  if (position !== -1) return position === 0 ? 100 : 80 - Math.min(position, 40)
  let cursor = -1
  for (const char of query) {
    cursor = text.indexOf(char, cursor + 1)
    if (cursor === -1) return -1
  }
  return 30 - Math.min(30, cursor / 2)
}
export default function Palette({ discovered }: { discovered: Discovered[] }) {
  const { data, prefix, info } = useStore()
  const [query, search] = useState(prefix)
  const [index, select] = useState(0)
  const entries = useMemo(() => {
    const project = current(data)
    const items: Entry[] = [
      { id: 'add', title: '添加项目', category: '工作区', action: addProject, icon: FolderOpen },
      { id: 'home', title: '工作台', category: '导航', action: () => navigate('home'), icon: LayoutDashboard },
      { id: 'mcp', title: 'MCP 中心', category: '导航', action: () => navigate('mcp'), icon: PlugZap, prefix: '/' },
      { id: 'mcp-share', title: 'MCP 对外共享', category: '本机', extra: 'Server 分享 发布 网关', action: () => openMcp('dockyard:share'), icon: PlugZap, prefix: '/' },
      { id: 'mcp-agents', title: 'MCP 常驻 Agent', category: '本机', extra: 'Server 授权 令牌 白名单 自动启动', action: () => openMcp('dockyard:agents'), icon: PlugZap, prefix: '/' },
      { id: 'kube', title: 'Kubernetes', category: '集群', extra: 'k8s kubectl kubctl kubeconfig KubeSphere Pod 多集群 连接 容器 版本管理 自动匹配', action: () => navigate('kube'), icon: ShipWheel },
      { id: 'ssh', title: 'SSH 服务器', category: '远程', extra: 'Linux 连接 密钥 密码 Java JVM jar 应用 端口 路径 Docker 容器 compose 服务', action: () => navigate('ssh'), icon: Server },
      { id: 'settings', title: '设置与主题', category: '偏好', action: () => navigate('settings'), icon: Settings },
      { id: 'privacy', title: '私密空间 · 凭据库', category: '本机', extra: '用户名 密码 账号 连接信息 密钥 私钥 vault 保险箱', action: () => focusItem('privacy', ''), icon: Vault },
      { id: 'mask', title: '文本脱敏与还原', category: '私密空间', extra: '隐私 屏蔽 日志 Magpie mask redact', action: () => focusItem('privacy', 'mask'), icon: ScanText },
      { id: 'ports', title: '端口管理', category: '本机', extra: 'port tcp udp pid kill 端口占用 结束进程', action: () => navigate('ports'), icon: Network },
      { id: 'http', title: 'HTTP 调试', category: project ? '项目' : '临时请求', extra: 'api 请求 接口', action: () => navigate('http'), icon: Send },
      { id: 'services', title: '服务编排', category: '项目', extra: '一键启动 服务组 services', action: () => navigate('services'), icon: Workflow },
    ]
    for (const item of data.projects) items.push({ id: item.id, title: item.name, category: '项目', extra: [item.path, item.group, ...item.tags].join(' '), action: () => switchProject(item.id), icon: Folder, prefix: '@' })
    for (const tool of tools) items.push({ id: tool.id, title: tool.name, category: '开发工具', extra: tool.keywords, action: () => openTool(tool.id), icon: tool.icon })
    const allTools = new Map([...discovered, ...mcpEntries(data.mcp, data.current)].map(item => [item.id, item]))
    for (const item of allTools.values()) items.push({ id: `mcp:${item.id}`, title: item.name, category: item.detail, prefix: '/', action: () => openMcp(item.id), icon: PlugZap })
    for (const item of data.mcp.history.filter(entry => entry.projectId === data.current).slice(0, 20))
      items.push({ id: `call:${item.id}`, title: item.summary, category: 'MCP 历史', prefix: '/', action: () => openMcp(item.id), icon: History })
    if (project) {
      for (const item of project.requests ?? []) items.push({ id: item.id, title: item.name, category: `HTTP · ${item.method}`, action: () => focusItem('http', item.id), icon: Send })
      for (const item of project.servicePlans ?? []) items.push({ id: item.id, title: item.name, category: '服务编排', prefix: '>', action: () => focusItem('services', item.id), icon: Workflow })
      for (const item of project.snippets ?? []) items.push({ id: item.id, title: item.name, category: item.group || '项目片段', prefix: ':', action: () => set({ page: 'snippets', highlight: item.id }), icon: FileCode2 })
      items.push({ id: 'snippets', title: '项目片段', category: '导航', prefix: ':', action: () => navigate('snippets'), icon: FileCode2 })
      items.push({ id: 'save', title: '保存工作现场', category: '工作区', action: () => set({ modal: 'save' }), icon: Bookmark, prefix: '#' })
      items.push({ id: 'run', title: '运行中心', category: '命令', action: () => openRun(), icon: SquareTerminal, prefix: '>' })
      for (const [kind, title, icon] of [['idea', 'IntelliJ IDEA', Box], ['code', 'VS Code', Code2], ['terminal', 'Windows Terminal', Terminal], ['folder', '文件资源管理器', FolderOpen]] as const)
        items.push({ id: kind, title, category: '打开', action: () => void launch(kind), icon, prefix: '>' })
      for (const entry of project.snapshots) items.push({ id: entry.id, title: entry.name, extra: entry.work.task, category: '工作现场', prefix: '#', action: () => set({ page: 'history', highlight: entry.id }), icon: History })
      for (const item of project.resources) items.push({ id: item.id, title: item.name, category: item.group, action: () => void launch('resource', item.target), icon: Link2 })
      for (const item of runEntries(data.runner, project.id)) items.push({ id: item.id, title: item.name, category: item.detail, action: () => openRun(item.id), icon: Terminal, prefix: '>' })
      for (const item of suggestions(project.id, info)) items.push({ id: item.id, title: item.name, category: item.group, action: () => openRun(item.id), icon: Terminal, prefix: '>' })
      for (const item of runHistory(data.runner, project.id).slice(0, 25)) items.push({ id: item.id, title: item.name, category: item.summary, action: () => openRun(item.id), icon: History, prefix: '>' })
    }
    return items.map(item => ({ ...item, search: searchable(`${item.title} ${item.extra ?? ''} ${item.category}`.slice(0, 350)), order: data.recent.indexOf(item.id) }))
  }, [data, discovered, info])
  const category = /^[@>/#:]/.test(query) ? query[0] : ''
  const term = query.slice(category.length).trim().toLowerCase()
  const results = entries.filter(item => !category || item.prefix === category)
    .map(item => ({ ...item, score: rank(item.search, term) })).filter(item => item.score >= 0)
    .sort((left, right) => right.score - left.score || (left.order < 0 ? 100 : left.order) - (right.order < 0 ? 100 : right.order)).slice(0, 80)
  const run = (item?: Entry) => {
    if (!item) return
    update({ recent: [item.id, ...data.recent.filter(key => key !== item.id)].slice(0, 40) })
    set({ modal: null })
    item.action()
  }
  useEffect(() => { document.getElementById(`dy-result-${index}`)?.scrollIntoView({ block: 'nearest' }) }, [index, query])
  return <Dialog.Root open onOpenChange={() => set({ modal: null })}><Dialog.Portal>
    <Dialog.Overlay className="dy-overlay" />
    <Dialog.Content aria-describedby={undefined} className="dy-modal dy-palette">
      <Dialog.Title className="sr-only">全局命令面板</Dialog.Title>
      <div className="row"><Search size={18} /><input autoFocus className="grow" value={query} placeholder="搜索项目、工具、命令和现场…" onChange={event => { search(event.target.value); select(0) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !results.length) return
          if (event.key === 'Enter') run(results[index])
          if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault()
            select((index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
          }
        }} /><kbd>Esc</kbd></div>
      <div className="dy-scroll">{results.map((item, position) => <button id={`dy-result-${position}`} key={item.id} className={position === index ? 'selected' : ''} onMouseMove={() => select(position)} onClick={() => run(item)}>
        <item.icon size={16} /><span className="grow truncate">{item.title}</span><small className="truncate">{item.category}</small>
      </button>)}{!results.length && <div className="dy-hint">没有匹配的操作</div>}</div>
      <div className="row">{['@ 项目', '> 命令', '/ MCP', '# 现场', ': 片段'].map(label => <button key={label} onMouseDown={event => event.preventDefault()} onClick={() => { search(label[0]); select(0) }}>{label}</button>)}</div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
