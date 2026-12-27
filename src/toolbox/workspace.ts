import { createContext, useCallback, useContext, useState } from 'react'
import type { Transfer } from './recognize'

type PanelContext = {
  dark: boolean
  visible: boolean
  markDirty: () => void
  transfer?: Transfer
  send?: (text: string) => void
}

export const WorkspaceContext = createContext<PanelContext>({ dark: true, visible: true, markDirty: () => {} })

export function useInput() {
  const { transfer } = useContext(WorkspaceContext)
  return useField(transfer?.text ?? '')
}

export function useField<Value>(initial: Value) {
  const { markDirty } = useContext(WorkspaceContext)
  const [value, setValue] = useState(initial)
  const update = useCallback((next: Value) => {
    markDirty()
    setValue(next)
  }, [markDirty])
  return [value, update] as const
}
