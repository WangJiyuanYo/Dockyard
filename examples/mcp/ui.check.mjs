import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

const entry = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import Hub from '/src/mcp/index.tsx'
import { emptyMcp } from '/src/mcp/model.ts'
import { setTrayHidden } from '/src/visibility.ts'
import '/src/base.css'

window.setTrayHidden = setTrayHidden
function App() {
  const [data, update] = useState(emptyMcp)
  const [env, setEnv] = useState('Local')
  const [open, setOpen] = useState(null)
  window.openTool = id => setOpen({ id, seq: Date.now() })
  window.switchEnvironment = () => setEnv('Dev')
  return React.createElement(Hub, { active: true, data, update, openRequest: open,
    context: { name: '测试项目', path: '', env, vars: {}, commit: '', branch: 'main', projectId: 'project' } })
}
createRoot(document.querySelector('main')).render(React.createElement(App))
`

test('MCP Hub · 严格 CSP、发现事件、表单、快捷方式与会话隔离', { timeout: 60000 }, async context => {
  const bundle = await build({
    configFile: false, logLevel: 'error',
    plugins: [react(), tailwindcss(), {
      name: 'mcp-ui-test',
      resolveId(id) { if (id === 'mcp-check.jsx') return '\0mcp-check.jsx' },
      load(id) { if (id === '\0mcp-check.jsx') return entry },
    }],
    build: { write: false, target: 'es2022', rollupOptions: { input: 'mcp-check.jsx' } },
  })
  const assets = new Map(bundle.output.map(item => [`/${item.fileName}`, item]))
  const script = bundle.output.find(item => item.isEntry).fileName
  const style = bundle.output.find(item => item.fileName.endsWith('.css')).fileName
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  context.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 980, height: 720 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src data:" },
      body: `<link rel="stylesheet" href="/${style}"><main style="height:100vh"></main><script type="module" src="/${script}"></script>`,
    })
    const asset = assets.get(path)
    if (!asset) return route.fulfill({ status: 204 })
    return route.fulfill({
      contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'font/woff2',
      body: asset.code ?? Buffer.from(asset.source),
    })
  })
  await page.addInitScript(() => {
    window.isTauri = true
    window.calls = []
    window.setHidden = hidden => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    window.addEventListener('dockyard-mcp-tools', event => { window.tools = event.detail })
    window.__TAURI_INTERNALS__ = {
      async invoke(command, args) {
        window.calls.push({ command, args })
        if (command === 'private_mask') return { text: args.text, hits: 1, distinct: 1, session: `preview-${window.calls.length}` }
        if (command === 'private_forget') return
        if (command === 'mcp_connect') return { protocolVersion: '2025-11-25', capabilities: { tools: {} } }
        if (command === 'mcp_status') return true
        if (args.request?.method === 'tools/list') return [{
          name: 'echo', inputSchema: { type: 'object', required: ['message'], properties: {
            message: { type: 'string' }, filters: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } } } },
          } },
        }]
        if (args.request?.method === 'tools/call') return { content: [{ type: 'text', text: `**${args.request.arguments.message}**` }], structuredContent: { rows: [{ name: args.request.arguments.filters.names[0] }] } }
      },
    }
  })
  await page.goto('http://127.0.0.1/')
  const button = name => page.getByRole('button', { name, exact: true })
  await button('添加服务').click()
  await page.getByPlaceholder('例如 代码检索').fill('本地测试')
  await page.getByPlaceholder('node 或 .exe 绝对路径').fill('node')
  await button('保存配置').click()
  await button('连接').click()
  await page.waitForFunction(() => window.tools?.length === 1)
  assert.equal(await page.evaluate(() => window.tools[0].detail), '本地测试')
  await page.evaluate(() => window.openTool(window.tools[0].id))
  await button('调用工具').click()
  await page.getByText('$.message 为必填项').waitFor()
  await page.getByLabel('message', { exact: true }).fill('{{branch}}')
  await button('添加数组项').click()
  await page.getByLabel('filters.names[0]', { exact: true }).fill('nested-ok')
  await button('调用工具').click()
  await page.getByText('执行成功').waitFor()
  await page.locator('.mh-result').getByText('main').waitFor()
  const mask = button('脱敏预览当前结果')
  const search = page.getByPlaceholder('搜索响应内容，最多显示 200 行')
  await mask.click()
  const preview = page.getByTestId('private-preview')
  assert.match(await preview.inputValue(), /nested-ok/)
  await page.keyboard.press('Escape')
  await preview.waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.calls.some(item => item.command === 'private_forget'))
  await search.fill('NESTED-OK')
  const filtered = await page.locator('.mh-result pre').textContent()
  assert.match(filtered, /nested-ok/)
  assert.doesNotMatch(filtered, /main/)
  await mask.click()
  assert.equal(await preview.inputValue(), filtered)
  assert.equal(await page.evaluate(() => window.calls.findLast(item => item.command === 'private_mask').args.text), filtered)
  await page.evaluate(() => window.setHidden(true))
  await page.locator('.mh-result').waitFor({ state: 'detached' })
  await page.evaluate(() => window.setHidden(false))
  await page.locator('.mh-result').waitFor({ state: 'attached' })
  assert.equal(await preview.inputValue(), filtered)
  assert.equal(await page.evaluate(() => window.calls.filter(item => item.command === 'private_forget').length), 1)
  await page.evaluate(() => window.setTrayHidden(true))
  await preview.waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.calls.filter(item => item.command === 'private_forget').length === 2)
  await page.evaluate(() => window.setTrayHidden(false))
  assert.equal(await search.inputValue(), 'NESTED-OK')
  await search.fill('absent-value')
  await page.locator('.mh-result').getByText('没有匹配内容', { exact: true }).waitFor()
  assert.ok(await mask.isDisabled())
  assert.equal(await page.evaluate(() => window.calls.filter(item => item.command === 'private_mask').length), 2)
  await search.fill('')
  await button('表格').click()
  await page.locator('.mh-result td').filter({ hasText: 'nested-ok' }).waitFor()
  await button('树形').click()
  await page.locator('.mh-result summary').filter({ hasText: 'rows' }).click()
  await search.fill('nested-ok')
  await page.locator('.mh-result pre').filter({ hasText: 'nested-ok' }).waitFor()
  await button('保存模板').click()
  await button('保存').click()
  await button('参数模板').click()
  await page.locator('.mh-record button.grow').click()
  await page.getByLabel('JSON 参数').waitFor()
  assert.equal(await page.evaluate(() => window.calls.filter(item => item.args.request?.method === 'tools/call').length), 1)
  for (const width of [980, 690, 480]) {
    await page.setViewportSize({ width, height: 650 })
    assert.ok(await page.locator('.mh-root').evaluate(root => root.scrollWidth <= root.clientWidth + 1))
  }
  await page.evaluate(() => window.switchEnvironment())
  await page.waitForFunction(() => !window.tools.length && window.calls.some(item => item.command === 'mcp_disconnect'))
  assert.deepEqual(errors, [])
})
