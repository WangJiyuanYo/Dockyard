import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const field = (page, name) => page.getByTestId(`agent-${name}`)
const row = (page, agent) => field(page, 'row').filter({ has: page.getByText(agent.name, { exact: true }) })
const endpoint = agent => `http://127.0.0.1:${agent.port}/mcp`
const toolNames = ports => ['dockyard_context', ...(ports ? ['dockyard_port'] : []), 'dockyard_projects', 'dockyard_workspace']

async function fixture() {
  const marker = randomUUID()
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  await socket[Symbol.asyncDispose]()
  return { marker, name: `dockyard-qa-${marker}`, port }
}

async function confirm(page, pid, agent, action, upstream = 0) {
  const script = fileURLToPath(new URL('./confirm-agent-fixture.ps1', import.meta.url))
  const args = ['-NoProfile', '-NonInteractive', '-File', script, String(pid), action, String(agent.port), agent.marker, String(upstream)]
  const answer = promisify(execFile)('pwsh.exe', args, { windowsHide: true, timeout: 18000 })
  try {
    await Promise.all([field(page, action).click(), answer])
  } finally {
    if (answer.child.exitCode === null) answer.child.kill()
  }
}

async function until(check) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  assert.fail('等待常驻 Agent 状态超时')
}

async function lookup(page, agent) {
  const matches = await page.evaluate(async name => {
    const list = await window.__TAURI_INTERNALS__.invoke('agent_list')
    return list.filter(item => item.name === name)
  }, agent.name)
  assert(matches.length <= 1)
  const [item] = matches
  if (item) {
    assert(item.id && (!agent.id || item.id === agent.id) && item.port === agent.port)
    assert(!('token' in item) && !/[a-f0-9]{64}/i.test(JSON.stringify(item)))
  }
  return item
}

async function verifyState(page, agent, running = true) {
  const item = await until(async () => {
    const current = await lookup(page, agent)
    if (!current || current.enabled !== running || current.running !== running || current.ports !== agent.ports) return
    if (current.projectIds.length === agent.ids.length && agent.ids.every(id => current.projectIds.includes(id))) return current
  })
  assert(!item.error)
  if (running) {
    assert.equal(item.url, endpoint(agent))
    assert.deepEqual([...item.tools].sort(), toolNames(agent.ports))
  }
  agent.id ??= item.id
}

async function openAgents(page) {
  await page.keyboard.press('Control+3')
  await page.getByTestId('agents-tab').click()
  await page.getByTestId('agents-page').waitFor()
}

async function select(page, agent) {
  assert(agent.id && await lookup(page, agent))
  await row(page, agent).getByText(agent.name, { exact: true }).click()
  await page.getByTestId('agents-page').getByRole('heading', { level: 2, name: agent.name, exact: true }).waitFor()
}

async function save(page, pid, agent, projects, allowed, ports) {
  if (agent.id) {
    await select(page, agent)
    await field(page, 'edit').click()
    assert.equal(await field(page, 'name').inputValue(), agent.name)
    assert.equal(await field(page, 'port').inputValue(), String(agent.port))
  } else {
    assert(!await lookup(page, agent))
    await field(page, 'add').click()
    await field(page, 'name').fill(agent.name)
    await field(page, 'port').fill(String(agent.port))
    assert(await field(page, 'enabled').isChecked())
  }
  for (const project of projects) await field(page, `project-${project.id}`).setChecked(allowed.includes(project))
  await field(page, 'ports').setChecked(ports)
  await field(page, 'enabled').check()
  agent.ids = allowed.map(project => project.id)
  agent.ports = ports
  await confirm(page, pid, agent, 'save')
  await field(page, 'save').waitFor({ state: 'hidden' })
  await verifyState(page, agent)
}

async function interceptClipboard(page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async value => { if (window.qaAgentCopy === null) window.qaAgentCopy = value },
    })
  })
}

async function credentials(page, agent) {
  await select(page, agent)
  const copy = async action => {
    await page.evaluate(() => { window.qaAgentCopy = null })
    try {
      await field(page, action).click()
      await page.waitForFunction(() => typeof window.qaAgentCopy === 'string')
      return await page.evaluate(() => window.qaAgentCopy)
    } finally {
      await page.evaluate(() => { delete window.qaAgentCopy })
    }
  }
  const config = JSON.parse(await copy('copy-config')).mcpServers.dockyard
  assert(config.url === endpoint(agent) && config.type === 'http')
  const token = await copy('copy-token')
  assert(/^[a-f0-9]{64}$/.test(token) && config.headers.Authorization === `Bearer ${token}`)
  assert(await page.getByTestId('agents-page').evaluate(node => !/[a-f0-9]{64}/i.test(node.innerText)))
  return token
}

