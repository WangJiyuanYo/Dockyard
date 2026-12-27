import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

async function waitForPort(fixture, list) {
  for (let attempt = 0; attempt < 60 && fixture.exitCode === null; attempt++) {
    const row = (await list()).find(row => row.pid === fixture.pid && row.address === '127.0.0.1' && row.protocol === 'TCP')
    if (row) return row.port
    await delay(100)
  }
  throw new Error('回环测试服务未监听')
}

export async function verifyPortKill(page, { pid, step, screenshot, cancel, ipc }) {
  const java = process.env.DOCKYARD_QA_JAVA === '1'
  const name = java ? 'java.exe' : 'node.exe'
  const list = () => ipc(page, 'list_ports')
  await step(`UI21 无项目时查找 ${name}，取消后仅结束专用回环服务`, async () => {
    const marker = randomUUID()
    const preferred = java && !(await list()).some(row => row.port === 8080) ? '8080' : '0'
    const directory = java ? await mkdtemp(join(tmpdir(), 'dockyard-qa-port-')) : null
    const fixture = java
      ? spawn('java.exe', [`-Ddockyard.qa=dockyard-qa-port-${marker}`, '-Djava.net.preferIPv4Stack=true',
        '-m', 'jdk.httpserver', '-b', '127.0.0.1', '-p', preferred, '-d', directory], { windowsHide: true })
      : spawn(process.execPath, ['-e', `
        require('node:net').createServer().listen(0, '127.0.0.1')
        process.on('disconnect', () => process.exit())
        setTimeout(() => process.exit(), 45000)
      `, `dockyard-qa-port-${marker}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    try {
      await once(fixture, 'spawn')
    } catch (error) {
      if (directory) await rmdir(directory)
      throw error
    }
    const exit = once(fixture, 'exit')
    try {
      const port = await waitForPort(fixture, list)
      console.log('UI21', name, 'PID', fixture.pid, 'TCP', port)
      await page.keyboard.press('Control+,')
      await page.getByRole('button', { name: '浅色', exact: true }).click()
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
      await page.keyboard.press('Control+7')
      await page.getByTestId('ports-search').fill(`${port}`)
      const row = page.locator(`[data-testid="ports-row"][data-port="${port}"][data-pid="${fixture.pid}"][data-protocol="TCP"][data-address="127.0.0.1"]`)
      const kill = row.getByTestId('ports-kill')
      await kill.waitFor()
      assert.equal((await row.getAttribute('data-process')).toLowerCase(), name)
      assert(await row.getByTestId('ports-http').isDisabled())
      assert(await kill.isEnabled())
      assert.equal(await row.getByTestId('ports-release').count(), 0)
      await screenshot(page, 'ports-external-light')
      if (cancel) {
        const before = await page.getByTestId('ports-updated').getAttribute('datetime')
        await cancel(() => kill.click())
        await page.waitForFunction(previous => document.querySelector('[data-testid=ports-updated]')?.dateTime !== previous, before)
        assert.equal(fixture.exitCode, null)
        assert(await kill.isEnabled())
        const args = ['-NoProfile', '-File', 'scripts/confirm-port-fixture.ps1', String(pid), String(fixture.pid), String(port), marker]
        await Promise.all([kill.click(), promisify(execFile)('pwsh.exe', args, { windowsHide: true, timeout: 18000 })])
        assert.deepEqual(await Promise.race([exit, delay(6000, null, { ref: false })]), [1, null])
        await row.waitFor({ state: 'detached' })
        await page.locator('[data-testid="ports-occupancy"][data-occupied="false"]').waitFor()
        await page.locator('.dy-toast').filter({ hasText: `已结束 ${name} · PID ${fixture.pid}` }).waitFor()
        await screenshot(page, 'ports-terminated')
      }
      await page.keyboard.press('Control+,')
      await page.getByRole('button', { name: '深色', exact: true }).click()
      await page.keyboard.press('Control+1')
    } finally {
      if (fixture.exitCode === null) fixture.kill()
      await exit
      if (directory) await rmdir(directory)
    }
  })
}
