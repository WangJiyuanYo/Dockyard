import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { exercise, projectName, verifyAdditions, verifyGit, verifyRestart } from './workflows.mjs'
import { verifyDevelopment } from './development.mjs'
import { verifyPortKill } from './port-kill.mjs'
import { kubeQaEnv, verifyKube, verifyKubeVersions } from './kube-desktop.mjs'
import { createKubeFixture } from './kube-fixture.mjs'
import { verifySharedKube, verifySharing } from './share-desktop.mjs'
import { verifyOperations } from './kube-operations.mjs'

const output = resolve('qa-output')
await mkdir(output, { recursive: true })
const executable = resolve(output, 'dockyard-qa.exe')
const errors = []
const metrics = { firstPaintMs: [] }
const dialogs = Boolean(process.env.DOCKYARD_DIALOGS) || process.argv.includes('--dialogs')
const ssh = process.argv.includes('--ssh')
const sshMulti = process.argv.includes('--multi')
const connectionsOnly = process.argv.includes('--connections') || ssh
const versions = process.argv.includes('--versions')
const operations = process.argv.includes('--operations')
const agents = process.argv.includes('--agents')
const http = process.argv.includes('--http')
const mcpHttp = process.argv.includes('--mcp-http')
const privacy = process.argv.includes('--privacy')
assert(!privacy || process.argv.length === 3, '私密空间测试需要独立运行')
assert(!http || process.argv.length === 3, 'HTTP 与工具箱专项需要独立运行')
assert(!mcpHttp || (process.argv.includes('--dialogs') && process.argv.slice(2).every(flag => ['--mcp-http', '--dialogs'].includes(flag))),
  'UI38 需要单独运行 --dialogs --mcp-http')
const sensitive = agents || http || privacy || mcpHttp
assert(!agents || (process.argv.includes('--dialogs') && process.argv.slice(2).every(flag => ['--agents', '--dialogs'].includes(flag))),
  'UI30 需要单独运行 --dialogs --agents')
assert(!ssh || (dialogs && !versions && !operations), 'SSH UI 测试需要单独运行 --ssh --dialogs')
assert(!sshMulti || (ssh && !process.argv.includes('--credentials')), '--multi 需要和 --ssh 一起使用')
assert(!operations || dialogs, 'UI25 需要 --dialogs 才能核对并确认 QA 连接')
assert(!versions || dialogs, 'UI24 需要 --dialogs 才能核对并确认 QA 连接')
const results = []
const started = new Date().toISOString()
let agentPhase = '重置 QA 项目'
async function report(status, error) {
  const failure = error ? String(error.message ?? error).slice(0, 1200) : undefined
  const data = JSON.stringify({ started, status, dialogs, versions, operations, ssh, agents: agents || undefined, metrics, results, failure }, null, 2)
  if (agents) return writeFile(resolve(output, 'desktop-agents.json'), data)
  if (http) return writeFile(resolve(output, 'desktop-http.json'), data)
  if (mcpHttp) return writeFile(resolve(output, 'desktop-mcp-http.json'), data)
  if (privacy) return writeFile(resolve(output, 'desktop-privacy.json'), data)
  await writeFile(resolve(output, 'desktop-results.json'), data)
  const suite = ssh ? 'ssh' : operations ? 'operations' : versions ? 'versions' : connectionsOnly ? 'connections' : 'full'
  await writeFile(resolve(output, `desktop-${suite}.json`), data)
}
async function step(name, check) {
  const before = Date.now()
  try {
    await check()
    results.push({ name, status: 'passed', ms: Date.now() - before })
    console.log('PASS', name)
  } catch (error) {
    results.push({ name, status: 'failed', ms: Date.now() - before })
    console.error('FAIL', name)
    throw error
  }
}
if (!sensitive) await rm(resolve(output, 'failure.png'), { force: true })
await report('running')
const screenshot = (page, name, mask = []) => page.screenshot({ scale: 'css', path: resolve(output, `${name}.png`), mask })
const ipc = (page, command, args) => page.evaluate(([cmd, data]) => window.__TAURI_INTERNALS__.invoke(cmd, data), [command, args])