async function offline(agent) {
  await until(async () => {
    try {
      await fetch(endpoint(agent), { method: 'POST', signal: AbortSignal.timeout(6000), redirect: 'error' })
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return true
      throw error
    }
  })
}

async function remove(page, pid, agent) {
  await select(page, agent)
  await confirm(page, pid, agent, 'remove')
  await until(async () => !await lookup(page, agent))
  await row(page, agent).waitFor({ state: 'detached' })
  await offline(agent)
}

function client(agent, token) {
  let sequence = 0
  const request = (method, params, credential = token) => fetch(endpoint(agent), {
    method: 'POST', signal: AbortSignal.timeout(10000), redirect: 'error',
    headers: {
      Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Connection: 'close',
      ...(credential && { Authorization: `Bearer ${credential}` }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: method.startsWith('notifications/') ? undefined : ++sequence, method, params }),
  })
  const rpc = async (method, params) => {
    const response = await request(method, params)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert(body.jsonrpc === '2.0' && body.id === sequence)
    return body
  }
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args })
  const read = async (name, args) => {
    const { result } = await call(name, args)
    assert(result?.structuredContent && !result.isError)
    return result.structuredContent
  }
  const denied = async (name, args) => {
    const { result, error } = await call(name, args)
    assert((error || result?.isError === true) && !result?.structuredContent)
  }
  const unauthorized = async credential => {
    const response = await request('tools/list', {}, credential)
    assert.equal(response.status, 401)
  }
  const initialize = async () => {
    await unauthorized(null)
    const info = await rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'dockyard-qa', version: '1' },
    })
    assert.equal(info.result.serverInfo.name, 'Dockyard')
    assert.equal((await request('notifications/initialized')).status, 202)
    const { result } = await rpc('tools/list', {})
    assert.deepEqual(result.tools.map(tool => tool.name).sort(), toolNames(agent.ports))
  }
  const projects = async (allowed, active) => {
    const byId = (left, right) => left.id.localeCompare(right.id)
    const expected = allowed.map(({ id, name, env }) => ({ id, name, env, active: id === active.id }))
    const list = await until(async () => {
      const data = await read('dockyard_projects')
      assert.deepEqual(Object.keys(data), ['projects'])
      if (data.projects.length === allowed.length && data.projects.every(project => project.active === (project.id === active.id))) return data.projects
    })
    assert.deepEqual(list.sort(byId), expected.sort(byId))
  }
  const workspace = async (project, current = false) => {
    const summary = await read('dockyard_workspace', current ? {} : { projectId: project.id })
    assert(summary.name === project.name && summary.env === project.env)
    assert.deepEqual(Object.keys(summary).sort(), ['branch', 'changes', 'commit', 'env', 'name', 'stack'])
  }
  const port = async pid => {
    const args = { port: agent.port }
    if (!agent.ports) return denied('dockyard_port', args)
    const { owners } = await read('dockyard_port', args)
    assert(owners.some(owner => owner.pid === pid && owner.address === '127.0.0.1'))
  }
  return { initialize, unauthorized, projects, workspace, denied, port, call }
}

