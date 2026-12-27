import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { projectName } from './workflows.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const project = (page, name) => page.locator('.dy-project').filter({ hasText: name })

async function verifyApi(page, { step, screenshot, cancel }, port, requests) {
  const field = name => page.getByTestId(`http-${name}`)
  const address = `http://127.0.0.1:${port}/`
  const env = page.getByLabel('当前环境', { exact: true })
  await step('UI17 端口归属、协议与地址筛选、刷新及 HTTP 联动', async () => {
    await page.keyboard.press('Control+7')
    const row = page.locator(`[data-testid="ports-row"][data-port="${port}"][data-pid="${process.pid}"][data-protocol="TCP"]`)
    await page.getByTestId('ports-search').fill(`port:${port}`)
    await row.waitFor()
    assert.match(await row.innerText(), /node\.exe/i)
    assert.equal(await row.getByTestId('ports-release').count(), 0)
    assert(await row.getByTestId('ports-kill').isEnabled())
    assert.equal(await page.getByTestId('ports-occupancy').getAttribute('data-occupied'), 'true')
    await page.getByTestId('ports-protocol').selectOption('UDP')
    await row.waitFor({ state: 'detached' })
    await page.getByTestId('ports-protocol').selectOption('TCP')
    await page.getByTestId('ports-family').selectOption('IPv6')
    assert.equal(await row.count(), 0)
    await page.getByTestId('ports-family').selectOption('IPv4')
    await row.getByTitle(`只查 PID ${process.pid}`).click()
    assert.equal(await page.getByTestId('ports-search').inputValue(), `pid:${process.pid}`)
    await row.getByTitle(`只查端口 ${port}`).click()
    const before = await page.getByTestId('ports-updated').getAttribute('datetime')
    await page.getByTestId('ports-refresh').click()
    await page.waitForFunction(previous => document.querySelector('[data-testid=ports-updated]')?.dateTime !== previous, before)
    await screenshot(page, 'ports')
    await row.getByTestId('ports-http').click()
    assert.equal(await field('url').inputValue(), address)
    assert.deepEqual(requests, [])
  })
  await step('UI18 真实 HTTP 请求、响应视图、环境、取消和模板隔离', async () => {
    await field('name').fill('回环健康检查')
    await field('url').fill(address + 'health')
    await field('query-name-0').fill('env')
    await field('query-value-0').fill('${env.name}')
    await field('tab-headers').click()
    await field('header-name-0').fill('X-Project')
    await field('header-value-0').fill('${project.name}')
    await field('tab-query').click()
    await field('send').click()
    await field('status').filter({ hasText: '200 OK' }).waitFor()
    const expected = { message: '本地接口响应', method: 'GET', url: '/health?env=Local' }
    assert.deepEqual(requests, [{ url: expected.url, method: 'GET', project: projectName }])
    assert.equal(await field('output').textContent(), JSON.stringify(expected, null, 2))
    assert.match(await field('elapsed').innerText(), /^\d+ ms$/)
    assert.equal(await field('size').innerText(), `${Buffer.byteLength(JSON.stringify(expected))} B`)
    await screenshot(page, 'http')
    await field('view-raw').click()
    assert.equal(await field('output').textContent(), JSON.stringify(expected))
    await field('view-headers').click()
    assert.match(await field('output').innerText(), /x-dockyard: loopback/i)
    await field('save').click()
    await field('saved').locator('option').filter({ hasText: '回环健康检查' }).waitFor({ state: 'attached' })
    await env.selectOption('Dev')
    await field('output').waitFor({ state: 'detached' })
    await field('send').click()
    await field('output').filter({ hasText: '/health?env=Dev' }).waitFor()
    assert.equal(requests[1].url, '/health?env=Dev')
    await env.selectOption('Local')
    await field('query-enabled-0').uncheck()
    await field('url').fill(address + 'slow')
    await field('send').click()
    for (let attempt = 0; attempt < 60 && requests.length < 3; attempt++) await delay(50)
    assert.equal(requests[2]?.url, '/slow')
    await field('cancel').click()
    await field('error').filter({ hasText: '请求已取消' }).waitFor()
    await field('timeout').fill('250')
    await field('send').click()
    await field('error').filter({ hasText: '请求超时' }).waitFor()
    assert.equal(requests.length, 4)
    if (cancel) {
      await field('method').selectOption('POST')
      await field('tab-body').click()
      await field('body-json').click()
      await field('body').fill('{"hello":true}')
      await cancel(() => field('send').click())
      await field('error').filter({ hasText: '请求已取消' }).waitFor()
      assert.equal(requests.length, 4)
    }
    await project(page, 'src-tauri').click()
    await page.keyboard.press('Control+8')
    assert.equal(await field('saved').locator('option').count(), 1)
    assert.equal(await field('url').inputValue(), '')
    await project(page, projectName).click()
    await page.keyboard.press('Control+8')
    assert.equal(await field('url').inputValue(), address + 'slow')
    assert.match(await field('saved').inputValue(), /^draft:/)
    await page.keyboard.press('Control+k')
    await page.locator('.dy-palette input').fill('回环健康检查')
    await page.keyboard.press('Enter')
    assert.equal(await field('url').inputValue(), address + 'health')
    assert.equal(await field('query-value-0').inputValue(), '${env.name}')
    assert.equal(await field('saved').locator('option[value^="draft:"]').count(), 1)
    await field('saved').selectOption('draft:0')
    assert.equal(await field('url').inputValue(), address + 'slow')
    await page.keyboard.press('Control+k')
    await page.locator('.dy-palette input').fill('回环健康检查')
    await page.keyboard.press('Enter')
    assert.equal(await field('url').inputValue(), address + 'health')
    assert.equal(requests.length, 4)
    await page.keyboard.press('Control+1')
  })
}