async function run(check, kubeEnv = kubeQaEnv, args = []) {
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  const start = Date.now()
  const child = spawn(executable, args, {
    windowsHide: true,
    env: { ...process.env, ...kubeEnv, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` },
  })
  const exit = once(child, 'exit')
  let browser
  let page
  try {
    for (let attempt = 0; attempt < 150 && !browser && child.exitCode === null; attempt++) {
      try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1500 }) }
      catch { await delay(100) }
    }
    assert(browser, '无法连接测试窗口，请关闭其他 QA 实例')
    for (let attempt = 0; attempt < 80 && !page; attempt++) {
      page = browser.contexts().flatMap(context => context.pages()).find(item => item.url().includes('tauri.localhost'))
      if (!page) await delay(100)
    }
    assert(page, '找不到本地 WebView2 页面')
    page.setDefaultTimeout(6500)
    page.on('pageerror', error => errors.push(sensitive ? 'pageerror' : error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(sensitive ? 'console' : message.text().slice(0, 300)) })
    await page.locator('.dy-rail').waitFor()
    assert.equal(await ipc(page, 'plugin:app|identifier'), 'dev.dockyard.workbench.qa')
    await delay(150)
    await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0)
    const paint = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime)
    metrics.firstPaintMs.push(Math.round(paint - start))
    console.log('PID', child.pid, 'process to first contentful paint ms', metrics.firstPaintMs.at(-1))
    await check(page, child.pid)
    await page.getByTitle('关闭', { exact: true }).first().click()
    const result = await Promise.race([exit, delay(6000, null, { ref: false })])
    assert(result, '关闭窗口超时')
  } catch (error) {
    if (sensitive) throw error
    await report('failed', error)
    if (page && !page.isClosed()) {
      await screenshot(page, 'failure').catch(() => {})
      console.error((await page.locator('body').innerText().catch(() => '')).slice(0, 500))
    }
    throw error
  } finally {
    await browser?.close().catch(() => {})
    if (child.exitCode === null) child.kill()
  }
}

async function resetProjects(page, beforeImport, destination = '.dy-dashboard') {
  const raw = JSON.parse(await ipc(page, 'load_state'))
  if (raw) {
    await ipc(page, 'save_state', { payload: JSON.stringify({
      ...raw, projects: [], current: '', theme: 'dark',
      layout: { left: 222, right: 254, bottom: 340, projects: true, actions: true },
      ...(!agents && {
        standaloneSsh: undefined, recent: [], favorites: [],
        runner: { scripts: [], history: [] }, mcp: { servers: [], favorites: [], bindings: {}, history: [], templates: [] },
      }),
    }) })
    await page.reload()
    await page.locator('.dy-rail').waitFor()
  }
  await beforeImport?.()
  await ipc(page, 'plugin:event|emit', { event: 'tauri://drag-drop', payload: { paths: [resolve('.'), resolve('src-tauri')], position: { x: 50, y: 50 } } })
  await page.locator(destination).waitFor()
}

if (!sensitive) await run(async (page, pid) => {
  const cancel = dialogs ? async trigger => {
    await Promise.all([trigger(), promisify(execFile)('pwsh.exe', ['-NoProfile', '-File', 'scripts/cancel-dialog.ps1', String(pid)], { windowsHide: true, timeout: 18000 })])
  } : undefined
  await resetProjects(page, async () => {
    await screenshot(page, 'welcome')
    if (!connectionsOnly) await verifyPortKill(page, { pid, step, screenshot, cancel, ipc })
    if (ssh && !process.argv.includes('--credentials')) {
      const { verifySshMulti } = await import('./ssh-multi.mjs')
      await step('UI37 独立 SSH 多连接、清单切换、选择性断开与 MCP 授权隔离', () =>
        verifySshMulti(page, { pid, screenshot }))
    }
  })
  if (ssh) {
    if (sshMulti || process.argv.includes('--credentials')) return
    const { verifySsh } = await import('./ssh-desktop.mjs')
    await step('UI26 SSH 双认证、指纹拒绝、Java 与 Docker 清单、刷新及取消', () =>
      verifySsh(page, { pid, screenshot, ipc }))
    const { verifySshSharing } = await import('./ssh-sharing.mjs')
    await step('UI27 SSH 分级共享、MCP 查询与刷新、界面同步、断开撤销', () =>
      verifySshSharing(page, { pid, screenshot, ipc }))
    const { verifySshInline } = await import('./ssh-inline.mjs')
    return step('UI28 SSH 粘贴私钥、输入清理、原生确认、加密及无口令签名', () =>
      verifySshInline(page, { pid, screenshot, ipc }))
  }
  const verifyConnections = async () => {
    await verifyKube(page, { step, screenshot, ipc, pid, cancel,
      verifySharedKube: (view, fixture) => verifySharedKube(view, { ...fixture, pid, ipc, screenshot }) })
    await verifySharing(page, { step, screenshot, ipc, pid, cancel, projectName })
  }
  if (connectionsOnly) return verifyConnections()
  const task = page.getByPlaceholder('正在处理什么？')
  await task.fill('验证工作现场与工具切换')
  await page.getByPlaceholder('下次从这里继续').fill('检查 Release 构建')
  await page.keyboard.press('Control+s')
  await page.getByRole('dialog').getByRole('button', { name: '保存现场' }).click()
  await page.getByText('上次现场', { exact: true }).waitFor()
  const before = Date.now()
  await page.locator('.dy-project').filter({ hasText: 'src-tauri' }).click()
  await page.locator('h1').filter({ hasText: 'src-tauri' }).waitFor()
  metrics.switchMs = Date.now() - before
  assert.equal(await task.inputValue(), '')
  await page.locator('.dy-project').filter({ hasText: projectName }).click()
  assert.equal(await task.inputValue(), '验证工作现场与工具切换')
  await page.keyboard.press('Control+k')
  await page.locator('.dy-palette input').fill('sjc')
  await page.locator('.dy-palette').getByText('时间戳转换').click()
  await page.locator('.tb-root').waitFor()
  await page.keyboard.press('Control+4')
  await screenshot(page, 'tools')
  await page.keyboard.press('Control+3')
  await page.locator('main').getByText('服务', { exact: true }).first().waitFor()
  await screenshot(page, 'mcp')
  await page.keyboard.press('Control+1')
  await page.keyboard.press('Control+j')
  await page.locator('.dy-panel textarea').first().waitFor()
  await screenshot(page, 'runner')
  await page.keyboard.press('Control+j')
  await page.keyboard.press('Control+,')
  await page.getByRole('button', { name: '浅色', exact: true }).click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await screenshot(page, 'settings')
  await page.getByRole('button', { name: '深色', exact: true }).click()
  await page.keyboard.press('Control+1')
  await delay(800)
  await screenshot(page, 'dashboard')
  await page.locator('.dy-actions').getByText('npm · build', { exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.dy-panel textarea')?.value === 'npm run build')
  await page.keyboard.press('Control+j')
  await exercise(page, { step, screenshot, ipc, cancel })
  await verifyAdditions(page, { step, screenshot, ipc })
  await verifyDevelopment(page, { step, screenshot, ipc, cancel })
  await verifyConnections()
  await page.setViewportSize({ width: 850, height: 590 })
  await screenshot(page, 'compact')
  assert(await page.locator('.dy-titlebar').evaluate(header => header.scrollWidth <= header.clientWidth))
  await page.getByPlaceholder('正在处理什么？').fill('修改后的工作笔记')
  await page.locator('.dy-last button').click()
  const dialog = page.getByRole('dialog')
  for (const box of await dialog.getByRole('checkbox').all()) await box.uncheck()
  await dialog.getByText('仅恢复工作台').click()
  assert.equal(await task.inputValue(), '验证工作现场与工具切换')
})
if (!sensitive && !connectionsOnly) await run(async page => {
  await page.locator('.dy-dashboard').waitFor()
  assert.equal(await page.getByPlaceholder('正在处理什么？').inputValue(), '验证工作现场与工具切换')
  await page.keyboard.press('Control+2')
  await page.locator('.dy-entry-body').waitFor()
  await screenshot(page, 'snapshots')
  await page.keyboard.press('Control+1')
  await verifyRestart(page, step)
  await verifyGit(page, { step, screenshot, ipc })
  if (process.env.DOCKYARD_MEASURE) {
    await delay(3000)
    metrics.idle = JSON.parse((await promisify(execFile)('pwsh.exe', ['-NoProfile', '-File', 'scripts/idle.ps1'], { windowsHide: true })).stdout)
  }
  if (process.env.DOCKYARD_QA_HOLD) await delay(Number(process.env.DOCKYARD_QA_HOLD))
})
try {
  if (privacy) {
    const { verifyPrivacy } = await import('./privacy-desktop.mjs')
    await verifyPrivacy({ run, step, ipc, screenshot, resetProjects, phase: name => { agentPhase = name } })
  }
  if (http) {
    const { verifyHttpProfiles } = await import('./http-desktop.mjs')
    await verifyHttpProfiles({ run, step, ipc, screenshot, resetProjects, phase: name => { agentPhase = name } })
  }
  if (mcpHttp) {
    const { verifyHttpSharing } = await import('./http-desktop.mjs')
    await step('UI38 MCP 执行已授权 HTTP 请求、写入确认、正文脱敏及环境撤销', () =>
      run((page, pid) => verifyHttpSharing(page, pid, { resetProjects, screenshot })))
  }
  if (agents) {
    const { verifyAgents } = await import('./agent-desktop.mjs')
    await step('UI30 常驻 Agent 固定令牌、项目隔离、启停、编辑、轮换与删除', async () => {
      await run(page => resetProjects(page))
      await verifyAgents({ run, ipc, screenshot, projectName, metrics, phase: name => { agentPhase = name } })
      agentPhase = '检查 WebView 异常和控制台错误'
      assert.equal(errors.length, 0)
    })
  }
  if (ssh && !sshMulti) {
    const { verifySshCredentials } = await import('./ssh-credentials.mjs')
    await step('UI29 SSH 凭据加密保存、跨进程复用、替换与忘记', () => verifySshCredentials({ run, ipc, screenshot }))
  }
  if (versions) {
    console.log('UI24 按需访问 dl.k8s.io 下载 stable-1.20.txt 对应的 Windows amd64 kubectl，已有缓存时复用')
    await step('UI24 kubectl 自动下载、校验、跨上下文切换、缓存复用与手动兼容性提示', () =>
      createKubeFixture({ versions: true }).run(test =>
        run((page, pid) => verifyKubeVersions(page, { pid, ipc, screenshot, test }), test.env)))
  }
  if (operations) {
    await step('UI25 多集群并行、MCP 分级授权、隔离诊断、生产变更确认及撤销', () =>
      createKubeFixture({ operations: true }).run(test =>
        run((page, pid) => verifyOperations(page, { pid, ipc, screenshot, test }), test.env)))
  }
  if (!agents) await step('UI16 无未捕获异常或 WebView 控制台错误', async () => assert.deepEqual(errors, []))
} catch (error) {
  const location = sensitive && error?.stack?.match(/\b(?:(?:agent|http|privacy)-)?desktop\.mjs:\d{1,5}:\d{1,4}\b/)?.[0]
  const failure = sensitive ? new Error(`${privacy ? '私密空间' : http ? 'HTTP 专项' : 'UI30'}失败（${agentPhase}）${location ? ` scripts/${location}` : ''}`) : error
  await report('failed', failure)
  throw failure
}
await report('passed')
console.log('Desktop checks passed', metrics)
