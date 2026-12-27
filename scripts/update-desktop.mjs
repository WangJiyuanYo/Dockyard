import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'

const flags = process.argv.slice(2)
const current = flags.includes('--current')
const direct = flags.includes('--direct')
const install = flags.includes('--install')
const valid = flags.every(flag => ['--current', '--direct', '--install'].includes(flag))
assert(valid && new Set(flags).size === flags.length && !(current && install),
  '用法：node scripts/update-desktop.mjs [--direct] [--current | --install]')
assert.equal(process.platform, 'win32', '需要 Windows WebView2')
const hosted = process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_OS === 'Windows' &&
  process.env.RUNNER_ENVIRONMENT === 'github-hosted'
assert(!install || hosted, '--install 仅允许在全新 GitHub 托管的 Windows runner 上运行')

const repository = fileURLToPath(new URL('../', import.meta.url))
const executable = resolve(repository, 'qa-output/dockyard-qa.exe')
const helper = resolve(repository, 'scripts/confirm-update-fixture.ps1')
const identifier = 'dev.dockyard.workbench.qa'
const production = 'dev.dockyard.workbench'
const from = '0.10.0'
const { version: target } = JSON.parse(await readFile(resolve(repository, 'package.json'), 'utf8'))
assert(/^\d+\.\d+\.\d+$/.test(target) && target !== from, 'package.json 需要不同于基线的正式版本')
const backup = `${executable}.${from}.bak`
const marker = randomUUID()
const downloadTimeout = 20 * 60 * 1000
const field = (page, name) => page.getByTestId(`update-${name}`)
const ipc = (page, command) => page.evaluate(name => window.__TAURI_INTERNALS__.invoke(name), command)
const invokes = (request, command) => request.method() === 'POST' &&
  ['http:', 'https:'].some(scheme => request.url() === `${scheme}//ipc.localhost/${command}`)

async function fingerprint(path, requireQa = true) {
  const file = await lstat(path)
  assert(file.isFile() && file.nlink === 1 && (await realpath(path)).toLowerCase() === path.toLowerCase(),
    `拒绝链接或重定向的 QA 文件 ${path}`)
  const bytes = await readFile(path)
  if (requireQa) assert(bytes.includes(identifier), `文件缺少 QA 标识 ${path}`)
  return createHash('sha256').update(bytes).digest('hex')
}

async function fixture(action, args = [], timeout = 25000) {
  const { stdout } = await promisify(execFile)('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', helper, '-Action', action, ...args,
  ], { windowsHide: true, timeout })
  return stdout.trim()
}

