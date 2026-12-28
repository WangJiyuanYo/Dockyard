import { create } from 'zustand'

export type SshTarget = { session: string; host: string; port: number; user: string }

export const useSshTarget = create<{ targets: SshTarget[]; target: SshTarget | null; requested: string | null }>(() => ({
  targets: [], target: null, requested: null,
}))

export function registerTarget(target: SshTarget) {
  useSshTarget.setState(state => ({ targets: [...state.targets, target], target: state.target ?? target }))
}

export function preferTarget(session: string | undefined) {
  const target = useSshTarget.getState().targets.find(item => item.session === session)
  if (target) useSshTarget.setState({ target })
}

export function clearTarget(session: string) {
  useSshTarget.setState(state => {
    const targets = state.targets.filter(item => item.session !== session)
    return { targets, target: state.target?.session === session ? targets.at(-1) ?? null : state.target }
  })
}
