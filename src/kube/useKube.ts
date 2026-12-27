import { useLayoutEffect, useState } from 'react'
import { useStore } from 'zustand'
import type { Project } from '../model'
import { createWorkspace } from './workspace'

export type { Execution } from './controller'

export function useKube(project: Project | undefined, active: boolean) {
  const [workspace] = useState(() => createWorkspace(project))
  const { connections, selected } = useStore(workspace.store)
  const state = useStore(selected.store)
  useLayoutEffect(() => () => workspace.dispose(), [workspace])
  useLayoutEffect(() => workspace.activate(active), [workspace, active])
  return { ...state, ...selected.actions, connections, selected, ...workspace.actions }
}
