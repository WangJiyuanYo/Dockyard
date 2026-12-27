import { useLayoutEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import type { Project } from '../model'
import { documentVisible, onVisibilityChange } from '../visibility'
import { createWorkspace } from './workspace'

export function useSsh(project: Project | undefined, active: boolean) {
  const workspace = useMemo(() => createWorkspace(project), [project?.id, project?.env])
  const settings = useStore(workspace.store)
  const session = useStore(workspace.session.store)
  useLayoutEffect(() => () => { void workspace.dispose() }, [workspace])
  useLayoutEffect(() => workspace.activate(active), [workspace, active])
  useLayoutEffect(() => onVisibilityChange(() => {
    if (documentVisible()) void workspace.session.status()
  }), [workspace])

  return {
    ...settings, ...workspace.actions, session,
    disconnect: workspace.session.disconnect, refresh: workspace.session.refresh,
    locked: !active || !!settings.task || session.phase === 'connecting' || session.phase === 'closing',
  }
}

export type Ssh = ReturnType<typeof useSsh>
