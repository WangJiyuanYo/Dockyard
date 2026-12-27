import { create } from 'zustand'

export type SshTarget = { session: string; host: string; port: number; user: string }

export const useSshTarget = create<{ target: SshTarget | null }>(() => ({ target: null }))

export function clearTarget(session: string) {
  if (useSshTarget.getState().target?.session === session) useSshTarget.setState({ target: null })
}
