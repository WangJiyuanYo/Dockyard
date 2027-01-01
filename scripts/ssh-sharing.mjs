import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { start } from './share-desktop.mjs'
import { withSshFixture } from './ssh-fixture.mjs'

const targets = 'dockyard_ssh_targets'
const java = 'dockyard_ssh_java'
const docker = 'dockyard_ssh_docker'
const inventory = 'dockyard_ssh_inventory'

export async function verifySshSharing(page, { pid, ipc, screenshot }) {
  const ssh = name => page.getByTestId(`ssh-${name}`)
  const share = name => page.getByTestId(`share-${name}`)
  const compact = async name => {
    const original = page.viewportSize()
    await page.setViewportSize({ width: 850, height: 590 })
    await delay(250)
    for (const element of [share('page'), page.locator('.mh-root')]) {
      assert(await element.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    }
    if (name.includes('running')) {
      const box = await share('copy-config').boundingBox()
      assert(box && box.y >= 0 && box.y + box.height <= 560, '复制配置应在窄窗口首屏可见')
      const stop = await share('stop').boundingBox()
      const copy = await share('copy-url').boundingBox()
      assert(stop && copy && Math.abs(stop.y - copy.y) <= 1, '共享操作应保持在同一行')
    }
    await screenshot(page, name)
    await page.setViewportSize(original ?? { width: 1360, height: 870 })
  }
  const theme = async name => {
    await page.keyboard.press('Control+,')
    await page.getByRole('button', { name, exact: true }).click()
    await page.keyboard.press('Control+Shift+s')
    await ssh('page').waitFor()
  }
  await withSshFixture(async test => {
    const fingerprint = test.fingerprint
    const answer = action => promisify(execFile)('pwsh.exe', [
      '-NoProfile', '-NonInteractive', '-File', 'scripts/confirm-ssh-fixture.ps1',
      String(pid), test.marker, String(test.port), fingerprint, test.keyHash, action,
    ], { windowsHide: true, timeout: 19000 })
    const connect = async first => {
      await ssh('secret').fill(test.credential)
      await Promise.all([ssh('connect').click(), first ? answer('trust') : Promise.resolve()])
      await ssh('share').waitFor({ timeout: 12000 })
      await ssh('share').click()
      await share('ssh').waitFor()
      await share('port').fill('0')
      for (const option of ['workspace', 'ports', 'ssh-java', 'ssh-paths', 'ssh-docker']) {
        assert(!(await share(option).isChecked()))
      }
      assert(await share('start').isDisabled())
      assert(await share('ssh-paths').isDisabled())
    }
    const check = async (client, name, args = {}) => {
      const result = await client.call(name, args)
      const text = JSON.stringify(result)
      for (const hidden of [test.user, `${test.host}:${test.port}`, test.marker, test.credential, test.phrase, test.fingerprint, client.token]) {
        assert(!text.includes(hidden), 'Private connection data in MCP response')
      }
      assert(!result.error && !result.result.isError)
      return result.result.structuredContent
    }
    await ssh('add').click()
    await ssh('name').fill('订单服务')
    await ssh('host').fill(test.host)
    await ssh('port').fill(String(test.port))
    await ssh('user').fill(test.user)
    await ssh('save').click()
    await connect(true)
    await share('ssh-java').check()
    await share('ssh-paths').check()
    await share('ssh-java').uncheck()
    assert(!await share('ssh-paths').isChecked())
    await share('ssh-java').check()
    const basic = await start(page, pid, 'sshJava', test.port)
    assert.deepEqual(basic.list, [targets, java, inventory])
    assert(basic.tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint))
    assert.deepEqual(await check(basic, targets), {
      targets: [{ target: 's1', java: true, paths: false, docker: false }],
    })
    assert((await basic.call(docker)).error)
    assert((await basic.call(targets, { target: 's1' })).result.isError)
    const result = await check(basic, java, { port: 8080 })
    assert.deepEqual(result.items, [{ pid: 3648, name: 'orders-api.jar', ports: [8080, 8443] }])
    assert.deepEqual(result.stats, { distinctPorts: 2 })
    const overview = await check(basic, inventory, { port: 8080, limit: 1 })
    assert.deepEqual(overview.java.items, result.items)
    assert.equal(overview.target, 's1')
    assert(!('docker' in overview))
    assert.equal((await check(basic, java, { query: '/srv/orders' })).total, 0)
    for (const args of [{ port: 0 }, { target: 's2' }, { paths: true }, { command: 'ls' }, { limit: 101 }]) {
      assert((await basic.call(java, args)).result.isError)
    }
    assert.equal(test.reads, 1)
    await share('stop').click()
    await basic.stopped()
    await share('port').fill('0')
    await share('ssh-java').check()
    await share('ssh-paths').check()
    await share('ssh-docker').check()
    await page.mouse.move(20, 30)
    await page.locator('.dy-toast').waitFor({ state: 'hidden' })
    await screenshot(page, 'ssh-share-options')
    await compact('ssh-share-options-compact')
    await share('ports').check()
    const full = await start(page, pid, 'sshFull', test.port)
    assert.deepEqual(full.list, ['dockyard_port', targets, java, docker, inventory])
    const local = (await full.call('dockyard_port', { port: test.port })).result.structuredContent
    assert(local.owners.some(owner => owner.pid === process.pid))
    assert(full.token !== basic.token)
    const first = await check(full, java, { limit: 1, target: 's1', refresh: true })
    assert.equal(first.items[0].path, '/srv/orders/orders-api.jar')
    assert.equal(first.total, 3)
    assert.equal(first.nextOffset, 1)
    const rest = await check(full, java, { offset: first.nextOffset })
    assert.equal(rest.collectedAt, first.collectedAt)
    assert.equal(rest.items.length, 2)
    assert.equal(rest.nextOffset, null)
    assert.equal((await check(full, java, { query: '/opt/jdk-21' })).total, 1)
    const db = await check(full, docker, { port: 5432, query: 'orders' })
    assert.equal(db.items[0].ports, '127.0.0.1:5432->5432/tcp')
    assert.deepEqual((await check(full, docker)).stats, { running: 2, composeServices: 2, dockerVersion: '27.5.1' })
    test.mode = 'partial'
    assert((await full.call(docker, { refresh: true })).result.isError)
    assert.equal((await check(full, docker)).collectedAt, first.collectedAt)
    test.mode = 'warning'
    assert((await check(full, docker, { refresh: true })).warnings.length)
    assert.deepEqual((await check(full, java)).warnings, [])
    test.mode = 'ok'
    const latest = await check(full, java, { refresh: true })
    assert.equal(test.reads, 5)
    await share('calls').filter({ hasText: docker }).waitFor()
    assert(!(await share('calls').innerText()).includes('/opt/'))
    await page.locator('.share-preview summary').click()
    await page.locator('.share-preview pre').waitFor()
    assert(!(await page.locator('.share-preview pre').innerText()).includes(full.token))
    await page.locator('.share-preview summary').click()
    await page.mouse.move(20, 30)
    await page.locator('.dy-toast').waitFor({ state: 'hidden' })
    await screenshot(page, 'ssh-share-running')
    await compact('ssh-share-running-compact')
    await theme('浅色')
    await ssh('java-row').filter({ hasText: String(latest.items[0].pid) }).waitFor()
    await screenshot(page, 'ssh-java-light')
    await ssh('share').click()
    await share('ssh-summary').waitFor()
    await screenshot(page, 'ssh-share-light')
    await share('ssh-summary').getByRole('button').click()
    await ssh('disconnect').click()
    await full.stopped()
    await page.keyboard.press('Control+3')
    await share('open-ssh').waitFor()
    await share('open-ssh').click()
    await ssh('host').waitFor()
    await theme('深色')
    await connect(false)
    await share('ssh-docker').check()
    const onlyDocker = await start(page, pid, 'sshDocker', test.port)
    assert.deepEqual(onlyDocker.list, [targets, docker, inventory])
    assert((await onlyDocker.call(java)).error)
    const saved = await ipc(page, 'load_state')
    for (const value of [test.credential, test.fingerprint, basic.token, full.token, onlyDocker.token, 'orders-api.jar', 'orders-db']) {
      assert(!saved.includes(value), 'Private data saved in workspace')
    }
    test.mode = 'hold'
    const pending = onlyDocker.call(docker, { refresh: true }).catch(() => null)
    for (let attempt = 0; attempt < 60 && test.reads < 7; attempt++) await delay(50)
    assert.equal(test.reads, 7)
    await test.rotate()
    await onlyDocker.stopped()
    assert(!(await pending)?.result?.structuredContent)
    await page.keyboard.press('Control+Shift+s')
    await ssh('status').filter({ hasText: '未连接' }).waitFor()
    await Promise.all([ssh('forget').click(), answer('forget')])
  })
}
