import { describe, expect, it } from 'vitest'
import { convertData, formatJson, normalizedJson } from './data'
import { base64, digest, urlCodec } from './encoding'
import { dateInput, parseTimestamp, uuidBatch } from './generate'
import { compareLines } from './lines'
import { evaluate } from './matches'
import { getTool, searchTools, tools } from './registry'
import { closeTab, initialWorkspace, openTool } from './tabs'

describe('工具注册、检索和标签', () => {
  it('公开轻量元数据，每个入口都能加载', async () => {
    expect(tools.map(tool => tool.id)).toEqual(expect.arrayContaining([
      'json', 'json-path', 'json-diff', 'yaml', 'base64', 'url', 'jwt', 'timestamp', 'uuid', 'hash', 'regex', 'diff',
    ]))
    expect(new Set(tools.map(tool => tool.id)).size).toBe(tools.length)
    for (const tool of tools) {
      expect(tool).not.toHaveProperty('load')
      expect(await getTool(tool.id).load()).toBeTypeOf('function')
    }
    expect(getTool('missing').id).toBe('json')
  })

  it('JSON 对比规范化嵌套键，保留数组顺序并拒绝精度丢失', () => {
    expect(normalizedJson('{"z":{"y":2,"a":1},"a":0}')).toEqual(normalizedJson('{"a":0,"z":{"a":1,"y":2}}'))
    expect(normalizedJson('[1,2]')).not.toEqual(normalizedJson('[2,1]'))
    expect(() => normalizedJson('9007199254740993')).toThrow()
  })

  it('支持多个关键词和收藏优先，搜索不改变注册顺序', () => {
    expect(searchTools(' JsON  转换 ', []).map(tool => tool.id)).toEqual(['yaml'])
    expect(searchTools('编码', ['url']).map(tool => tool.id)).toEqual(['url', 'base64'])
    expect(searchTools('token 过期', []).map(tool => tool.id)).toEqual(['jwt'])
    expect(searchTools('jsonpath 数组', []).map(tool => tool.id)).toEqual(['json-path'])
    expect(searchTools('不存在', [])).toEqual([])
    expect(tools[0].id).toBe('json')
  })

  it('同工具的独立标签不共用身份，关闭后不复用旧键', () => {
    const initial = initialWorkspace('json')
    const split = openTool(initial, 'json', true)
    expect(split.current.ordinal).toBe(2)
    expect(openTool(split, 'json').current).toEqual(split.current)
    const next = openTool(split, 'diff')
    const closed = closeTab(next, split.current.key)
    expect(closed.current).toEqual(next.current)
    expect(openTool(closed, 'json').current).toEqual(initial.current)
    expect(openTool(closed, 'json', true).current.key).toBeGreaterThan(next.current.key)
    expect(closeTab(closed, next.current.key).current).toEqual(initial.current)
    expect(closeTab(initial, initial.current.key)).toBe(initial)
  })
})

describe('结构化数据', () => {
  it('保留长整数、重复键、转义、数字原文与空容器', () => {
    const compact = String.raw`{"id":9007199254740993,"id":1.20e+2,"x":"\\\" :,[]","nested":[{},[]]}`
    const formatted = formatJson(compact, 2)
    expect(formatted).toContain('\n  "id": 9007199254740993,')
    expect(formatJson(formatted, 0)).toBe(compact)
    expect(formatJson(' [true,null,false] ', 4)).toBe('[\n    true,\n    null,\n    false\n]')
  })

  it('定位 JSON 错误，处理多行和不完整输入', () => {
    expect(() => formatJson('{\n"x":\n}', 2)).toThrow(/第 3 行/)
    expect(() => formatJson('[1,', 2)).toThrow(/第 1 行/)
  })

  it('保持 YAML 的字符串、布尔值和空值', () => {
    const value = { name: '开发坞', versions: ['01', 'false'], ok: true, note: null }
    expect(JSON.parse(convertData(convertData(JSON.stringify(value), true), false))).toEqual(value)
    expect(() => convertData('a: 1\na: 2', false)).toThrow(/YAML/)
    expect(() => convertData('n: .inf', false)).toThrow(/JSON/)
  })

  it('跨格式转换时拒绝不安全整数，并阻止缩进过度膨胀', () => {
    expect(() => convertData('{"id":9007199254740993}', true)).toThrow(/整数/)
    expect(() => convertData('id: 9007199254740993', false)).toThrow(/整数/)
    const deep = '['.repeat(2100) + ']'.repeat(2100)
    expect(() => formatJson(deep, 4)).toThrow(/压缩模式/)
    expect(formatJson(deep, 0)).toBe(deep)
  })
})

