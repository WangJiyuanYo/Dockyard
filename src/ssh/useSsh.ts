import { useLayoutEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import type { Project } from '../model'
import { documentVisible, onVisibilityChange } from '../visibility'
import { preferTarget, useSshTarget } from './target'
import { createWorkspace } from './workspace'

export function useSsh(project: Project | undefined, active: boolean) {
  const workspace = useMemo(() => createWorkspace(project), [project?.id, project?.env])
  const settings = useStore(workspace.store)
  const current = workspace.session
  const session = useStore(current.store)
  const requested = useSshTarget(state => state.requested)
  useLayoutEffect(() => () => { void workspace.dispose() }, [workspace])
  useLayoutEffect(() => workspace.activate(active), [workspace, active])
  useLayoutEffect(() => {
    if (active && requested) {
      workspace.selectTarget(requested)
      useSshTarget.setState({ requested: null })
    }
  }, [workspace, active, requested])
  useLayoutEffect(() => onVisibilityChange(() => {
    if (documentVisible()) void workspace.status()
  }), [workspace])

  return {
    ...settings, ...workspace.actions, session,
    disconnect: current.disconnect, refresh: current.refresh,
    prefer: () => preferTarget(current.target()),
    locked: !active || !!settings.task || session.phase === 'connecting' || session.phase === 'closing',
  }
}

export type Ssh = ReturnType<typeof useSsh>
