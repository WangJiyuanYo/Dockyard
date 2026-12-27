import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const bundle = await build({
  stdin: {
    contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/base.css'
      import Runner from './src/runner/index'
      import { current, editProject, update as updateWorkspace, useStore } from './src/store'
      const context = { name: 'demo', path: 'D:/demo', branch: 'main', commit: 'abc', vars: {}, scripts: ['test', 'test & echo bad'] }
      const item = { id: 'build', name: '测试命令', shell: 'cmd', command: 'echo ok', cwd: '', projectId: 'a', group: '开发', favorite: false }
      updateWorkspace({ current: 'a', projects: ['a', 'b'].map(id => ({ id, env: 'Local' })) })
      window.setProject = id => updateWorkspace({ current: id })
      window.setEnvironment = env => editProject({ env })
      function App() {
        const [data, update] = useState({ scripts: [item], history: [] })
        const [active, setActive] = useState(true)
        const { id: projectId, env } = useStore(state => current(state.data))
        const [suggestions, changeSuggestions] = useState()
        window.suggest = () => changeSuggestions([{ ...item, name: '项目建议', id: 'suggestion' }])
        window.setActive = setActive
        window.latest = data
        return <Runner data={data} update={update} context={{...context, projectId, env, suggestions}} active={active} openRequest={{id:'build',seq:1}} />
      }
      createRoot(document.querySelector('main')).render(<App />)
    `,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  conditions: ['style'],
  loader: { '.woff2': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' },
  bundle: true,
  outfile: 'runner.js',
  write: false,
})
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  await page.setContent('<style>main{width:680px;height:230px}</style><main></main>')
  await page.evaluate(() => {
    window.isTauri = true
    window.starts = 0
    window.calls = []
    window.setHidden = hidden => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    window.addEventListener('dockyard-notice', event => { window.notice = event.detail })
    const task = { id: 'mock', pid: 123, started: Date.now(), ended: null, code: null, status: 'running', processes: 2, stopping: false }
    window.task = task
    window.__TAURI_INTERNALS__ = {
      async invoke(name, args) {
        window.calls.push(name)
        switch (name) {
          case 'runner_start':
            window.request = args.request
            if (window.cancel) return null
            window.starts++
            return task
          case 'runner_list':
            return window.starts ? [task] : []
          case 'runner_output': {
            const lines = Array.from({ length: Math.min(2000, 20000 - args.after) }, (_, index) => ({
              seq: args.after + index + 1, time: Date.now(), channel: 'stdout', text: 'line ' + (args.after + index + 1),
            }))
            return { lines, first: 1, pending: [], more: args.after + lines.length < 20000 }
          }
          case 'confirm_action':
            return false
          case 'private_mask':
            window.maskScope = args.scope
            return { text: args.text, session: 'log-preview', hits: 1, distinct: 1 }
          case 'private_forget':
            window.forgotten = args.session
            return
          default:
            throw new Error('不应调用 ' + name)
        }
      },
    }
  })
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text })
  await page.waitForFunction(() => document.querySelector('textarea')?.value === 'echo ok')
  assert.equal(await page.evaluate(() => window.starts), 0)
  assert.equal(await page.getByText('npm · test & echo bad').count(), 0)
  await page.getByText('npm · test', { exact: true }).waitFor()
  await page.evaluate(() => window.suggest())
  await page.getByText('项目建议', { exact: true }).waitFor()
  assert.equal(await page.getByText('npm · test', { exact: true }).count(), 0)
  for (const width of [540, 680, 840, 1320]) {
    await page.locator('main').evaluate((element, width) => {
      element.style.width = `${width}px`
      element.style.height = width < 680 ? '194px' : '230px'
    }, width)
    const overflow = await page.locator('.dy-run-editor, .dy-run-bar').evaluateAll(elements => elements
      .filter(element => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
      .map(element => [element.className, element.scrollWidth, element.clientWidth, element.scrollHeight, element.clientHeight]))
    assert.deepEqual(overflow, [], `面板 ${width}px 溢出 ${JSON.stringify(overflow)}`)
  }
  const editor = page.getByLabel('命令正文')
  const run = page.locator('.dy-run-editor .primary')
  const port = page.getByLabel('参数 port', { exact: true })
  const host = page.getByLabel('参数 host', { exact: true })
  const preview = page.getByLabel('命令预览')
  const command = 'echo {{host}}:{{port=8080}} {{port}} {{branch}}'
  await editor.fill(command)
  assert.equal(await page.locator('[data-param]').count(), 2)
  assert.equal(await port.inputValue(), '8080')
  await run.click()
  assert.match(await page.getByRole('alert').innerText(), /请填写参数 host/)
  await host.fill('demo.local')
  await port.fill('80&whoami')
  await port.press('Control+Enter')
  assert.match(await page.evaluate(() => window.notice), /参数 port/)
  assert.equal(await page.evaluate(() => window.calls.includes('runner_start')), false)
  await port.fill('9017')
  assert.equal(await preview.textContent(), 'echo demo.local:9017 9017 {{branch}}')
  await page.getByTitle('更新脚本').click()
  assert.equal(await page.evaluate(() => window.latest.scripts[0].command), command)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(window.latest)), /9017|demo\.local/)
  await page.getByText('项目建议', { exact: true }).click()
  assert.equal(await page.locator('[data-param]').count(), 0)
  await page.getByText('测试命令', { exact: true }).click()
  assert.equal(await port.inputValue(), '8080')
  assert.equal(await host.inputValue(), '')
  await port.fill('9017')
  await page.evaluate(() => window.setProject('b'))
  await port.waitFor({ state: 'detached' })
  await page.evaluate(() => window.setProject('a'))
  assert.equal(await port.inputValue(), '8080')
  await host.fill('demo.local')
  await port.fill('9017')
  for (const width of [440, 540, 680, 840]) {
    await page.locator('main').evaluate((element, width) => {
      element.style.width = `${width}px`
      element.style.height = '194px'
    }, width)
    await preview.scrollIntoViewIfNeeded()
    const overflow = await page.locator('.dy-run-form, .dy-run-params, .dy-run-preview, .dy-run-editor .dy-run-bar')
      .evaluateAll(elements => elements.filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.className))
    assert.deepEqual(overflow, [], `参数区域 ${width}px 横向溢出`)
    assert.ok(await run.evaluate(element => element.getBoundingClientRect().bottom <= element.closest('main').getBoundingClientRect().bottom))
  }
  await page.evaluate(() => { window.cancel = true })
  await run.click()
  await page.waitForFunction(() => window.request)
  assert.equal(await page.evaluate(() => window.latest.history.length), 0)
  assert.equal(await page.evaluate(() => window.request.command), 'echo %DOCKYARD_VAR_PARAM_host%:%DOCKYARD_VAR_PARAM_port% %DOCKYARD_VAR_PARAM_port% %DOCKYARD_branch%')
  assert.equal(await page.evaluate(() => window.request.variables.DOCKYARD_VAR_PARAM_port), '9017')
  await page.evaluate(() => { window.cancel = false })
  await editor.press('Control+Enter')
  await page.waitForFunction(() => document.querySelector('.dy-run-scroll:last-child .dy-run-line:last-child')?.textContent.includes('line 20000'))
  assert.equal(await page.evaluate(() => window.starts), 1)
  assert.equal(await page.evaluate(() => window.latest.history[0].command), command)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(window.latest)), /9017|demo\.local/)
  assert.ok(await page.locator('.dy-run-line').count() < 50)
  await page.getByLabel('查找日志').fill('line 10123')
  await page.waitForFunction(() => document.querySelectorAll('.dy-run-line').length === 1)
  const mask = page.locator('.dy-run-output button[title^="脱敏预览"]')
  await page.evaluate(() => window.setEnvironment('Dev'))
  assert.ok(await mask.isDisabled())
  assert.match(await mask.getAttribute('title'), /项目.*环境/)
  await page.evaluate(() => window.setEnvironment('Local'))
  await page.getByTitle('脱敏预览筛选日志').click()
  const logPreview = page.getByTestId('private-preview')
  const filtered = await logPreview.inputValue()
  assert.deepEqual(await page.evaluate(() => window.maskScope), { projectId: 'a', environment: 'Local' })
  assert.match(filtered, /\[stdout\] line 10123$/)
  assert.equal(filtered.split('\n').length, 1)
  await page.evaluate(() => window.setHidden(true))
  await page.locator('.dy-run-line').waitFor({ state: 'detached' })
  const reads = () => page.evaluate(() => window.calls.filter(name => name === 'runner_output').length)
  const hiddenReads = await reads()
  await page.waitForTimeout(350)
  assert.equal(await reads(), hiddenReads)
  assert.equal(await page.evaluate(() => window.calls.includes('private_forget')), false)
  await page.evaluate(() => window.setHidden(false))
  await page.locator('.dy-run-line').filter({ hasText: 'line 10123' }).waitFor({ state: 'attached' })
  assert.equal(await logPreview.inputValue(), filtered)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.forgotten === 'log-preview')
  assert.equal(await page.getByLabel('查找日志').inputValue(), 'line 10123')
  await page.getByTitle('复制筛选结果').click()
  await page.getByRole('button', { name: '停止', exact: true }).click()
  assert.equal(await page.evaluate(() => window.calls.includes('runner_stop')), false)
  await page.evaluate(() => window.setProject('b'))
  await page.getByRole('button', { name: /^任务/ }).click()
  await page.locator('.dy-run-output button[title="复制筛选结果"]:enabled').waitFor()
  assert.ok(await mask.isDisabled())
  assert.equal(await page.evaluate(() => window.calls.filter(name => name === 'private_mask').length), 1)
  await page.evaluate(() => window.setProject('a'))
  await page.evaluate(() => {
    window.setActive(false)
    window.task = Object.assign(window.task, { status: 'ok', code: 0, ended: Date.now() })
  })
  await page.waitForFunction(() => window.latest.history[0]?.status === 'ok')
  await page.evaluate(() => window.setActive(true))
  await page.getByRole('button', { name: '历史' }).click()
  await page.getByRole('button', { name: '重跑' }).click()
  assert.equal(await port.inputValue(), '8080')
  assert.equal(await host.inputValue(), '')
  assert.equal(await page.evaluate(() => window.calls.filter(name => name === 'runner_start').length), 2)
  assert.deepEqual(errors, [])
  console.log('面板尺寸、参数预览与校验、切换清空、模板保存与重跑、单次启动、2 万行虚拟滚动、筛选、脱敏范围、隐藏恢复、取消及后台状态同步通过')
} finally {
  await browser.close()
}
