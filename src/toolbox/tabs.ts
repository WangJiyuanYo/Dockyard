import type { ToolId } from './registry'
import type { Transfer } from './recognize'

export type Tab = { key: number; id: ToolId; ordinal: number; transfer?: Transfer }
export type Workspace = { tabs: Tab[]; current: Tab; next: number }

export function initialWorkspace(id: ToolId): Workspace {
  const current = { key: 1, id, ordinal: 1 }
  return { tabs: [current], current, next: 2 }
}

export function openTool(state: Workspace, tool: ToolId | Transfer, duplicate = false): Workspace {
  const id = typeof tool === 'string' ? tool : tool.id
  const matches = state.tabs.filter(tab => tab.id === id)
  const existing = state.current.id === id ? state.current : matches[0]
  if (typeof tool === 'string' && !duplicate && existing) return { ...state, current: existing }
  const ordinal = Math.max(0, ...matches.map(tab => tab.ordinal)) + 1
  const current: Tab = { key: state.next, id, ordinal }
  if (typeof tool !== 'string') current.transfer = tool
  return { tabs: [...state.tabs, current], current, next: state.next + 1 }
}

export function closeTab(state: Workspace, key: number): Workspace {
  const index = state.tabs.findIndex(tab => tab.key === key)
  if (index === -1 || state.tabs.length === 1) return state
  const tabs = state.tabs.filter(tab => tab.key !== key)
  const current = state.current.key === key ? tabs[index] ?? tabs[index - 1] : state.current
  return { ...state, tabs, current }
}
