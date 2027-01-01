import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { listen } from '../examples/mcp/server.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByTestId(`share-${name}`)

export async function confirm(pid, action, trigger, port = 0, marker = randomUUID(), secondPort = 0) {
  const script = fileURLToPath(new URL('./confirm-share-fixture.ps1', import.meta.url))
  const args = ['-NoProfile', '-NonInteractive', '-File', script, String(pid), action, String(port), marker, String(secondPort)]
  const answer = promisify(execFile)('pwsh.exe', args, { windowsHide: true, timeout: 18000 })
  try {
    const [result] = await Promise.all([trigger(), answer])
    return result
  } finally {
    if (answer.child.exitCode === null) answer.child.kill()
  }
}

export async function setup(page, workspace, ports, kube) {
  await button(page.locator('.mh-root'), '对外共享').click()
  await field(page, 'port').fill('0')
  await field(page, 'workspace').setChecked(workspace)
  await field(page, 'ports').setChecked(ports)
  if (kube) await field(page, 'kube').check()
}

export async function start(page, pid, action, port, marker, secondPort) {
  await confirm(pid, action, () => field(page, 'start').click(), port, marker, secondPort)
  const url = await field(page, 'url').innerText()
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true, value: async value => { window.qaClipboard = value },
    })
  })
  const config = await (async () => {
    try {
      await field(page, 'copy-config').click()
      return await page.evaluate(() => JSON.parse(window.qaClipboard).mcpServers.dockyard)
    } finally {
      await page.evaluate(() => {
        delete navigator.clipboard.writeText
        delete window.qaClipboard
      })
    }
  })()
  assert.equal(config.url, url)
  const auth = config.headers.Authorization
  assert(/^Bearer [a-f0-9]{64}$/.test(auth))
  const token = auth.substring(7)
  assert(!(await field(page, 'page').innerText()).includes(token))
  let sequence = 0
  const request = (method, params, headers = {}) => fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(20000), redirect: 'error',
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Authorization: auth, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: method.startsWith('notifications/') ? undefined : ++sequence, method, params }),
  })
  const rpc = async (method, params) => {
    const response = await request(method, params)
    assert.equal(response.status, 200, `${method} HTTP ${response.status}`)
    return response.json()
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 401)
  assert.equal((await request('tools/list', {}, { Origin: 'https://example.invalid' })).status, 403)
  const info = await rpc('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'dockyard-qa', version: '1' },
  })
  assert.equal(info.result.serverInfo.name, 'Dockyard')
  assert.equal((await request('notifications/initialized')).status, 202)
  const tools = (await rpc('tools/list', {})).result.tools
  const list = tools.map(tool => tool.name)
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args })
  const stopped = async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const response = await request('tools/list', {}).catch(() => undefined)
      if (!response || !response.ok) return
      await delay(100)
    }
    assert.fail('旧的共享令牌仍可读取工具列表')
  }
  return { token, list, tools, call, stopped }
}

export async function verifySharedKube(page, { pid, ipc, podName, context, namespace, screenshot }) {
  await page.keyboard.press('Control+3')
  await setup(page, false, false, true)
  const legacy = context === 'dockyard-qa-120'
  const { token, list, call, stopped } = await start(page, pid, legacy ? 'kube120' : 'kube')
  assert.deepEqual(list, ['dockyard_kube_get', 'dockyard_kube_targets', 'dockyard_kube_overview'])
  const { result } = await call(list[0], { resource: 'pods' })
  assert.equal(result.structuredContent.context, context)
  assert.equal(result.structuredContent.namespace, namespace)
  assert(result.structuredContent.output.includes(podName))
  for (const args of [{ resource: 'secrets' }, { resource: 'pods', namespace: 'staging' }]) {
    assert.equal((await call(list[0], args)).result.isError, true)
  }
  assert((await call('dockyard_workspace')).error)
  const saved = await ipc(page, 'load_state')
  assert(!saved.includes(token) && !saved.includes(podName))
  await field(page, 'calls').filter({ hasText: list[0] }).waitFor()
  await screenshot(page, legacy ? 'mcp-sharing-kube-120' : 'mcp-sharing-kube')
  await page.keyboard.press('Control+0')
  return stopped
}

