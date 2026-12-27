import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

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

export async function verifyHttpProfiles({ run, step, ipc, screenshot, resetProjects, phase }) {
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
      await field(page, 'filter').click()
      await field(page, 'path').fill('$.path')
      assert.equal(await field(page, 'output').innerText(), '"/v1/users/42"')
      await field(page, 'path').fill('$.unknown')
      assert(await field(page, 'copy').isDisabled())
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
    await Promise.all([local, dev].map(target => target.server[Symbol.asyncDispose]()))
  }
}
