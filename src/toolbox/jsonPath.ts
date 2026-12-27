import { formatJsonTokens, jsonTokens } from './data'

const wildcard = Symbol('array items')
type Step = string | number | typeof wildcard
const blocked = new Set(['__proto__', 'constructor', 'prototype'])

function quotedKey(literal: string): string {
  if (literal.startsWith("'")) {
    const body = literal.slice(1, -1).replace(/\\.|"/g, part => {
      if (part === "\\'") return "'"
      return part === '"' ? '\\"' : part
    })
    literal = `"${body}"`
  }
  try {
    return JSON.parse(literal)
  } catch {
    throw new Error('键名转义有误，请按 JSON 字符串规则转义引号、反斜杠和特殊字符')
  }
}

export function parsePath(input: string) {
  const path = input.trim()
  if (!path) throw new Error('请输入提取路径，使用 $ 选择根节点')
  if (path.length > 4096) throw new Error('路径不能超过 4,096 个字符')
  const steps: Step[] = []
  const field = /(?:[\p{ID_Start}_$]|\\[.\\[\]])(?:[\p{ID_Continue}$-]|\\[.\\[\]])*/uy
  const bracket = /\[\s*(\*|0|[1-9]\d*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\]/y
  let offset = path.startsWith('$') ? 1 : 0
  while (offset < path.length) {
    if (steps.length >= 128) throw new Error('路径不能超过 128 段')
    let step: Step
    if (path[offset] === '[') {
      bracket.lastIndex = offset
      const match = bracket.exec(path)
      if (!match) throw new Error(`路径第 ${offset + 1} 位的方括号内只支持非负整数、* 或带引号的键名`)
      const token = match[1]
      if (token === '*') step = wildcard
      else if (/^\d/.test(token)) {
        step = Number(token)
        if (!Number.isSafeInteger(step)) throw new Error('数组下标过大')
      } else step = quotedKey(token)
      offset = bracket.lastIndex
    } else {
      if (path[offset] === '.') offset++
      else if (offset) throw new Error(`路径第 ${offset + 1} 位应为 . 或 [`)
      field.lastIndex = offset
      const match = field.exec(path)
      if (!match) throw new Error(`路径第 ${offset + 1} 位缺少有效键名，特殊键请写成 ["键名"]`)
      step = match[0].replace(/\\(.)/g, '$1')
      offset = field.lastIndex
    }
    if (typeof step === 'string' && blocked.has(step)) throw new Error('不允许访问原型相关的键名')
    steps.push(step)
  }
  return steps
}

function indexValues(tokens: string[]) {
  const after = new Uint32Array(tokens.length)
  const stack: number[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === '[' || token === '{') stack.push(index)
    else if (token === ']' || token === '}') after[stack.pop()!] = index + 1
    else after[index] = index + 1
  }
  return after
}

export function createJsonQuery(source: string) {
  const tokens = jsonTokens(source)
  const after = indexValues(tokens)
  function select(start: number, step: Step, matches: number[]) {
    const end = after[start] - 1
    if (typeof step === 'string') {
      if (tokens[start] !== '{') return '需要对象才能读取键名'
      let found: number | undefined
      for (let key = start + 1; key < end;) {
        const value = key + 2
        if (JSON.parse(tokens[key]) === step) found = value
        key = after[value] + 1
      }
      if (found === undefined) return '未找到指定的键'
      matches.push(found)
      return
    }
    if (tokens[start] !== '[') return '需要数组才能使用下标或 [*]'
    let index = 0
    for (let value = start + 1; value < end; value = after[value] + 1) {
      if (step === wildcard) matches.push(value)
      else if (index === step) {
        matches.push(value)
        return
      }
      index++
    }
    if (step !== wildcard) return `数组下标越界，当前数组有 ${index} 项`
  }

  return (path: string, indent = 2) => {
    let matches = [0]
    let multiple = false
    for (const [index, step] of parsePath(path).entries()) {
      const next: number[] = []
      for (const start of matches) {
        const problem = select(start, step, next)
        if (problem && !multiple) throw new Error(`路径第 ${index + 1} 段${problem}`)
      }
      if (step === wildcard) multiple = true
      matches = next
    }
    if (!multiple) {
      const start = matches[0]
      const result = start === 0 ? tokens : tokens.slice(start, after[start])
      return { value: formatJsonTokens(result, indent), count: 1 }
    }
    const result = ['[']
    for (const start of matches) {
      if (result.length > 1) result.push(',')
      for (let index = start; index < after[start]; index++) result.push(tokens[index])
    }
    result.push(']')
    return { value: formatJsonTokens(result, indent), count: matches.length }
  }
}
