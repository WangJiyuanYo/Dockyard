import {
  lazy, memo, Suspense, useEffect, useRef, useState, type ComponentType, type RefObject,
} from 'react'
import { ClipboardPaste, CopyPlus, LayoutGrid, Search, Star, X } from 'lucide-react'
import { confirmAction, notify } from '../bridge'
import { getTool, searchTools, tools } from './registry'
import { WorkspaceContext } from './workspace'
import { TransferDialog } from './TransferDialog'
import { closeTab, initialWorkspace, openTool, type Tab, type Workspace } from './tabs'
import './toolbox.css'

export type ToolboxProps = {
  openId: string
  active: boolean
  onSelect: (id: string) => void
  favorites: string[]
  onFavorite: (id: string) => void
}

const panels = new Map(tools.map(({ id }) => [
  id, lazy<ComponentType>(async () => ({ default: await getTool(id).load() })),
]))

function tabTitle(tab: Tab) {
  return getTool(tab.id).name + (tab.ordinal > 1 ? ` · ${tab.ordinal}` : '')
}

const ToolPanel = memo(function ToolPanel({ tab, dark, visible, dirty, send }: {
  tab: Tab; dark: boolean; visible: boolean; dirty: RefObject<Set<number>>
  send: (text: string) => void
}) {
  const Panel = panels.get(tab.id)!
  return <WorkspaceContext.Provider value={{ dark, visible, send, transfer: tab.transfer, markDirty: () => dirty.current.add(tab.key) }}>
    <Suspense fallback={<div className="tb-empty">正在加载工具…</div>}>
      <Panel />
    </Suspense>
  </WorkspaceContext.Provider>
})

export default function Toolbox({ openId, active, onSelect, favorites, onFavorite }: ToolboxProps) {
  const [workspace, setWorkspace] = useState(() => initialWorkspace(getTool(openId).id))
  const state = useRef(workspace)
  const dirty = useRef(new Set<number>())
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [starred, setStarred] = useState(false)
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== 'light')
  const selection = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const { current, tabs } = workspace
  const results = searchTools(query, favorites).filter(tool => !starred || favorites.includes(tool.id))

  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => setDark(root.dataset.theme !== 'light'))
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!active) {
      setMenu(false)
      setDraft(null)
      return
    }
    if (tools.some(tool => tool.id === openId) && openId !== state.current.current.id) {
      state.current = openTool(state.current, getTool(openId).id)
      setWorkspace(state.current)
    }
  }, [active, openId])

  useEffect(() => {
    if (active) selection.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, current.key])

  function change(next: Workspace) {
    const previous = state.current.current
    state.current = next
    setWorkspace(next)
    setMenu(false)
    if (previous.id !== next.current.id || openId !== next.current.id) onSelect(next.current.id)
  }

  function select(id: string, duplicate = false) {
    change(openTool(state.current, getTool(id).id, duplicate))
  }

  async function close(tab: Tab) {
    if (state.current.tabs.length === 1) return
    try {
      if ((tab.transfer || dirty.current.has(tab.key)) && !await confirmAction(`关闭「${tabTitle(tab)}」将丢失此标签中的内容，确定关闭吗？`)) return
    } catch {
      notify('无法确认关闭操作，已保留标签')
      return
    }
    const next = closeTab(state.current, tab.key)
    if (next !== state.current) {
      dirty.current.delete(tab.key)
      change(next)
    }
  }

  return (
    <div className="tb-root" onKeyDown={event => {
      if (event.key === 'Escape' && menu) setMenu(false)
    }}>
      {active && draft !== null && <TransferDialog initial={draft} close={() => setDraft(null)}
        open={transfer => {
          setDraft(null)
          change(openTool(state.current, transfer))
        }} />}
      {menu && <button className="tb-scrim" aria-label="收起工具列表" onClick={() => setMenu(false)} />}
      <aside className={`tb-rail${menu ? ' is-open' : ''}`} aria-label="工具列表">
        <div className="tb-search">
          <Search size={15} />
          <input ref={search} aria-label="搜索工具" placeholder="搜索工具" value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && results[0]) select(results[0].id)
              if (event.key === 'Escape' && query) {
                event.stopPropagation()
                setQuery('')
              }
            }} />
          {query && <button aria-label="清空搜索" onClick={() => { setQuery(''); search.current?.focus() }}><X size={14} /></button>}
        </div>
        <div className="tb-filter">
          <button aria-pressed={!starred} onClick={() => setStarred(false)}>全部工具</button>
          <button aria-pressed={starred} onClick={() => setStarred(true)}>已收藏</button>
        </div>
        <nav>
          {results.map(({ id, icon: Icon, name }) => {
            const favorite = favorites.includes(id)
            const label = favorite ? '取消收藏' : '收藏'
            return (
              <div key={id} className={`tb-item${current.id === id ? ' is-current' : ''}`}>
                <button aria-current={current.id === id ? 'true' : undefined} onClick={() => select(id)}>
                  <Icon size={16} />{name}
                </button>
                <button aria-label={label + name} title={label} aria-pressed={favorite} onClick={() => onFavorite(id)}>
                  <Star size={14} fill={favorite ? 'currentColor' : 'none'} />
                </button>
              </div>
            )
          })}
          {!results.length && <div className="tb-empty">
            {query ? '没有匹配的工具' : '点击工具旁的星标即可收藏'}
            <button onClick={() => { setStarred(false); setQuery('') }}>查看全部工具</button>
          </div>}
        </nav>
      </aside>
      <div className="tb-stage">
        <div className="tb-bar">
          <button className="tb-launcher" aria-label="选择工具" aria-expanded={menu}
            onClick={() => { setMenu(true); requestAnimationFrame(() => search.current?.focus()) }}>
            <LayoutGrid size={16} />
          </button>
          <div className="tb-tabs" aria-label="已打开的工具">
            {tabs.map(tab => {
              const selected = current.key === tab.key
              const Icon = getTool(tab.id).icon
              return (
                <div key={tab.key} className={`tb-tab${selected ? ' is-current' : ''}`} ref={selected ? selection : undefined}>
                  <button aria-pressed={selected} onClick={() => change({ ...workspace, current: tab })}>
                    <Icon size={15} />{tabTitle(tab)}
                  </button>
                  {tabs.length > 1 && <button aria-label={`关闭${tabTitle(tab)}`} title="关闭标签" onClick={() => void close(tab)}><X size={13} /></button>}
                </div>
              )
            })}
          </div>
          <button title="在新标签中打开当前工具" aria-label="在新标签中打开当前工具" onClick={() => select(current.id, true)}>
            <CopyPlus size={16} />
          </button>
          <button className="tb-smart" aria-label="智能识别" aria-haspopup="dialog" title="粘贴文本，智能识别工具"
            onClick={() => setDraft('')}>
            <ClipboardPaste size={15} /><span>智能识别</span>
          </button>
        </div>
        {tabs.map(tab => {
          const selected = tab.key === current.key
          return (
            <section key={tab.key} className="tb-page" hidden={!selected} aria-label={tabTitle(tab)}>
              <ToolPanel tab={tab} dark={dark} visible={active && selected} dirty={dirty} send={setDraft} />
            </section>
          )
        })}
      </div>
    </div>
  )
}
