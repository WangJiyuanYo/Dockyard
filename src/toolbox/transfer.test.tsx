import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { recognize, textTools, type Target } from './recognize'
import { getTool } from './registry'
import { closeTab, initialWorkspace, openTool } from './tabs'
import { WorkspaceContext } from './workspace'

vi.mock('./editor', () => ({
  Editor: ({ label, value, error }: { label: string; value: string; error?: string }) =>
    <pre aria-label={label}>{error || value}</pre>,
}))

async function renderTarget(text: string, target: Target = recognize(text)[0]) {
  const { current } = openTool(initialWorkspace('json'), { ...target, text })
  const Panel = await getTool(current.id).load()
  return renderToStaticMarkup(
    <WorkspaceContext.Provider value={{ dark: true, visible: true, markDirty: vi.fn(), transfer: current.transfer }}>
      <Panel />
    </WorkspaceContext.Provider>,
  )
}

describe('智能识别与传递', () => {
  it('同一工具重复传递始终新建标签，普通打开和关闭不影响原文', () => {
    const original = initialWorkspace('json')
    const first = openTool(original, { id: 'json', text: '[1]' })
    const second = openTool(first, { id: 'json', text: '[2]' })
    expect(second.tabs.map(tab => tab.transfer?.text)).toEqual([undefined, '[1]', '[2]'])
    expect(second.current.ordinal).toBe(3)
    expect(openTool(second, 'json').current).toBe(second.current)
    expect(openTool(second, 'json', true).current.transfer).toBeUndefined()
    expect(closeTab(second, second.current.key).current).toBe(first.current)
    expect(original.tabs).toHaveLength(1)
  })

  it('在真实面板中格式化 JSON 原文，也能传给 YAML', async () => {
    const input = '  [1,2]  '
    const [json, yaml] = recognize(input)
    expect([json.id, yaml.id]).toEqual(['json', 'yaml'])
    const panel = await renderTarget(input, json)
    expect(panel).toContain(`aria-label="原始 JSON">${input}</pre>`)
    expect(panel).toContain('aria-label="格式化结果">[\n  1,\n  2\n]</pre>')
    expect(await renderTarget(input, yaml)).toContain('aria-label="YAML">- 1\n- 2\n</pre>')
  })

  it('JSON 路径接收原文，默认从根节点提取且保留大整数', async () => {
    const input = ' [9007199254740993] '
    const target = recognize(input).find(tool => tool.id === 'json-path')
    expect(target).toBeDefined()
    const panel = await renderTarget(input, target)
    expect(panel).toContain('aria-label="JSON 路径"')
    expect(panel).toContain(`aria-label="原始 JSON">${input}</pre>`)
    expect(panel).toContain('aria-label="提取结果">[\n  9007199254740993\n]</pre>')
  })

  it.each([
    [' 1700000000\n', 's', '2023-11-14T22:13:20.000Z'],
    ['1700000000123', 'ms', '2023-11-14T22:13:20.123Z'],
    ['-1700000000.125', 's', '1916-02-18T01:46:39.875Z'],
  ])('按正确单位转换 %s', async (text, unit, iso) => {
    expect(recognize(text)).toEqual([{ id: 'timestamp', unit }])
    const panel = await renderTarget(text)
    expect(panel).toContain(`value="${text.trim()}"`)
    expect(panel).toContain(iso)
  })

  it.each([
    ['%E5%BC%80%E5%8F%91%2B', 'url', false, '开发+'],
    ['https://a.test/%E5%BC%80?q=%26', 'url', true, 'https://a.test/开?q=%26'],
    ['5byA 5Y+R\n5Z2e', 'base64', false, '开发坞'],
    ['8J-aog', 'base64', true, '🚢'],
    ['aGk', 'base64', false, 'hi'],
    ['SGVsbG8=', 'base64', false, 'Hello'],
  ] as const)('自动选解码模式并输出 %s 的内容', async (input, id, alternate, output) => {
    expect(recognize(input)).toEqual([{ id, decode: true, alternate }])
    expect(await renderTarget(input)).toContain(`aria-label="解码结果">${output}</pre>`)
  })

  it('普通文本按原样编码，结果可以再次识别', async () => {
    const input = ' hi '
    const target = textTools.find(tool => tool.id === 'base64')!
    expect(await renderTarget(input, target)).toContain('aria-label="编码结果">IGhpIA==</pre>')
    expect(await renderTarget('IGhpIA==')).toContain(`aria-label="解码结果">${input}</pre>`)
  })

  it('把 URL 解码结果接入新 JSON 面板', async () => {
    const decoded = await renderTarget('%5B42%5D')
    const text = decoded.match(/aria-label="解码结果">([^<]+)</)?.[1]
    expect(text).toBe('[42]')
    expect(await renderTarget(text!)).toContain('aria-label="格式化结果">[\n  42\n]</pre>')
  })

  it('普通网址使用完整 URL 模式编码', async () => {
    const text = 'https://example.org/开发?q=1'
    expect(recognize(text)).toEqual([{ id: 'url', decode: false, alternate: true }])
    expect(await renderTarget(text)).toContain('https://example.org/%E5%BC%80%E5%8F%91?q=1')
  })

  it.each(['', '  ', '{bad}', 'a%ZZ', '%FF', '/w==', 'AAAA', 'hello', '普通文本', 'SGVsbG9='])(
    '不推荐无效或非文本内容 %s', text => expect(recognize(text)).toEqual([]),
  )
})