export async function verifyLinkedAgent(page, { pid, ipc, port, approveEcho, stop }) {
  const { projects, current } = JSON.parse(await ipc(page, 'load_state'))
  const active = projects.find(project => project.id === current)
  assert(active)
  const agent = await fixture()
  const tool = 'upstream_3_echo'
  const marker = randomUUID()
  await openAgents(page)
  try {
    await save(page, pid, agent, projects, [active], false)
    const api = client(agent, await ipc(page, 'agent_token', { id: agent.id }))
    await api.initialize()
    await api.denied(tool, { message: marker })
    await confirm(page, pid, agent, 'link', port)
    await field(page, 'unlink').waitFor()
    await api.denied('dockyard_port', { port })
    const result = await approveEcho(() => api.call(tool, { message: marker }), marker)
    assert.equal(result.result.structuredContent.value, marker)
    await field(page, 'unlink').click()
    await field(page, 'link').waitFor()
    await api.denied(tool, { message: marker })
    await confirm(page, pid, agent, 'link', port)
    await field(page, 'unlink').waitFor()
    await page.getByRole('button', { name: '对外共享', exact: true }).click()
    await stop()
    await api.denied(tool, { message: marker })
    await api.workspace(active, true)
    const alternate = projects.find(project => project.id !== active.id)
    assert(alternate)
    await openAgents(page)
    const before = await api.call('dockyard_context')
    assert.deepEqual(before.result.structuredContent, {
      projects: [{ id: active.id, name: active.name, env: active.env, active: true }], ports: false,
    })
    assert.deepEqual(JSON.parse(before.result.content[0].text), before.result.structuredContent)
    await api.denied('dockyard_context', { projectId: alternate.id })
    const direct = 'upstream_1_echo'
    const grant = async () => {
      await field(page, 'grant').click()
      assert.equal(await field(page, 'grant-save').isDisabled(), true)
      assert.equal(await page.getByTestId('share-port').count(), 0)
      await page.getByTestId('share-tools').locator('label.share-option').filter({ hasText: 'echo' }).getByRole('checkbox').check()
      await confirm(page, pid, agent, 'grant-save', port)
      await field(page, 'unlink').waitFor()
    }
    await grant()
    assert.deepEqual((await api.call('dockyard_context')).result.structuredContent.upstream, [direct])
    await api.denied(tool, { message: marker })
    assert.equal((await approveEcho(() => api.call(direct, { message: marker }), marker)).result.structuredContent.value, marker)
    await field(page, 'unlink').click()
    await field(page, 'grant').waitFor()
    await api.denied(direct, { message: marker })
    await grant()
    await switchProject(page, alternate)
    await until(async () => !(await lookup(page, agent)).linked)
    await api.denied(direct, { message: marker })
    const after = (await api.call('dockyard_context')).result.structuredContent
    assert.deepEqual(after, {
      projects: [{ id: active.id, name: active.name, env: active.env, active: false }], ports: false,
    })
    await switchProject(page, active)
  } finally {
    if (agent.id) {
      await openAgents(page)
      await remove(page, pid, agent)
    }
  }
}

async function switchProject(page, project) {
  await page.locator('.dy-project').getByText(project.name, { exact: true }).click()
  await page.locator('.dy-project.selected').getByText(project.name, { exact: true }).waitFor()
  await page.locator('.dy-dashboard').waitFor()
}

async function trayRoundTrip(page, ipc, check) {
  const visible = () => ipc(page, 'plugin:window|is_visible', { label: 'main' })
  assert.equal(await ipc(page, 'plugin:app|identifier'), 'dev.dockyard.workbench.qa')
  const executable = fileURLToPath(new URL('../qa-output/dockyard-qa.exe', import.meta.url))
  assert(await visible())
  await field(page, 'background').click()
  await until(async () => !await visible())
  try {
    await until(() => page.evaluate(() => document.documentElement.hasAttribute('data-tray')))
    await check()
  } finally {
    await promisify(execFile)(executable, [], { timeout: 8000, windowsHide: true })
    await until(visible)
  }
  await until(() => page.evaluate(() => !document.documentElement.hasAttribute('data-tray') && !document.hidden))
  await page.getByTestId('agents-page').waitFor()
}

async function capture(page, screenshot, first, second) {
  await select(page, first)
  await page.mouse.move(20, 30)
  await page.locator('.dy-toast').waitFor({ state: 'hidden' })
  const mask = [field(page, 'row').filter({ hasNotText: first.name }).filter({ hasNotText: second.name })]
  const captureView = async name => {
    assert(await page.evaluate(() => {
      const secret = /[a-f0-9]{64}/i
      return !secret.test(document.body.innerText) && ![...document.querySelectorAll('input, textarea')].some(input => secret.test(input.value))
    }))
    await screenshot(page, name, mask)
  }
  const original = page.viewportSize()
  try {
    await captureView('agents')
    await page.setViewportSize({ width: 850, height: 590 })
    await page.waitForFunction(() => innerWidth === 850 && innerHeight === 590)
    const fits = await page.getByTestId('agents-page').evaluate(root => {
      const nodes = [document.documentElement, root, ...document.querySelectorAll(
        '.dy-titlebar, .dy-rail, .mh-root, .agents-work, .agents-sidebar, .agent-details, .agent-actions')]
      const bounds = root.getBoundingClientRect()
      return bounds.width > 0 && bounds.height > 0 && bounds.left >= -1 && bounds.right <= innerWidth + 1
        && bounds.top >= -1 && bounds.bottom <= innerHeight + 1 && document.documentElement.scrollHeight <= innerHeight + 1
        && nodes.every(node => node.scrollWidth <= node.clientWidth + 1)
    })
    await captureView('agents-compact')
    assert(fits)
  } finally {
    await page.setViewportSize(original ?? { width: 1360, height: 870 })
  }
}

