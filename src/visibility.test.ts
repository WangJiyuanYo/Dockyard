import { afterEach, expect, it, vi } from 'vitest'
import { documentVisible, onVisibilityChange, setTrayHidden } from './visibility'

afterEach(() => vi.unstubAllGlobals())

it('托盘隐藏优先于仍显示可见的 WebView，恢复时尊重最小化状态', () => {
  const flags = new Set<string>()
  const page = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: {
      hasAttribute: (key: string) => flags.has(key),
      toggleAttribute: (key: string, enabled: boolean) => enabled ? flags.add(key) : flags.delete(key),
    },
  })
  vi.stubGlobal('document', page)
  const states: boolean[] = []
  const stop = onVisibilityChange(() => states.push(documentVisible()))
  expect(documentVisible()).toBe(true)
  setTrayHidden(true)
  setTrayHidden(true)
  expect(documentVisible()).toBe(false)
  page.visibilityState = 'hidden'
  setTrayHidden(false)
  expect(documentVisible()).toBe(false)
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  stop()
  setTrayHidden(true)
  expect(states).toEqual([false, false, true])
})
