import * as Dialog from '@radix-ui/react-dialog'
import { Search, X, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { set } from './store'

export function Modal({ title, children, close = () => set({ modal: null }), wide = false }: {
  title: string; children: ReactNode; close?: () => void; wide?: boolean
}) {
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dy-overlay" />
      <Dialog.Content aria-describedby={undefined} className={`dy-modal stack ${wide ? 'wide' : ''}`}>
        <div className="row"><Dialog.Title className="grow">{title}</Dialog.Title>
          <Dialog.Close className="icon" aria-label="关闭"><X /></Dialog.Close></div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
export function Find({ value, change, hint }: { value: string; change: (text: string) => void; hint: string }) {
  return <div className="dy-find row"><Search size={14} /><input type="search" value={value} onChange={event => change(event.target.value)} placeholder={hint} /></div>
}
export function Heading({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="dy-heading row"><Icon size={16} /><h3 className="grow">{title}</h3>{children}</div>
}
export function Title({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return <div className="dy-title row"><div className="grow"><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children}</div>
}
export function Empty({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <div className="dy-empty stack"><Icon size={28} strokeWidth={1.4} />{children}</div>
}