async function selectScript(dialog, index, label) {
  await dialog.getByLabel(`步骤 ${index} 脚本`, { exact: true }).selectOption({ label })
  await dialog.getByLabel(`步骤 ${index} 就绪条件`).selectOption('exit')
}

async function verifyPlan(page, { step, screenshot, ipc, cancel }, port) {
  await step('UI19 编排顺序、端口冲突拦截、整组取消与项目隔离', async () => {
    await page.keyboard.press('Control+j')
    const panel = page.locator('.dy-panel')
    await panel.getByTitle('新建脚本').click()
    await panel.getByLabel('脚本名称').fill('编排回归')
    await panel.getByLabel('命令解释器').selectOption('cmd')
    await panel.getByLabel('命令正文').fill('echo dockyard-sequence')
    await panel.getByTitle('保存脚本').click()
    await panel.getByTitle('更新脚本').waitFor()
    await page.keyboard.press('Control+j')
    await page.keyboard.press('Control+9')
    await button(page, '新建服务组').click()
    const dialog = page.getByRole('dialog')
    const plan = page.locator('.sv-plan')
    await dialog.getByLabel('服务组名称').fill('本机联调')
    await selectScript(dialog, 1, '编排回归')
    await button(dialog, '添加步骤').click()
    await selectScript(dialog, 2, '回归检查')
    await dialog.getByTitle('上移').last().click()
    await dialog.getByLabel('步骤 2 就绪条件').selectOption('port')
    await dialog.getByLabel('步骤 2 端口').fill(String(port))
    await button(dialog, '保存服务组').click()
    await plan.getByRole('heading', { name: '本机联调' }).waitFor()
    assert.equal(await plan.locator('.sv-step strong').first().innerText(), '回归检查')
    await plan.getByLabel('port', { exact: true }).fill('9058')
    await plan.getByText('echo 9058 9058', { exact: true }).waitFor()
    await screenshot(page, 'service-plan')
    await button(plan, '启动服务组').click()
    await plan.getByRole('status').filter({ hasText: '已被 PID' }).waitFor()
    assert.deepEqual(await ipc(page, 'runner_list'), [])
    await plan.getByTitle(`检查端口 ${port} 占用`).click()
    assert.equal(await page.getByTestId('ports-search').inputValue(), `port:${port}`)
    await page.getByTestId('ports-occupancy').filter({ hasText: '已占用' }).waitFor()
    await page.keyboard.press('Control+9')
    await plan.getByRole('status').filter({ hasText: '已被 PID' }).waitFor()
    await plan.getByLabel('port', { exact: true }).fill('9058')
    await plan.getByTitle('编辑服务组').click()
    await dialog.getByLabel('步骤 2 就绪条件').selectOption('exit')
    await button(dialog, '保存服务组').click()
    assert.equal(await plan.getByLabel('port', { exact: true }).inputValue(), '8080')
    assert.equal(await plan.getByRole('status').count(), 0)
    if (cancel) {
      await cancel(() => button(plan, '启动服务组').click())
      await plan.getByRole('status').filter({ hasText: '未执行任何命令' }).waitFor()
      assert.deepEqual(await ipc(page, 'runner_list'), [])
    }
    await project(page, 'src-tauri').click()
    await page.keyboard.press('Control+9')
    await page.locator('.sv-page .dy-empty').waitFor()
    assert.equal(await page.locator('.sv-plan').count(), 0)
    await project(page, projectName).click()
    await page.keyboard.press('Control+k')
    await page.locator('.dy-palette input').fill('>本机联调')
    await page.keyboard.press('Enter')
    await plan.getByRole('heading', { name: '本机联调' }).waitFor()
    assert.equal(await plan.getByLabel('port', { exact: true }).inputValue(), '8080')
    await page.getByText('本地已保存', { exact: true }).waitFor()
    const data = JSON.parse(await ipc(page, 'load_state'))
    const current = data.projects.find(item => item.id === data.current)
    assert.equal(current.requests.length, 1)
    assert.equal(current.requests[0].query[0].value, '${env.name}')
    assert.equal(current.servicePlans.length, 1)
    assert.deepEqual(current.servicePlans[0].steps.map(item => item.wait), ['exit', 'exit'])
    assert.doesNotMatch(JSON.stringify(data), /本地接口响应|\/slow|echo 9058 9058/)
    await page.keyboard.press('Control+1')
  })
}