describe('编码与摘要', () => {
  it('支持 UTF-8、Base64URL、长文本及无填充解码', () => {
    const value = '\uFEFF开发坞 🚢\n'.repeat(1000)
    for (const safe of [true, false]) {
      const encoded = base64(value, false, safe)
      expect(base64(encoded, true, safe)).toBe(value)
      if (safe) expect(encoded).not.toMatch(/[+/=]/)
    }
    expect(base64('Y Q', true)).toBe('a')
    expect(() => base64('%%', true)).toThrow(/Base64/)
    expect(() => base64('/w==', true)).toThrow(/UTF-8/)
  })

  it('区分完整地址与 URI 参数', () => {
    const value = 'https://example.org/?q=开发+工具&x=1'
    expect(urlCodec(value, false)).toContain('%3Fq%3D')
    expect(urlCodec(value, false, true)).toContain('?q=')
    expect(urlCodec(urlCodec(value, false), true)).toBe(value)
    expect(() => urlCodec('%FF', true)).toThrow(/URL/)
  })

  it('按 UTF-8 生成十六进制摘要', async () => {
    await expect(digest('abc', 'SHA-256')).resolves.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('时间与 UUID', () => {
  it('保留零值、负数和毫秒精度', () => {
    expect(parseTimestamp('0', 'ms')).toBe(0)
    expect(parseTimestamp('-1.025', 's')).toBe(-1025)
    expect(parseTimestamp('1.1', 'ms')).toBeNull()
    expect(parseTimestamp('', 's')).toBeNull()
    expect(parseTimestamp('999999999999999999', 'ms')).toBeNull()
    expect(dateInput(-1, true)).toBe('1969-12-31T23:59:59.999')
    expect(Date.parse(dateInput(123, false))).toBe(123)
  })

  it('生成指定数量的 UUID v4，拒绝非法数量', () => {
    const batch = uuidBatch(20)
    expect(new Set(batch).size).toBe(20)
    for (const id of batch) expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    for (const count of [0, 1.1, 1001]) expect(() => uuidBatch(count)).toThrow()
  })
})

describe('正则与行对比', () => {
  it('列出捕获组、首个匹配和错误', () => {
    const pattern = { source: '(a)(b)?', flags: 'i', text: 'AaB' }
    expect(evaluate(pattern).matches).toEqual([{ start: 0, value: 'A', groups: ['A', undefined] }])
    expect(evaluate({ ...pattern, flags: 'ig' }).matches).toHaveLength(2)
    expect(evaluate({ ...pattern, source: '(' }).error).toBeTruthy()
  })

  it('零宽匹配按 Unicode 前进，并限制返回数量', () => {
    const pattern = { source: '(?=.)', flags: 'gu', text: '🚢好' }
    expect(evaluate(pattern).matches.map(match => match.start)).toEqual([0, 2])
    expect(evaluate({ ...pattern, text: 'a'.repeat(501) }).truncated).toBe(true)
  })

  it('维护两侧行号并显示末尾换行差异', () => {
    const result = compareLines('a\r\nb\n', 'a\nc', false)!
    expect([result.added, result.removed]).toEqual([1, 1])
    expect(result.rows.map(row => [row.oldLine, row.newLine])).toEqual([[1, 1], [2, null], [null, 2]])
    expect(result.rows[2].eof).toBe(true)
    expect(compareLines(' a  \n', 'a\n', true)?.added).toBe(0)
    expect(compareLines('a', 'a\n', false)?.added).toBe(1)
  })
})
