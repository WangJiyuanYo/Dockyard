import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createJsonQuery, parsePath } from './jsonPath'
import { JsonPathTool } from './JsonPathTool'
import { WorkspaceContext } from './workspace'

describe('JSON 路径提取', () => {
  it('根节点、对象、数组与标量均保留数字原文和重复键，查询重复键取最后一项', () => {
    const text = String.raw`{"ids":[9007199254740993,-0,1.200e+30,1e400],"id":0,"\u0069d":12345678901234567890}`
    const query = createJsonQuery(` \n${text} `)
    expect(query('$', 0)).toEqual({ value: text, count: 1 })
    expect(query('$.ids[0]').value).toBe('9007199254740993')
    expect(query('ids[1]').value).toBe('-0')
    expect(query('.ids', 0).value).toBe('[9007199254740993,-0,1.200e+30,1e400]')
    expect(query('id').value).toBe('12345678901234567890')
    expect(createJsonQuery('null')('$').value).toBe('null')
    expect(createJsonQuery('"hello"')('$').value).toBe('"hello"')
  })

  it('支持单引号、双引号、Unicode、反斜杠、点号、方括号和空键名', () => {
    const query = createJsonQuery(JSON.stringify({
      项目: { 'a.b': { 'x[y]': { '': 0 } } },
      'a\\b': { "it's": { 'a"b': true } },
      '行\n名': { '0': '🚢' },
    }))
    expect(query(String.raw`$.项目.a\.b.x\[y\][""]`).value).toBe('0')
    expect(query(String.raw`$["\u9879目"]['a.b']["x[y]"]['']`).value).toBe('0')
    expect(query(String.raw`["a\\b"]['it\'s']["a\"b"]`).value).toBe('true')
    expect(query(String.raw`a\\b["it's"]['a"b']`).value).toBe('true')
    expect(query(String.raw`$[ "行\n名" ]['0']`).value).toBe('"🚢"')
  })

  it('数组通配按文档顺序收集，不遗漏 false、空字符串、null 和大整数', () => {
    const query = createJsonQuery('[[{"v":false},{"v":""},null],[{"v":null},{},{"v":9007199254740993}]]')
    expect(query('$[*][*].v', 0)).toEqual({ value: '[false,"",null,9007199254740993]', count: 4 })
    expect(query('$[0][0].v').value).toBe('false')
    expect(query('[1][*].missing')).toEqual({ value: '[]', count: 0 })
    expect(createJsonQuery('[]')('$[*]')).toEqual({ value: '[]', count: 0 })
    expect(createJsonQuery('[1]')('$[*]', 0)).toEqual({ value: '[1]', count: 1 })
  })

  it('能跳过深层容器和字符串内的标点，压缩提取保留完整子树', () => {
    const deep = '['.repeat(3000) + '9007199254740993' + ']'.repeat(3000)
    const text = `{"items":[{"deep":${deep},"name":"},[:\\""},{}],"last":42}`
    const query = createJsonQuery(text)
    expect(query('$', 0).value).toBe(text)
    expect(query('$.items[*].deep', 0).value).toBe(`[${deep}]`)
    expect(() => query('$.items[0].deep')).toThrow(/压缩模式/)
    expect(query('$.items[1]').value).toBe('{}')
    expect(query('$.last').value).toBe('42')
  })

  it('区分语法、缺失、类型和下标错误，不读取继承属性', () => {
    expect(() => createJsonQuery('{\n"bad":\n}')).toThrow(/第 3 行/)
    const query = createJsonQuery('{"a":[1],"b":"text","0":true}')
    expect(() => query('missing')).toThrow(/未找到/)
    expect(() => query('toString')).toThrow(/未找到/)
    expect(() => query('a.length')).toThrow(/需要对象/)
    expect(() => query('b[0]')).toThrow(/需要数组/)
    expect(() => query('$[0]')).toThrow(/需要数组/)
    expect(() => query('a[1]')).toThrow(/第 2 段.*越界/)
    expect(() => query('a[9007199254740993]')).toThrow(/过大/)
  })

  it('阻止原型相关路径，包括转义后的键名与通配之后的属性', () => {
    const query = createJsonQuery('{"__proto__":{"p":true},"constructor":1,"items":[]}')
    for (const path of ['__proto__.p', 'constructor', 'items[*].prototype', String.raw`$["\u005f_proto__"]`]) {
      expect(() => query(path)).toThrow(/原型/)
    }
  })

  it('拒绝表达式、过滤器、递归、无效转义和超限路径，支持同名的带引号文本键', () => {
    for (const path of ['', '$..id', '$.', 'a[-1]', 'a[01]', 'a[1:2]', '$[?(@.x)]', 'a[0]x',
      'a[foo]', 'a()', 'x=1', '[1+1]', String.raw`["\q"]`, 'a\\', '$' + '.a'.repeat(129), 'a'.repeat(4097)]) {
      expect(() => parsePath(path)).toThrow()
    }
    expect(createJsonQuery('{"a()":true}')('$["a()"]').value).toBe('true')
  })

  it('挂载工具箱编辑器，提供结果复制和继续传递', () => {
    const html = renderToStaticMarkup(
      <WorkspaceContext.Provider value={{ dark: false, visible: true, markDirty: () => {}, send: () => {},
        transfer: { id: 'json-path', text: '9007199254740993' } }}>
        <JsonPathTool />
      </WorkspaceContext.Provider>,
    )
    expect(html).toContain('aria-label="复制提取结果"')
    expect(html).toContain('aria-label="传递结果"')
    expect(html).toContain('匹配 1 项')
  })
})