async function probe(agent, token, pid, deniedProjectId) {
  const script = fileURLToPath(new URL('./agent-probe.mjs', import.meta.url))
  const run = promisify(execFile)(process.execPath, [script], { windowsHide: true, timeout: 30000 })
  run.child.stdin.end(JSON.stringify({ url: endpoint(agent), port: agent.port, token, pid, deniedProjectId }))
  const result = JSON.parse((await run).stdout)
  assert(result.denied && result.unauthorized && result.pid === pid && result.port === agent.port)
  const git = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { windowsHide: true })
  assert.equal(result.commit, git.stdout.trim())
  return result
}

export async function verifyAgents({ run, ipc, screenshot, projectName, metrics, phase }) {
  let first, second, primary, alternate, original, independent, rotated
  const desktop = (name, check) => {
    phase(name)
    return run(async (page, pid) => {
      try {
        await page.locator('.dy-dashboard').waitFor()
        await interceptClipboard(page)
        await check(page, pid)
        const saved = await ipc(page, 'load_state')
        for (const secret of [original, independent, rotated]) if (secret) assert(!saved.includes(secret))
      } catch (error) {
        for (const agent of [first, second]) {
          if (!agent?.ids) continue
          try {
            const item = await lookup(page, agent)
            if (!item) continue
            agent.id ??= item.id
            if (!await page.getByTestId('agents-page').isVisible()) await openAgents(page)
            await remove(page, pid, agent)
          } catch {
            console.warn('UI30 未能确认临时 Agent 已移除', agent.name)
          }
        }
        throw error
      }
    })
  }

  await desktop('创建两个固定端口的 QA Agent', async (page, pid) => {
    const { projects, current } = JSON.parse(await ipc(page, 'load_state'))
    primary = projects.find(project => project.name === projectName)
    alternate = projects.find(project => project.name === 'src-tauri')
    assert(projects.length === 2 && primary && alternate && primary.id === current && primary.id !== alternate.id)
    await openAgents(page)
    first = await fixture()
    await save(page, pid, first, projects, [primary], false)
    second = await fixture()
    assert.notEqual(first.port, second.port)
    await save(page, pid, second, projects, projects, true)
    assert.notEqual(first.id, second.id)

    phase('截获配置、核对独立令牌与 HTTP MCP 握手')
    original = await credentials(page, first)
    independent = await credentials(page, second)
    assert(original !== independent)
    const restricted = client(first, original)
    const shared = client(second, independent)
    await restricted.initialize()
    await shared.initialize()
    await restricted.unauthorized(independent)
    await shared.unauthorized(original)
    await restricted.port(pid)
    await shared.port(pid)

    phase('项目白名单、默认项目拒绝和跨项目查询')
    await restricted.projects([primary], primary)
    await restricted.workspace(primary, true)
    await restricted.denied('dockyard_workspace', { projectId: alternate.id })
    await shared.projects(projects, primary)
    await shared.workspace(alternate)
    await switchProject(page, alternate)
    await shared.projects(projects, alternate)
    await shared.workspace(alternate, true)
    await restricted.projects([primary], alternate)
    await restricted.denied('dockyard_workspace')
    await restricted.workspace(primary)
    await switchProject(page, primary)
    await shared.projects(projects, primary)
    await openAgents(page)

    phase('常驻界面及 850×590 布局')
    await capture(page, screenshot, first, second)
    phase('收起到系统托盘后继续 MCP 查询并从第二次启动恢复窗口')
    await trayRoundTrip(page, ipc, async () => {
      await restricted.workspace(primary, true)
      await shared.workspace(alternate)
      if (process.env.DOCKYARD_MEASURE) {
        await delay(5000)
        const sample = await promisify(execFile)('pwsh.exe',
          ['-NoProfile', '-File', 'scripts/idle.ps1', '-ApplicationId', String(pid)], { windowsHide: true })
        metrics.trayIdle = JSON.parse(sample.stdout)
        await restricted.workspace(primary, true)
      }
    })
    phase('浅色主题、命令面板和状态栏入口')
    await page.keyboard.press('Control+,')
    await page.getByRole('button', { name: '浅色', exact: true }).click()
    await page.keyboard.press('Control+k')
    const search = page.locator('.dy-palette input')
    await search.fill('/常驻')
    await search.press('Enter')
    await select(page, first)
    await screenshot(page, 'agents-light', [field(page, 'row').filter({ hasNotText: first.name }).filter({ hasNotText: second.name })])
    await page.keyboard.press('Control+,')
    await page.getByRole('button', { name: '深色', exact: true }).click()
    await page.locator('.dy-status').getByText(/常驻 Agent/).click()
    await page.getByTestId('agents-page').waitFor()
    phase('停止第二个 Agent 并关闭自动启动')
    await select(page, second)
    await field(page, 'stop').click()
    await field(page, 'start').waitFor()
    await verifyState(page, second, false)
    await offline(second)
    await restricted.workspace(primary, true)
  })

  await desktop('重启后核对固定密钥及停用状态', async (page, pid) => {
    await verifyState(page, first)
    await verifyState(page, second, false)
    await offline(second)
    const active = client(first, original)
    await active.initialize()
    await active.workspace(primary, true)
    await openAgents(page)
    assert(await credentials(page, first) === original)

    phase('重新启动并复用第二个 Agent 的独立令牌')
    await select(page, second)
    await field(page, 'start').click()
    await field(page, 'stop').waitFor()
    await verifyState(page, second)
    const other = client(second, independent)
    await other.initialize()
    await other.projects([primary, alternate], primary)

    phase('编辑白名单、撤销原项目并授予端口查询')
    await save(page, pid, first, [primary, alternate], [alternate], true)
    await active.initialize()
    await active.projects([alternate], primary)
    await active.denied('dockyard_workspace')
    await active.denied('dockyard_workspace', { projectId: primary.id })
    await active.workspace(alternate)
    await active.port(pid)

    phase('轮换令牌并验证旧令牌返回 HTTP 401')
    await select(page, first)
    await confirm(page, pid, first, 'rotate')
    rotated = await credentials(page, first)
    assert(rotated !== original && rotated !== independent)
    const renewed = client(first, rotated)
    await renewed.unauthorized(original)
    await renewed.initialize()
    await renewed.workspace(alternate)
    await other.unauthorized(rotated)
    await other.workspace(primary, true)
    phase('仅授权独立测试客户端读取主项目和端口')
    await save(page, pid, second, [primary, alternate], [primary], true)
    await other.denied('dockyard_workspace', { projectId: alternate.id })
  })

  const { measureIdle } = await import('./measure.mjs')
  if (process.env.DOCKYARD_MEASURE) {
    phase('无调试器重启后核对两个 Agent 的进程归属并测量空闲开销')
    metrics.agentIdle = await measureIdle(async pid => {
      await client(first, rotated).port(pid)
      await client(second, independent).port(pid)
    })
  }
  phase('轻量托盘启动、独立 MCP 客户端和同进程恢复桌面')
  metrics.trayOnlyIdle = await measureIdle(async (pid, restored) => {
    await client(first, rotated).port(pid)
    await client(first, rotated).workspace(alternate)
    const api = client(second, independent)
    await api.projects([primary], primary)
    await api.workspace(primary, true)
    await api.port(pid)
    if (!restored && process.env.DOCKYARD_PROBE && !metrics.agentProbe) {
      metrics.agentProbe = await probe(second, independent, pid, alternate.id)
    }
  }, { tray: true, seconds: process.env.DOCKYARD_MEASURE ? 10 : 2 })

  await desktop('重启后核对编辑、轮换与重新启用的持久性', async (page, pid) => {
    await verifyState(page, first)
    await verifyState(page, second)
    const renewed = client(first, rotated)
    const other = client(second, independent)
    await renewed.initialize()
    await renewed.unauthorized(original)
    await renewed.projects([alternate], primary)
    await renewed.workspace(alternate)
    await other.initialize()
    await other.port(pid)
    await openAgents(page)
    assert(await credentials(page, first) === rotated)
    assert(await credentials(page, second) === independent)

    phase('删除两个 QA Agent 并确认监听已释放')
    await remove(page, pid, first)
    await other.workspace(primary, true)
    await remove(page, pid, second)
  })
  phase('无启用项的轻量启动回退到正常窗口')
  await run(async page => {
    await page.locator('.dy-dashboard').waitFor()
    const items = await ipc(page, 'agent_list')
    assert(items.every(item => !item.enabled && !item.running))
  }, undefined, ['--tray'])
}
