import { checkInput } from './validate'

self.onmessage = event => {
  const { schema, input } = event.data
  try {
    self.postMessage(checkInput(schema, input))
  } catch {
    self.postMessage('服务提供的 Schema 无法安全校验，请检查定义')
  }
}
