import { isObject, type Json } from './config'
import type { Kind } from './model'

export type Item = {
  name: string
  description?: string
  title?: string
  uri?: string
  uriTemplate?: string
  mimeType?: string
  inputSchema?: Json
  outputSchema?: Json
  arguments?: { name: string; description?: string; required?: boolean }[]
  annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean }
}
export type Catalog = Record<Kind, Item[]>
export const emptyCatalog: Catalog = { tool: [], resource: [], prompt: [], template: [] }
export const itemKey = (kind: Kind, item: Item) =>
  kind === 'resource' ? item.uri! : kind === 'template' ? item.uriTemplate! : item.name

export function schemaFor(item: Item, kind: Kind): Json {
  if (kind === 'tool') return item.inputSchema ?? { type: 'object' }
  const fields = kind === 'prompt' ? item.arguments ?? [] :
    Array.from((item.uriTemplate ?? '').matchAll(/\{([^{}]+)\}/g), match => ({
      name: match[1], description: 'URI 参数', required: true,
    }))
  return {
    type: 'object', additionalProperties: false,
    properties: Object.fromEntries(fields.map(field => [field.name, { type: 'string', description: field.description, minLength: field.required ? 1 : 0 }])),
    required: fields.filter(field => field.required).map(field => field.name),
  }
}

export function fieldsOf(schema: Json) {
  return Object.entries(isObject(schema.properties) ? schema.properties : {}).map(([name, definition]) => ({
    name, definition: isObject(definition) ? definition : {},
    required: Array.isArray(schema.required) && schema.required.includes(name),
  }))
}

export function initialInput(schema: Json) {
  return Object.fromEntries(fieldsOf(schema).filter(field =>
    field.definition.default !== undefined && !/\{\{|\$\{/.test(JSON.stringify(field.definition.default)),
  ).map(field => [field.name, field.definition.default]))
}

export function requestFor(kind: Kind, key: string, input: Json) {
  if (kind === 'tool') return { method: 'tools/call', name: key, arguments: input }
  if (kind === 'prompt') return { method: 'prompts/get', name: key, arguments: input }
  if (kind === 'resource') return { method: 'resources/read', uri: key }
  const uri = key.replace(/\{([^{}]+)\}/g, (_, field: string) => {
    if (!/^[\w.-]+$/.test(field) || !Object.hasOwn(input, field)) throw new Error('该 URI 模板需要简单的 {参数名} 表达式')
    return encodeURIComponent(String(input[field]))
  })
  return { method: 'resources/read', uri }
}

export function validate(schema: Json, input: Json) {
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL('./validate.worker.ts', import.meta.url), { type: 'module' })
    const timer = window.setTimeout(() => finish('Schema 校验超时，已停止请求'), 3000)
    function finish(error?: string) {
      window.clearTimeout(timer)
      worker.terminate()
      if (error) reject(new Error(error))
      else resolve()
    }
    worker.onmessage = event => finish(event.data)
    worker.onerror = () => finish('无法启动参数校验，请检查工作台版本')
    worker.postMessage({ schema, input })
  })
}
