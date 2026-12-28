import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { start } from './share-desktop.mjs'
import { withSshFixture } from './ssh-fixture.mjs'

export async function verifySshMulti(page, { pid, screenshot }) {
  const field = name => page.getByTestId(`ssh-${name}`)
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
    return field('server').inputValue()
  }

  await withSshFixture(first => withSshFixture(async second => {
    await page.keyboard.press('Control+Shift+s')
    const firstId = await connect(first, 'QA · 订单服务器', true)
    await java('orders-api.jar')
    await field('add').click()
    const secondId = await connect(second, 'QA · 对账服务器', false)
    assert.notEqual(secondId, firstId)
    await count(2)
    await java('settlement.jar')
    assert.equal(await field('java-row').filter({ hasText: 'orders-api.jar' }).count(), 0)
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 850, height: 590 })
    assert(await field('page').evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    await screenshot(page, 'ssh-multiple-compact')
    await page.setViewportSize(viewport ?? { width: 1360, height: 870 })

    await field('server').selectOption(firstId)
    await java('orders-api.jar')
    assert.equal(first.reads, 1)
    await field('server').selectOption(secondId)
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
    assert.equal(await field('server').inputValue(), firstId)
    await field('server').selectOption(secondId)
    await field('refresh').click()
    await field('status').filter({ hasText: /^已连接$/ }).waitFor()
    assert.equal(second.reads, 2)
    assert.equal(first.reads, 1)
    await field('disconnect').click()
    await count(1)
    await assertFirst()
    await field('server').selectOption(firstId)
    await java('orders-api.jar')
    await field('disconnect').click()
    await count(0)
    await client.stopped()
    assert.equal(first.attempts, 1)
    assert.equal(second.attempts, 1)
  }, 'settlement.jar'))
}
