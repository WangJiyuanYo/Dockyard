import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ScanText } from 'lucide-react'
import { desktop, notify } from '../bridge'
import { current, useStore } from '../store'
import { Modal } from '../ui'
import { onVisibilityChange } from '../visibility'
import { errorText, forget, request, scopeFor, type Preview, type Scope } from './model'

const MaskPanel = lazy(() => import('./MaskPanel'))

type Props = { getText: () => string; title: string; disabled?: boolean; echoes?: string[] }
function MaskDialog({ getText, title, disabled, scope, echoes }: Props & { scope: Scope }) {
  const [result, show] = useState<Preview>()
  const [busy, wait] = useState(false)
  const generation = useRef(0)
  useEffect(() => {
    const stop = onVisibilityChange(() => {
      if (document.documentElement.hasAttribute('data-tray')) {
        generation.current++
        show(undefined)
        wait(false)
      }
    })
    return () => { generation.current++; stop() }
  }, [])
  useEffect(() => () => forget(result?.session), [result])
  async function preview() {
    if (busy) return
    const token = ++generation.current
    wait(true)
    try {
      const text = getText()
      const data = await request<Preview>(scope, 'mask', {
        text, detect: true, echoes: echoes?.filter(value => text.includes(value)),
      })
      if (token === generation.current) show(data)
      else forget(data.session)
    } catch (error) { if (token === generation.current) notify(errorText(error)) }
    finally { if (token === generation.current) wait(false) }
  }
  return <>
    <button className="icon" type="button" title={title} aria-label={title} disabled={disabled || busy} onClick={() => void preview()}><ScanText /></button>
    {result && <Modal title={title} wide close={() => show(undefined)}>
      <Suspense fallback={<small>正在打开…</small>}><MaskPanel scope={scope} initial={result} close={() => show(undefined)} /></Suspense>
    </Modal>}
  </>
}

export function MaskButton(props: Props) {
  const projectId = useStore(state => state.data.current)
  const environment = useStore(state => current(state.data)?.env)
  const scope = scopeFor(projectId && environment ? { id: projectId, env: environment } : undefined)
  return desktop ? <MaskDialog {...props} scope={scope} key={`${projectId}-${environment}`} /> : null
}