async function launch() {
  const child = spawn(executable, [], {
    cwd: repository, windowsHide: true, stdio: install ? 'inherit' : 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --dockyard-update-qa=${marker}`,
    },
  })
  await once(child, 'spawn')
  child.once('exit', (code, signal) => console.log('Dockyard QA', child.pid, 'exit', code, signal ?? ''))
  child.unref()
  return child
}

async function verifyApp(page, version, restarted = false) {
  const id = await ipc(page, 'plugin:app|identifier')
  assert(id === identifier || (hosted && install && restarted && version === target && id === production),
    '只允许本次 QA 窗口及其在托管 runner 上启动的新版')
  assert.equal(await ipc(page, 'plugin:app|version'), version)
  const info = await ipc(page, 'updater_info')
  assert.equal(info.version, version)
  assert.equal(info.portable, true, '只允许免安装版')
  assert.equal(info.automatic, id === production)
  return id
}

async function attach(child, version, restarted = false) {
  const action = restarted ? 'Restart' : 'Verify'
  const args = ['-ApplicationId', String(child.pid), '-Marker', marker, '-Version', version]
  const port = Number(await fixture(action, args, 50000))
  assert(Number.isInteger(port) && port > 0 && port <= 65535, '无效的 WebView2 端口')
  let browser
  let page
  try {
    const deadline = Date.now() + 30000
    let backoff = 100
    while (!page && Date.now() < deadline) {
      if (!restarted) assert.equal(child.exitCode, null, 'QA 程序已提前退出')
      if (!browser?.isConnected()) {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1500 }).catch(() => null)
      }
      const pages = browser?.contexts().flatMap(context => context.pages())
        .filter(item => /^https?:\/\/tauri\.localhost\//.test(item.url())) ?? []
      assert(pages.length <= 1, '存在多个本地 WebView2 窗口')
      page = pages[0]
      if (!page) {
        await delay(backoff)
        backoff = Math.min(1000, backoff * 2)
      }
    }
    assert(page, '未连接到本次启动的 WebView2')
    const session = await browser.newBrowserCDPSession()
    const { processInfo } = await session.send('SystemInfo.getProcessInfo')
    await session.detach()
    const browsers = processInfo.filter(item => item.type.toLowerCase() === 'browser')
    assert.equal(browsers.length, 1)
    args.push('-BrowserId', String(browsers[0].id))
    const identity = () => fixture(action, args)
    const pid = Number(await identity())
    assert(Number.isSafeInteger(pid) && pid > 0 && (restarted ? pid !== child.pid : pid === child.pid))
    page.setDefaultTimeout(10000)
    await page.locator('.dy-rail').waitFor()
    const id = await verifyApp(page, version, restarted)
    console.log('PASS', await page.title(), id, version, 'PID', pid, 'WebView2', browsers[0].id)
    return { browser, page, pid, version, identity, args, id, restarted }
  } catch (error) {
    await browser?.close().catch(() => {})
    throw error
  }
}

async function settings(page, version) {
  await page.keyboard.press('Control+,')
  const panel = field(page, 'panel')
  await panel.getByText(`当前版本 v${version} · 便携版`, { exact: true }).waitFor()
  await panel.getByText('当前构建仅支持手动检查', { exact: true }).waitFor()
  await field(page, 'check').waitFor()
}

async function invokeFromUi(page, button, command, timeout) {
  const [response] = await Promise.all([
    page.waitForResponse(item => invokes(item.request(), command), { timeout }),
    field(page, button).click(),
  ])
  const args = response.request().postDataJSON()
  assert.equal(args.direct, direct)
  if (command === 'updater_download') assert.equal(args.version, target)
  const result = await response.json()
  assert.equal(response.headers()['tauri-response'], 'ok', `${command} 失败 ${String(result).slice(0, 200)}`)
  return result
}

async function manualCheck(page) {
  const release = await invokeFromUi(page, 'check', 'updater_check', 60000)
  const panel = field(page, 'panel')
  if (current) {
    assert.equal(release, null, '当前版本仍有可用更新')
    await panel.getByRole('status').filter({ hasText: /^已是最新版本$/ }).waitFor()
    for (const name of ['available', 'download', 'install', 'notes', 'cancel']) assert(!await field(page, name).isVisible())
    console.log('PASS 手动检查返回空，界面确认已是最新版本')
    return
  }
  assert.equal(release?.version, target, `预期发现 ${target}`)
  assert.equal(typeof release.notes, 'string')
  await panel.getByText(`新版本 v${target}`, { exact: true }).waitFor()
  await field(page, 'download').waitFor()
  const notes = field(page, 'notes')
  await notes.waitFor()
  assert.equal((await notes.textContent()).trim(), release.notes.trim() || '此版本暂无更新说明')
  if (release.date) await panel.getByText(release.date.split('T')[0], { exact: true }).waitFor()
}

async function skipAndRecheck(page) {
  const skip = field(page, 'skip')
  const badge = field(page, 'available')
  const isSkipped = async () => await skip.innerText() === '撤销跳过'
  const previouslySkipped = await isSkipped()
  try {
    if (previouslySkipped) await skip.click()
    await badge.filter({ hasText: `v${target}` }).waitFor()
    await page.keyboard.press('Control+1')
    await field(page, 'panel').waitFor({ state: 'hidden' })
    await badge.click()
    await skip.filter({ hasText: '跳过此版' }).click()
    await field(page, 'panel').getByText(`已跳过 v${target}`).waitFor()
    for (const name of ['available', 'download', 'notes']) await field(page, name).waitFor({ state: 'hidden' })
    await manualCheck(page)
    await skip.filter({ hasText: '撤销跳过' }).waitFor()
    assert(!await badge.isVisible(), '手动重查不应恢复已跳过的状态栏提示')
  } finally {
    if (!await field(page, 'panel').isVisible()) await page.keyboard.press('Control+,')
    if (await skip.isVisible() && await isSkipped() !== previouslySkipped) await skip.click()
  }
  if (!previouslySkipped) await badge.waitFor()
  console.log('PASS 状态栏、跳过和手动重查')
}

async function download(page) {
  const probe = await page.evaluateHandle(async version => {
    const { invoke, transformCallback } = window.__TAURI_INTERNALS__
    const event = 'updater-progress'
    const progress = { count: 0, received: 0, total: null, valid: true }
    const handler = transformCallback(({ payload }) => {
      const { received, total } = payload
      progress.valid &&= payload.version === version && Number.isSafeInteger(received) && received >= progress.received &&
        (total === null || (Number.isSafeInteger(total) && total >= received)) &&
        (progress.total === null || progress.total === total)
      progress.received = received
      progress.total = total
      progress.count++
    })
    const eventId = await invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler })
    return {
      progress,
      async stop() {
        window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener(event, eventId)
        await invoke('plugin:event|unlisten', { event, eventId })
      },
    }
  }, target)
  try {
    const panel = field(page, 'panel')
    console.log('下载并等待应用验签，超时 20 分钟')
    const [result] = await Promise.all([
      invokeFromUi(page, 'download', 'updater_download', downloadTimeout),
      panel.getByRole('progressbar').waitFor(),
      panel.locator('[data-testid="update-cancel"]:enabled').waitFor(),
      field(page, 'available').filter({ hasText: '下载中' }).waitFor(),
    ])
    assert.equal(result, null)
    await panel.getByText(`已下载 v${target}`, { exact: true }).waitFor()
    await field(page, 'available').filter({ hasText: '待安装' }).waitFor()
    await field(page, 'cancel').waitFor({ state: 'hidden' })
    await field(page, 'install').waitFor()
    const progress = await probe.evaluate(state => state.progress)
    assert(progress.valid && progress.count > 0 && progress.received > 0, '缺少有效的新版下载进度')
    if (progress.total !== null) assert.equal(progress.received, progress.total, '下载字节数不完整')
    console.log('PASS 下载验签', progress.received, 'bytes', progress.count, '次进度事件')
  } catch (error) {
    const cancel = field(page, 'cancel')
    if (await cancel.isVisible() && await cancel.isEnabled()) await cancel.click().catch(() => {})
    throw error
  } finally {
    await probe.evaluate(state => state.stop())
    await probe.dispose()
  }
}

async function exercise(page, version) {
  await settings(page, version)
  const automatic = field(page, 'auto')
  const network = field(page, 'direct')
  const originalAuto = await automatic.isChecked()
  const originalDirect = await network.isChecked()
  try {
    await automatic.uncheck()
    await network.setChecked(direct)
    assert.equal(await network.isChecked(), direct)
    console.log('GitHub 下载站直连', direct)
    await manualCheck(page)
    if (current) return
    await skipAndRecheck(page)
    await download(page)
  } finally {
    await network.setChecked(originalDirect)
    await automatic.setChecked(originalAuto)
  }
}

async function answerPrompt(app, action, original) {
  assert(!current && app.id === identifier && !app.restarted && app.version === from)
  assert(action === 'Cancel' || (action === 'Install' && install && hosted))
  assert.equal(await fingerprint(executable), original)
  await verifyApp(app.page, from)
  const [request] = await Promise.all([
    app.page.waitForRequest(item => invokes(item, 'updater_install')).then(async request => {
      assert.equal(request.postDataJSON().version, target)
      await fixture(action, app.args)
      return request
    }),
    field(app.page, 'install').click(),
  ])
  if (action === 'Cancel') {
    await field(app.page, 'panel').getByRole('status').filter({ hasText: /^已取消安装$/ }).waitFor()
    assert.equal(await (await request.response()).json(), false)
    assert(await field(app.page, 'install').isEnabled())
    assert.equal(Number(await app.identity()), app.pid)
    await verifyApp(app.page, from)
    assert.equal(await fingerprint(executable), original)
    console.log('PASS 拒绝安装后原进程、版本与可执行文件不变')
  }
}

async function waitForExit(child) {
  const deadline = Date.now() + 30000
  while (child.exitCode === null && !child.signalCode && Date.now() < deadline) await delay(150)
  assert.equal(child.exitCode, 0, `QA 进程 ${child.pid} 未正常退出`)
}

async function closeWindow(app) {
  assert.equal(Number(await app.identity()), app.pid)
  assert.equal(await verifyApp(app.page, app.version, app.restarted), app.id)
  await Promise.all([
    app.page.waitForEvent('close', { timeout: 15000 }),
    app.page.locator('.dy-titlebar').getByTitle('关闭', { exact: true }).click(),
  ])
}

async function run() {
  const original = await fingerprint(executable)
  const version = await fixture('Preflight')
  assert(version === from || (current && version === target), `更新测试需要 ${from} QA，最新版检查请用 --current`)
  if (install) await assert.rejects(lstat(backup), { code: 'ENOENT' }, `备份已存在，请先检查 ${backup}`)
  const child = await launch()
  let app = await attach(child, version)
  let closing = false
  try {
    await exercise(app.page, version)
    if (!current) await answerPrompt(app, 'Cancel', original)
    if (install) {
      await answerPrompt(app, 'Install', original)
      await waitForExit(child)
      await app.browser.close()
      assert.equal(await fingerprint(backup), original, '备份与旧版文件不一致')
      assert.notEqual(await fingerprint(executable, false), original, '可执行文件未被替换')
      app = await attach(child, target, true)
      console.log('PASS 原位升级和自动重启，保留', backup)
    }
    closing = true
    await closeWindow(app)
    if (!install) await waitForExit(child)
  } catch (error) {
    if (!closing && !app.page.isClosed()) {
      const status = await field(app.page, 'panel').getByRole('status').allInnerTexts().catch(() => [])
      if (status.length) console.error(status.join(' ').slice(0, 240))
      await closeWindow(app).catch(() => console.warn(`未能安全关闭测试窗口 PID ${app.pid}，未强停进程`))
    }
    throw error
  } finally {
    await app.browser.close().catch(() => {})
  }
}

await run()
