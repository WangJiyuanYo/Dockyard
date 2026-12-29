import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { confirm, start } from './share-desktop.mjs'

const field = (page, key) => page.getByTestId(`http-${key}`)
const environment = page => page.getByLabel('当前环境', { exact: true })

async function service(env) {
  const token = randomUUID()
  const replacement = randomUUID()
  const header = randomUUID()
  const calls = []
  const server = createServer((request, response) => {
    const auth = request.headers.authorization
    const tenant = request.headers['x-tenant']
    const credentials = auth === `Bearer ${token}` ? 'initial' : auth === `Bearer ${replacement}` ? 'new' : auth == null ? 'none' : 'wrong'
    const mode = tenant === header ? 'shared' : tenant === 'override' ? 'override' : tenant == null ? 'none' : 'wrong'
    calls.push({ url: request.url, credentials, mode })
    const fail = request.url.endsWith('/denied')
    response.writeHead(fail ? 401 : 200, {
      'Content-Type': 'application/json', 'X-Request-Id': 'qa-trace-937',
      'X-Echo': auth ?? 'none',
    })
    response.end(JSON.stringify(fail
      ? { code: 'AUTH_EXPIRED', message: '登录状态已失效' }
      : { env, path: request.url, echo: auth?.slice(7), shared: tenant }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/v1`
  return { env, token, replacement, header, calls, server, base }
}

async function configure(page, target) {
  await field(page, 'profile-toggle').click()
  await field(page, 'profile-base').fill(target.base)
  await field(page, 'profile-header-add').click()
  await field(page, 'profile-header-name-0').fill('X-Tenant')
  await field(page, 'profile-header-value-0').fill(target.header)
  await field(page, 'profile-token').fill(target.token)
  await field(page, 'profile-save').click()
  await field(page, 'profile').waitFor({ state: 'hidden' })
  await field(page, 'scope').filter({ hasText: '已保存 Token' }).waitFor()
}

export async function verifyHttpSharing(page, pid, { resetProjects, screenshot }) {
  const fixture = await service('MCP')
  try {
    await resetProjects(page)
    await page.keyboard.press('Control+8')
    await configure(page, fixture)
    await field(page, 'url').fill('/echo')
    await field(page, 'name').fill('QA 读取')
    await field(page, 'save').click()
    await field(page, 'saved').locator('option').filter({ hasText: 'QA 读取' }).waitFor({ state: 'attached' })
    await field(page, 'new').click()
    await field(page, 'url').fill('/create')
    await field(page, 'method').selectOption('POST')
    await field(page, 'name').fill('QA 写入')
    await field(page, 'save').click()
    await field(page, 'saved').locator('option').filter({ hasText: 'QA 写入' }).waitFor({ state: 'attached' })
    await page.keyboard.press('Control+3')
    await page.getByRole('button', { name: '对外共享', exact: true }).click()
    const share = name => page.getByTestId(`share-${name}`)
    await share('workspace').uncheck()
    await share('port').fill('0')
    await share('http-0').check()
    await share('http-body-0').check()
    await share('http-1').check()
    await screenshot(page, 'mcp-http-setup')
    const port = fixture.server.address().port
    const client = await start(page, pid, 'httpMcp', port)
    assert.deepEqual(client.list, ['dockyard_http_requests', 'dockyard_http_call'])
    const catalog = (await client.call('dockyard_http_requests')).result.structuredContent
    assert.deepEqual(catalog.requests, [
      { target: 'h1', name: 'QA 读取', method: 'GET', includeBody: true },
      { target: 'h2', name: 'QA 写入', method: 'POST', includeBody: false },
    ])
    assert((await client.call('dockyard_http_call', { target: 'h1', url: `${fixture.base}/wrong` })).result.isError)
    assert((await client.call('dockyard_http_call', { target: 'h3' })).result.isError)
    assert.equal(fixture.calls.length, 0)
    const result = (await client.call('dockyard_http_call', { target: 'h1' })).result.structuredContent
    assert.equal(result.status, 200)
    assert.equal(JSON.parse(result.body).env, 'MCP')
    assert(!JSON.stringify(result).includes(fixture.token))
    assert(!JSON.stringify(result).includes(fixture.header))
    assert.deepEqual(fixture.calls.at(-1), { url: '/v1/echo', credentials: 'initial', mode: 'shared' })
    const written = await confirm(pid, 'httpMcpWrite', () => client.call('dockyard_http_call', { target: 'h2' }), port)
    assert.equal(written.result.structuredContent.status, 200)
    assert(!('body' in written.result.structuredContent))
    assert.deepEqual(fixture.calls.at(-1), { url: '/v1/create', credentials: 'initial', mode: 'shared' })
    await environment(page).selectOption('Dev')
    await client.stopped()
    assert.equal(fixture.calls.length, 2)
  } finally {
    await new Promise(resolve => fixture.server.close(resolve))
  }
}

async function send(page, target, url, credentials, mode) {
  const count = target.calls.length
  await field(page, 'url').press('Control+Enter')
  for (let attempt = 0; target.calls.length === count && attempt < 50; attempt++) await delay(60)
  assert.equal(target.calls.length, count + 1)
  assert.deepEqual(target.calls.at(-1), { url, credentials, mode })
  await field(page, 'status').filter({ hasText: url.endsWith('/denied') ? '401' : '200 OK' }).waitFor()
  await field(page, 'output').waitFor()
}

async function tool(page, name) {
  await page.keyboard.press('Control+k')
  await page.locator('.dy-palette input').fill(name)
  await page.locator('.dy-palette').getByText(name, { exact: true }).click()
}

async function toolbox(page, ipc, screenshot) {
  await tool(page, 'JWT 内容查看')
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url')
  const value = [encode({ alg: 'none' }), encode({ sub: 'qa', exp: 1500000000 }), ''].join('.')
  const input = page.getByTestId('jwt-input')
  await input.fill(value)
  await page.getByTestId('jwt-status').filter({ hasText: '过期' }).waitFor()
  assert(!(await page.locator('body').innerText()).includes(value))
  await page.getByTestId('jwt-clear').click()
  assert.equal(await input.inputValue(), '')
  assert(!(await ipc(page, 'load_state')).includes(value))
  await tool(page, 'JSON 路径提取')
  const editor = label => page.locator(`.tb-page:not([hidden]) .cm-content[aria-label="${label}"]`)
  await editor('原始 JSON').click()
  await page.keyboard.insertText('{"items":[{"id":9007199254740993},{"id":42}]}')
  await page.getByTestId('json-path-input').fill('$.items[*].id')
  await page.getByTestId('json-path-count').filter({ hasText: '匹配 2 项' }).waitFor()
  assert.match(await editor('提取结果').innerText(), /9007199254740993/)
  await screenshot(page, 'json-path')
}

async function checkNavigation(page, target, { ipc, screenshot, resetProjects, phase }) {
  const nav = name => page.locator('.dy-rail').getByRole('button', { name, exact: true })
  const title = name => page.getByRole('heading', { name, exact: true })
  await resetProjects(page, async () => {
    phase('空工作区点击两个侧栏入口')
    await nav('HTTP 调试').click()
    await field(page, 'client').waitFor()
    const http = await page.locator('main h1').innerText()
    await nav('服务编排').click()
    await page.getByTestId('services-add-project').waitFor()
    const services = await page.locator('main h1').innerText()
    console.log('空工作区导航', http, '→', services)
    assert.equal(http, 'HTTP 调试器')
    assert.equal(services, '服务编排')
    await page.getByTestId('services-add-project').click()
    await page.getByRole('dialog').getByText('选择文件夹').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await screenshot(page, 'services-empty')
    for (const name of ['工作现场', '项目资源', '项目片段']) {
      await nav(name).click()
      await title(name).waitFor()
      assert.equal(await page.locator('main').getByRole('button', { name: '添加项目' }).count(), 1)
    }
    phase('临时 HTTP 请求、端口带入和草稿隔离')
    await tool(page, 'HTTP 调试')
    await field(page, 'tab-headers').click()
    assert.equal(await field(page, 'header-value-0').getAttribute('placeholder'), 'Bearer Token')
    await field(page, 'header-name-0').fill('X-Tenant')
    await field(page, 'header-value-0').fill('override')
    await field(page, 'url').fill('/health')
    await field(page, 'send').click()
    await field(page, 'error').filter({ hasText: '完整' }).waitFor()
    await page.keyboard.press('Control+7')
    const port = new URL(target.base).port
    await page.getByTestId('ports-search').fill(`port:${port}`)
    await page.locator(`[data-testid=ports-row][data-port="${port}"][data-pid="${process.pid}"]`).getByTestId('ports-http').click()
    assert.equal(await field(page, 'url').inputValue(), `${new URL(target.base).origin}/`)
    assert.equal(target.calls.length, 0)
    assert.equal(await field(page, 'save').count(), 0)
    assert.equal(await field(page, 'profile-toggle').count(), 0)
    phase('从端口预填后直接切页，不恢复旧请求及请求头')
    await nav('服务编排').click()
    await title('服务编排').waitFor()
    await nav('HTTP 调试').click()
    assert.equal(await field(page, 'url').inputValue(), `${new URL(target.base).origin}/`)
    await field(page, 'tab-headers').click()
    assert.equal(await field(page, 'header-name-0').inputValue(), '')
    assert.equal(await field(page, 'header-value-0').inputValue(), '')
    await field(page, 'tab-query').click()
    phase('临时请求发送与草稿隔离')
    await field(page, 'url').fill(`${target.base}/health`)
    await send(page, target, '/v1/health', 'none', 'none')
    await screenshot(page, 'http-temporary')
    await page.keyboard.press('Control+9')
    await title('服务编排').waitFor()
    await page.keyboard.press('Control+8')
    assert.equal(await field(page, 'url').inputValue(), `${target.base}/health`)
    phase('主动显示响应后只脱敏本次回显，不携带历史凭据')
    await field(page, 'tab-headers').click()
    await field(page, 'header-name-0').fill('Authorization')
    await field(page, 'header-value-0').fill(`Bearer ${target.token}`)
    await field(page, 'url').fill(`${target.base}/echo`)
    await field(page, 'send').click()
    await field(page, 'reveal').waitFor()
    assert.deepEqual(target.calls.at(-1), { url: '/v1/echo', credentials: 'initial', mode: 'none' })
    const redact = page.getByRole('button', { name: '脱敏预览当前视图' })
    assert(await redact.isDisabled())
    await field(page, 'reveal').click()
    assert((await field(page, 'output').innerText()).includes(target.token))
    await redact.click()
    const preview = page.getByTestId('private-preview')
    const masked = await preview.inputValue()
    assert(!masked.includes(target.token) && masked.includes('/v1/echo') && masked.includes('{{KEY_'))
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'detached' })
    await field(page, 'hide').click()
    assert(await redact.isDisabled())
    const stored = await ipc(page, 'load_state') ?? ''
    assert(!stored.includes(target.base) && !stored.includes(target.token))
    await tool(page, '服务编排')
    await page.getByTestId('services-add-project').waitFor()
    phase('添加项目后继续编排')
  }, '.sv-layout')
  await title('服务编排').waitFor()
  assert.equal(await page.getByTestId('services-add-project').count(), 0)
  await nav('HTTP 调试').click()
  await title('HTTP 调试器').waitFor()
  await field(page, 'profile-toggle').waitFor()
  assert.equal(await field(page, 'url').inputValue(), '')
  assert.equal(target.calls.length, 2)
}

export async function verifyHttpProfiles({ run, step, ipc, screenshot, resetProjects, phase }) {
  const temporary = await service('临时请求')
  const local = await service('Local')
  const dev = await service('Dev')
  const safe = async page => {
    const state = await ipc(page, 'load_state')
    const text = await page.locator('body').innerText()
    for (const target of [local, dev]) {
      for (const value of [target.token, target.header, target.replacement]) {
        assert(!state.includes(value) && !text.includes(value))
      }
    }
    return JSON.parse(state)
  }
  try {
    await step('UI36 空工作区的 HTTP 和服务编排导航、临时请求与首次导入', () => run(page =>
      checkNavigation(page, temporary, { ipc, screenshot, resetProjects, phase })))
    await step('UI31 环境隔离、相对路径、复制模板与快捷键', () => run(async page => {
      await resetProjects(page)
      await page.keyboard.press('Control+8')
      phase('配置 Local 请求头并保存相对地址')
      await configure(page, local)
      await field(page, 'name').fill('用户详情')
      await field(page, 'url').fill('/users/42')
      await field(page, 'url').press('Control+s')
      await field(page, 'saved').locator('option').filter({ hasText: '用户详情' }).waitFor({ state: 'attached' })
      await send(page, local, '/v1/users/42', 'initial', 'shared')
      assert((await field(page, 'output').innerText()).includes('••••••'))
      await safe(page)
      await screenshot(page, 'http-local')
      phase('响应脱敏预览不触发额外请求')
      const redact = page.getByRole('button', { name: '脱敏预览当前视图' })
      await redact.click()
      const preview = page.getByTestId('private-preview')
      await preview.waitFor()
      assert((await preview.inputValue()).includes('Local'))
      await safe(page)
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'detached' })
      await field(page, 'filter').click()
      await field(page, 'path').fill('$.path')
      assert.equal(await field(page, 'output').innerText(), '"/v1/users/42"')
      await redact.click()
      assert.equal(await preview.inputValue(), '"/v1/users/42"')
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'detached' })
      await field(page, 'path').fill('$.unknown')
      assert(await field(page, 'copy').isDisabled())
      assert(await redact.isDisabled())
      await field(page, 'path').press('Escape')
      await field(page, 'output').filter({ hasText: 'Local' }).waitFor()
      assert.equal(local.calls.length, 1)
      phase('Dev 独立配置并复用模板')
      await environment(page).selectOption('Dev')
      await field(page, 'output').waitFor({ state: 'detached' })
      await field(page, 'send').click()
      await field(page, 'error').filter({ hasText: 'Base URL' }).waitFor()
      await configure(page, dev)
      await send(page, dev, '/v1/users/42', 'initial', 'shared')
      await field(page, 'duplicate').click()
      await field(page, 'name').fill('鉴权诊断')
      await field(page, 'url').fill('/denied')
      await field(page, 'save').click()
      await send(page, dev, '/v1/denied', 'initial', 'shared')
      phase('401 错误详情与追踪 ID')
      await field(page, 'diagnosis').filter({ hasText: '登录状态已失效' }).waitFor()
      assert.equal(await field(page, 'trace').innerText(), 'qa-trace-937')
      await safe(page)
      await screenshot(page, 'http-diagnosis')
      await page.setViewportSize({ width: 850, height: 590 })
      await field(page, 'profile-toggle').click()
      assert(await field(page, 'profile').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
      assert((await field(page, 'profile-token').inputValue()) === '')
      assert((await field(page, 'profile-header-value-0').inputValue()) === '')
      await screenshot(page, 'http-profile-compact')
      await page.keyboard.press('Escape')
      await field(page, 'profile').waitFor({ state: 'hidden' })
      await page.keyboard.press('Control+1')
    }))
    await run(async page => {
      await step('UI32 跨进程复用、请求覆盖、跨源隔离、轮换与忘记', async () => {
        phase('重启读取双环境请求')
        await page.locator('.dy-dashboard').waitFor()
        const state = await safe(page)
        const primary = state.projects.find(item => item.id === state.current)
        assert.equal(primary.requests.length, 2)
        assert.deepEqual(primary.requests.map(item => item.url), ['/users/42', '/denied'])
        assert(state.projects.filter(item => item.id !== state.current).every(item => !item.httpProfiles))
        await page.keyboard.press('Control+8')
        await field(page, 'saved').selectOption(primary.requests[0].id)
        await send(page, dev, '/v1/users/42', 'initial', 'shared')
        await environment(page).selectOption('Local')
        await send(page, local, '/v1/users/42', 'initial', 'shared')
        phase('Header 覆盖和独立关闭继承')
        await field(page, 'tab-headers').click()
        await field(page, 'header-name-0').fill('x-tenant')
        await field(page, 'header-value-0').fill('override')
        await send(page, local, '/v1/users/42', 'initial', 'override')
        await field(page, 'header-enabled-0').uncheck()
        await field(page, 'inherit').uncheck()
        await send(page, local, '/v1/users/42', 'none', 'none')
        await field(page, 'inherit').check()
        await field(page, 'url').fill(`${dev.base}/public`)
        assert(await field(page, 'inherit').isDisabled())
        await send(page, dev, '/v1/public', 'none', 'none')
        phase('保留公共 Header，轮换再忘记 Token')
        await field(page, 'url').fill('/users/42')
        await field(page, 'profile-toggle').click()
        await field(page, 'profile-token').fill(local.replacement)
        await field(page, 'profile-save').click()
        await field(page, 'profile').waitFor({ state: 'hidden' })
        await send(page, local, '/v1/users/42', 'new', 'shared')
        await field(page, 'profile-toggle').click()
        await field(page, 'profile-forget').click()
        await field(page, 'profile-save').click()
        await field(page, 'profile').waitFor({ state: 'hidden' })
        await send(page, local, '/v1/users/42', 'none', 'shared')
        const saved = (await safe(page)).projects.find(item => item.id === state.current)
        assert(!saved.httpProfiles.Local.hasToken && saved.httpProfiles.Dev.hasToken)
      })
      phase('本地令牌与大整数提取')
      await step('UI33 JWT 到期判断、清空与 JSON 数组路径提取', () => toolbox(page, ipc, screenshot))
    })
  } finally {
    await Promise.all([temporary, local, dev].map(target => target.server[Symbol.asyncDispose]()))
  }
}
