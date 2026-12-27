import { parseDocument, stringify } from 'yaml'

export function parseJson(input: string) {
  try {
    return JSON.parse(input)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const offset = Number(message.match(/position (\d+)/)?.[1] ?? input.length)
    const lines = input.slice(0, offset).split(/\r\n?|\n/)
    throw new Error(`JSON 语法错误，第 ${lines.length} 行，第 ${lines[lines.length - 1].length + 1} 列。${message}`)
  }
}

export function normalizedJson(input: string) {
  if (!input.trim()) return ''
  const value = JSON.parse(input, checkNumber)
  return JSON.stringify(value, (_, entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
  }, 2)
}

export function jsonTokens(input: string) {
  parseJson(input)
  return input.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g)!
}

export function formatJson(input: string, indent: number) {
  return formatJsonTokens(jsonTokens(input), indent)
}

export function formatJsonTokens(tokens: string[], indent: number) {
  if (!indent) return tokens.join('')
  let depth = 0
  let padding = 0
  const newline = () => {
    padding += depth * indent
    if (padding > 8 * 1024 * 1024) throw new Error('缩进内容过大，请切换到压缩模式')
    return '\n' + ' '.repeat(depth * indent)
  }
  return tokens.map((token, index) => {
    if (token === '{' || token === '[') {
      depth++
      return token + (['}', ']'].includes(tokens[index + 1]) ? '' : newline())
    }
    if (token === '}' || token === ']') {
      depth--
      return (['{', '['].includes(tokens[index - 1]) ? '' : newline()) + token
    }
    if (token === ',') return token + newline()
    if (token === ':') return ': '
    return token
  }).join('')
}

function checkNumber(_: string, value: unknown) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JSON 不支持无穷大或 NaN')
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new Error('整数超出安全范围，请将其写成字符串后再转换')
    }
  }
  return value
}

export function convertData(input: string, fromJson: boolean) {
  if (fromJson) return stringify(parseJson(input), checkNumber, { lineWidth: 0 })
  const document = parseDocument(input)
  const problem = document.errors[0] ?? document.warnings[0]
  if (problem) throw new Error(`YAML 解析失败，${problem.message}`)
  const data = document.toJS({ maxAliasCount: 50 })
  return JSON.stringify(data, checkNumber, 2)
}
