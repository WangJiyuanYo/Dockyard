import { useSyncExternalStore } from 'react'

const trayChange = 'dockyard-tray-change'

export function setTrayHidden(hidden: boolean) {
  const root = document.documentElement
  if (root.hasAttribute('data-tray') === hidden) return
  root.toggleAttribute('data-tray', hidden)
  document.dispatchEvent(new Event(trayChange))
}

export function documentVisible() {
  return typeof document === 'undefined' ||
    (document.visibilityState === 'visible' && !document.documentElement.hasAttribute('data-tray'))
}

export function onVisibilityChange(change: () => void) {
  document.addEventListener('visibilitychange', change)
  document.addEventListener(trayChange, change)
  return () => {
    document.removeEventListener('visibilitychange', change)
    document.removeEventListener(trayChange, change)
  }
}

export function useDocumentVisible() {
  return useSyncExternalStore(onVisibilityChange, documentVisible, documentVisible)
}
