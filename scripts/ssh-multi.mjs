import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { start } from './share-desktop.mjs'
import { withSshFixture } from './ssh-fixture.mjs'

export async function verifySshMulti(page, { pid, screenshot }) {
  const field = name => page.getByTestId(`ssh-${name}`)
  const server = id => field('server').and(page.locator(`[value="${id}"]`))
  const selected = () => field('server').and(page.locator('[aria-current=true]')).getAttribute('value')
  const sidebar = field('server-list')
  const share = name => page.getByTestId(`share-${name}`)
  const count = value => field('count').filter({ hasText: `${value} 台在线` }).waitFor()
  const java = name => field('java-row').filter({ hasText: name }).waitFor()
  const address = fixture => `${fixture.user}@${fixture.host}:${fixture.port}`
  const connect = async (fixture, name, save) => {
    await field('host').fill(fixture.host)
    await field('port').fill(String(fixture.port))
    await field('user').fill(fixture.user)
    await field('name').fill(name)
    if (save) await field('save').click()
    await field('secret').fill(fixture.credential)
    const answer = promisify(execFile)('pwsh.exe', [
      '-NoProfile', '-NonInteractive', '-File', 'scripts/confirm-ssh-fixture.ps1',
      String(pid), fixture.marker, String(fixture.port), fixture.fingerprint, fixture.keyHash, 'trust',
    ], { windowsHide: true, timeout: 19000 })
    try {
      await Promise.all([field('connect').click(), answer])
      await field('share').waitFor({ timeout: 12000 })
    } finally {
      if (answer.child.exitCode === null) answer.child.kill()
    }
    return selected()
  }

  await withSshFixture(first => withSshFixture(async second => {
    await page.keyboard.press('Control+Shift+s')
    await field('host').waitFor()
    assert.equal(await sidebar.count(), 0)
    const firstId = await connect(first, 'QA · 订单服务器', true)
    await java('orders-api.jar')
    await field('add').click()
    const secondId = await connect(second, 'QA · 对账服务器', false)
    assert.notEqual(secondId, firstId)
    await count(2)
    assert.equal(await sidebar.getByTestId('ssh-server').count(), 2)
    assert.match(await server(firstId).innerText(), /订单服务器[\s\S]*已连接/)
    assert.match(await server(secondId).innerText(), /对账服务器[\s\S]*已连接 · 临时/)
    await java('settlement.jar')
    assert.equal(await field('java-row').filter({ hasText: 'orders-api.jar' }).count(), 0)
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 850, height: 590 })
    const content = field('page').locator('.ssh-content')
    assert(await content.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    const rail = await page.locator('.dy-rail').boundingBox()
    const list = await sidebar.boundingBox()
    const detail = await content.boundingBox()
    assert(Math.abs(list.x - rail.x - rail.width) <= 2)
    assert(Math.abs(detail.x - list.x - list.width) <= 2 && list.width >= 172)
    await screenshot(page, 'ssh-multiple-compact')
    await page.setViewportSize(viewport ?? { width: 1360, height: 870 })

    await server(firstId).click()
    await java('orders-api.jar')
    assert.equal(first.reads, 1)
    await server(secondId).click()
    await java('settlement.jar')
    assert.equal(second.reads, 1)

    await field('share').click()
    await share('ssh-target').selectOption({ label: address(first) })
    await share('port').fill('0')
    await share('ssh-java').check()
    const client = await start(page, pid, 'sshJava', first.port)
    async function assertFirst() {
      const response = await client.call('dockyard_ssh_java')
      const items = response.result.structuredContent.items
      assert(items.some(item => item.name === 'orders-api.jar'))
      assert(!items.some(item => item.name === 'settlement.jar'))
    }
    await assertFirst()
    await share('ssh-summary').getByRole('button').click()
    assert.equal(await selected(), firstId)
    await server(secondId).click()
    await field('refresh').click()
    await field('status').filter({ hasText: /^已连接$/ }).waitFor()
    assert.equal(second.reads, 2)
    assert.equal(first.reads, 1)
    await field('disconnect').click()
    await count(1)
    await server(secondId).getByText('未连接 · 临时', { exact: true }).waitFor()
    await assertFirst()
    await field('secret').fill(second.credential)
    await field('connect').click()
    await field('share').waitFor()
    await count(2)
    await field('share').click()
    await share('stop').click()
    await client.stopped()
    await share('ssh-target').selectOption({ label: address(first) })
    await share('port').fill('0')
    await share('ssh-java').check()
    await share('ssh-target').selectOption({ label: address(second) })
    await share('ssh-docker').check()
    const both = await start(page, pid, 'sshMulti', first.port, undefined, second.port)
    const targets = await both.call('dockyard_ssh_targets')
    assert.deepEqual(targets.result.structuredContent.targets, [
      { target: 's1', java: true, paths: false, docker: false },
      { target: 's2', java: false, paths: false, docker: true },
    ])
    assert((await both.call('dockyard_ssh_java')).result.isError)
    assert((await both.call('dockyard_ssh_java', { target: 's2' })).result.isError)
    assert((await both.call('dockyard_ssh_java', { target: 's1' })).result.structuredContent.items.some(item => item.name === 'orders-api.jar'))
    assert((await both.call('dockyard_ssh_docker', { target: 's2' })).result.structuredContent.items.some(item => item.name === 'orders-db'))
    const overview = await both.call('dockyard_ssh_inventory', { target: 's2', limit: 1 })
    assert(overview.result.structuredContent.docker.items.length <= 1)
    assert(!('java' in overview.result.structuredContent))
    assert((await both.call('dockyard_ssh_inventory')).result.isError)
    await share('ssh-summary').first().getByRole('button').click()
    await java('orders-api.jar')
    await field('disconnect').click()
    await both.stopped()
    await count(1)
    await server(secondId).click()
    await field('disconnect').click()
    await count(0)
    assert.equal(first.attempts, 1)
    assert.equal(second.attempts, 2)
  }, 'settlement.jar'))
}
