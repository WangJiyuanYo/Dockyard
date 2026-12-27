import { isObject, type Json } from './config'

function matches(type: string, value: unknown) {
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isObject(value)
  if (type === 'null') return value === null
  return typeof value === type
}

export function checkInput(root: Json, input: unknown): string {
  function check(schema: unknown, value: unknown, path: string, depth: number): string {
    if (schema === true) return ''
    if (schema === false) return `${path} 不允许此值`
    if (!isObject(schema) || depth > 64) throw new Error()
    const nested = (part: unknown, child: unknown = value, key?: string) =>
      check(part, child, key === undefined ? path : `${path}.${key}`, depth + 1)
    if (typeof schema.$ref === 'string') {
      if (!schema.$ref.startsWith('#/')) throw new Error()
      const target = schema.$ref.slice(2).split('/').reduce<unknown>((node, segment) => {
        const key = segment.replaceAll('~1', '/').replaceAll('~0', '~')
        return isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined
      }, root)
      const failure = nested(target)
      if (failure) return failure
    }
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (schema.type && !types.some(type => matches(type, value))) return `${path} 应为 ${types.join(' / ')}`
    const equal = (other: unknown) => JSON.stringify(other) === JSON.stringify(value)
    if (Array.isArray(schema.enum) && !schema.enum.some(equal)) return `${path} 不在允许的选项中`
    if (Object.hasOwn(schema, 'const') && !equal(schema.const)) return `${path} 与固定值不符`
    if (Array.isArray(schema.oneOf) && schema.oneOf.filter(part => !nested(part)).length !== 1) return `${path} 必须匹配一个分支`
    if (Array.isArray(schema.anyOf) && !schema.anyOf.some(part => !nested(part))) return `${path} 不匹配任何分支`
    if (Array.isArray(schema.allOf)) for (const part of schema.allOf) {
      const error = nested(part)
      if (error) return error
    }
    if (schema.not !== undefined && !nested(schema.not)) return `${path} 命中禁止的规则`
    if (schema.if !== undefined) {
      const branch = nested(schema.if) ? schema.else : schema.then
      if (branch !== undefined) {
        const error = nested(branch)
        if (error) return error
      }
    }
    if (typeof value === 'string') {
      const length = Array.from(value).length
      if (length < Number(schema.minLength) || length > Number(schema.maxLength)) return `${path} 文本长度超出限制`
      if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) return `${path} 格式不符`
    }
    if (typeof value === 'number') {
      if (value < Number(schema.minimum) || value > Number(schema.maximum) ||
        value <= Number(schema.exclusiveMinimum) || value >= Number(schema.exclusiveMaximum)) return `${path} 数值超出范围`
      if (schema.multipleOf && !Number.isInteger(value / Number(schema.multipleOf))) return `${path} 不是指定的倍数`
    }
    if (Array.isArray(value)) {
      if (value.length < Number(schema.minItems) || value.length > Number(schema.maxItems)) return `${path} 元素数量超出限制`
      if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size < value.length) return `${path} 存在重复项`
      for (const [index, item] of value.entries()) {
        const rule = Array.isArray(schema.items) ? schema.items[index] : schema.items
        const error = nested(rule ?? true, item, String(index))
        if (error) return error
      }
    }
    if (isObject(value)) {
      const size = Object.keys(value).length
      if (size < Number(schema.minProperties) || size > Number(schema.maxProperties)) return `${path} 字段数超出限制`
      const properties = isObject(schema.properties) ? schema.properties : {}
      if (Array.isArray(schema.required)) for (const key of schema.required) {
        if (!Object.hasOwn(value, key)) return `${path}.${key} 为必填项`
      }
      for (const [key, entry] of Object.entries(value)) {
        const rule = Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties
        const error = nested(rule ?? true, entry, key)
        if (error) return error
      }
    }
    return ''
  }
  return check(root, input, '$', 0)
}