async function verifyCompact(page, { step, screenshot }, port) {
  await step('UI20 小窗口联调页面、服务组编辑与导航不溢出', async () => {
    const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    await page.setViewportSize({ width: 850, height: 590 })
    try {
      for (const [key, selector, name] of [
        ['7', '.dy-ports', 'ports'], ['8', '.http-client', 'http'], ['9', '.sv-page', 'services'],
      ]) {
        await page.keyboard.press(`Control+${key}`)
        await page.locator(selector).waitFor()
        if (key === '7') {
          await page.getByTestId('ports-search').fill(`port:${port}`)
          const row = page.locator(`[data-testid="ports-row"][data-port="${port}"][data-pid="${process.pid}"][data-protocol="TCP"]`)
          await row.getByTestId('ports-kill').waitFor()
          assert(await row.evaluate(node => {
            const area = node.getBoundingClientRect()
            return Array.from(node.querySelectorAll('.ports-actions button')).every(button => {
              const rect = button.getBoundingClientRect()
              return rect.left >= area.left && rect.right <= area.right && button.scrollWidth <= button.clientWidth + 1
            })
          }))
        }
        if (key === '9') {
          await page.locator('.sv-plan').getByTitle('编辑服务组').click()
          await page.getByRole('dialog').getByLabel('步骤 2 脚本').waitFor()
          await screenshot(page, 'service-editor-compact')
          await page.keyboard.press('Escape')
          await page.getByRole('dialog').waitFor({ state: 'detached' })
        }
        await screenshot(page, `${name}-compact`)
        const overflow = await page.locator(`${selector}, .dy-rail, .dy-titlebar, .http-tabs, .ports-filters, .sv-layout`).evaluateAll(
          nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className))
        assert.deepEqual(overflow, [], `小窗口 ${name} 布局溢出 ${overflow.join(', ')}`)
        assert(await page.locator('.dy-rail').evaluate(node => node.scrollHeight <= node.clientHeight + 1))
      }
    } finally {
      await page.setViewportSize(original)
      await page.keyboard.press('Control+1')
    }
  })
}

export async function verifyDevelopment(page, helpers) {
  const requests = []
  const server = createServer((request, response) => {
    requests.push({ url: request.url, method: request.method, project: request.headers['x-project'] })
    if (request.url === '/slow') return
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'X-Dockyard': 'loopback' })
    response.end(JSON.stringify({ message: '本地接口响应', method: request.method, url: request.url }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { port } = server.address()
    await verifyApi(page, helpers, port, requests)
    await verifyPlan(page, helpers, port)
    await verifyCompact(page, helpers, port)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
