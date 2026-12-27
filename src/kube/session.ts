import { create } from 'zustand'
import { validLabel, validNamespace, type Connection, type Scope } from './model'

type SessionScope = Scope & { session: string }
type Details = { label: string; serverVersion: string; clientVersion: string; environment: string }
export type KubeTarget = SessionScope & Details & { cluster: string }

export const useKubeSession = create<{ targets: KubeTarget[] }>(() => ({ targets: [] }))

export function publishTarget({ session, contexts }: Connection, scope: Scope | undefined, details: Details) {
  const context = contexts.find(item => item.name === scope?.context)
  if (!session.trim() || !context?.name.trim() || !scope || !validNamespace(scope.namespace) || !validLabel(details.label)) {
    clearTarget(session)
    return null
  }
  const target = { session, context: scope.context, namespace: scope.namespace }
  const { label, serverVersion, clientVersion, environment } = details
  const shared = { ...target, cluster: context.cluster, label, serverVersion, clientVersion, environment }
  useKubeSession.setState(({ targets }) => ({
    targets: targets.some(item => item.session === session)
      ? targets.map(item => item.session === session ? shared : item) : [...targets, shared],
  }))
  return target
}

export function renameTarget(session: string, label: string) {
  const { targets } = useKubeSession.getState()
  if (validLabel(label) && targets.some(item => item.session === session)) {
    useKubeSession.setState({ targets: targets.map(item => item.session === session ? { ...item, label } : item) })
  }
}

export function clearTarget(session: string) {
  const { targets } = useKubeSession.getState()
  if (!targets.some(item => item.session === session)) return
  useKubeSession.setState({ targets: targets.filter(item => item.session !== session) })
}