export async function verifySharing(page, { pid, step, ipc, screenshot, cancel, projectName }) {
  if (!cancel) return console.log('SKIP UI23 需要 --dialogs')
  await step('UI23 MCP 授权、真实转发、取消、令牌轮换与跨项目撤销', async () => {
    assert.equal(await ipc(page, 'plugin:app|identifier'), 'dev.dockyard.workbench.qa')
    const server = await listen(0)
    const port = server.address().port
    let forwarded = 0
    server.on('request', request => {
      let body = ''
      request.on('data', chunk => { body += chunk })
      request.on('end', () => { if (body && JSON.parse(body).method === 'tools/call') forwarded++ })
    })
    try {
      await page.keyboard.press('Control+3')
      await button(page.locator('.mh-root'), '服务').click()
      await button(page, '添加服务').click()
      const dialog = page.locator('.mh-dialog')
      await dialog.getByPlaceholder('例如 代码检索').fill('回环共享测试')
      await button(dialog, 'Streamable HTTP').click()
      await dialog.getByPlaceholder('https://example.com/mcp').fill(`http://127.0.0.1:${port}/mcp`)
      await button(dialog, '保存配置').click()
      const work = page.locator('.mh-work')
      await work.locator('h2').filter({ hasText: '回环共享测试' }).waitFor()
      await confirm(pid, 'connect', () => button(work, '连接').click(), port)
      await button(work, '断开').waitFor()
      await setup(page, true, true, false)
      await field(page, 'tools').locator('label.share-option').filter({ hasText: 'echo' }).getByRole('checkbox').check()
      await screenshot(page, 'mcp-sharing-options')
      await cancel(() => field(page, 'start').click())
      await field(page, 'error').filter({ hasText: '取消' }).waitFor()
      assert.equal(await field(page, 'url').count(), 0)
      const first = await start(page, pid, 'share', port)
      assert.deepEqual(first.list, ['dockyard_workspace', 'dockyard_port', 'upstream_3_echo'])
      const summary = (await first.call(first.list[0])).result.structuredContent
      assert.equal(summary.name, projectName)
      assert.deepEqual(Object.keys(summary).sort(), ['branch', 'changes', 'commit', 'env', 'name', 'stack'])
      const lookup = (await first.call(first.list[1], { port })).result.structuredContent
      assert(lookup.owners.some(item => item.pid === process.pid))
      assert((await first.call('upstream_4_delay')).error)
      const marker = randomUUID()
      const echo = () => first.call(first.list[2], { message: marker })
      await cancel(async () => assert.equal((await echo()).result.isError, true))
      assert.equal(forwarded, 0)
      const response = await confirm(pid, 'echo', echo, port, marker)
      assert.equal(response.result.structuredContent.value, marker)
      assert.equal(forwarded, 1)
      const echoRecords = field(page, 'calls').locator('li').filter({ hasText: 'upstream_3_echo' })
      await echoRecords.filter({ hasText: '成功' }).waitFor()
      await echoRecords.filter({ hasText: '失败' }).waitFor()
      const saved = await ipc(page, 'load_state')
      assert(!saved.includes(first.token) && !saved.includes(marker))
      await screenshot(page, 'mcp-sharing')
      const { verifyLinkedAgent } = await import('./agent-desktop.mjs')
      await verifyLinkedAgent(page, {
        pid, ipc, port,
        approveEcho: (call, value) => confirm(pid, 'echo', call, port, value),
        stop: async () => {
          await field(page, 'stop').click()
          await field(page, 'start').waitFor()
          await first.stopped()
        },
      })
      assert.equal(forwarded, 3)
      await setup(page, false, true, false)
      const second = await start(page, pid, 'ports')
      assert(second.token !== first.token)
      assert.deepEqual(second.list, ['dockyard_port'])
      await page.locator('.dy-project').filter({ hasText: 'src-tauri' }).click()
      await second.stopped()
      await page.locator('.dy-project').filter({ hasText: projectName }).click()
      await page.keyboard.press('Control+1')
      await page.locator('.dy-dashboard').waitFor()
    } finally {
      server.closeAllConnections()
      await server[Symbol.asyncDispose]()
    }
  })
}
