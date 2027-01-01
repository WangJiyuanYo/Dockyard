import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createPrivateKey, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import ssh2 from 'ssh2'
import { withSshFixture } from './ssh-fixture.mjs'

export async function verifySshInline(page, { pid, screenshot, ipc }) {
  const field = name => page.getByTestId(`ssh-${name}`)
  const area = field('key-content')
  const masked = () => area.evaluate(node => getComputedStyle(node).webkitTextSecurity === 'disc')
  const cleared = async () => {
    for (const input of [area, field('secret')]) {
      assert(await input.evaluate(node => !node.value), 'SSH input should be empty')
    }
    assert(await masked(), 'Private key field should be masked')
  }
  const sample = async () => {
    await area.fill('仅用于测试遮挡和清除')
    await field('secret').fill('sample')
    await field('key-toggle').click()
    assert(!(await masked()))
  }
  const error = text => field('error').filter({ hasText: text }).waitFor()
  const online = () => field('share').waitFor({ timeout: 12000 })
  const disconnect = async () => {
    await field('disconnect').click()
    await field('connect').waitFor()
    await cleared()
  }
  await withSshFixture(async test => {
    const answer = action => promisify(execFile)('pwsh.exe', [
      '-NoProfile', '-NonInteractive', '-File', 'scripts/confirm-ssh-fixture.ps1',
      String(pid), test.marker, String(test.port), test.fingerprint, test.keyHash, action,
    ], { windowsHide: true, timeout: 19000 })
    const sign = async (key, phrase, action) => {
      assert(await masked())
      await area.focus()
      await page.keyboard.insertText(key)
      if (phrase) {
        await field('secret').focus()
        await page.keyboard.insertText(phrase)
      }
      const submit = action === 'inline-trust' ? area.press('Control+Enter') : field('connect').click()
      await Promise.all([submit, answer(action)])
    }
    await field('add').click()
    await field('name').fill('SSH · 粘贴私钥')
    await field('host').fill(test.host)
    await field('port').fill(String(test.port))
    await field('user').fill(test.user)
    await field('auth').selectOption({ label: '粘贴私钥' })
    await cleared()
    assert.equal(await field('key-path').count(), 0)
    await screenshot(page, 'ssh-inline-dark')
    await sample()
    await field('key-clear').click()
    await cleared()
    await sample()
    await field('auth').selectOption('key')
    await field('auth').selectOption('inline')
    await cleared()
    for (const [name, value] of [['host', test.host], ['port', String(test.port)], ['user', test.user]]) {
      await sample()
      await field(name).fill(value + '0')
      await cleared()
      await field(name).fill(value)
    }
    await sample()
    await page.keyboard.press('Control+,')
    await page.getByRole('button', { name: '浅色', exact: true }).click()
    await page.keyboard.press('Control+Shift+s')
    await cleared()
    await delay(220)
    await screenshot(page, 'ssh-inline')
    const original = page.viewportSize()
    await page.setViewportSize({ width: 850, height: 590 })
    await delay(220)
    await screenshot(page, 'ssh-inline-compact')
    const container = await field('page').boundingBox()
    const submit = await field('connect').boundingBox()
    assert(await field('page').evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    assert(container && submit && submit.y + submit.height <= container.y + container.height, '连接按钮应在首屏')
    await page.setViewportSize(original ?? { width: 1360, height: 870 })
    await area.fill('ssh-ed25519 AAAA')
    await field('connect').click()
    await error('公钥')
    await cleared()
    assert.equal(test.attempts, 0)

    const encrypted = await readFile(test.keyPath, 'utf8')
    await area.focus()
    await page.keyboard.insertText(encrypted)
    await field('secret').focus()
    await page.keyboard.insertText(test.phrase)
    await field('save').click()
    await delay(500)
    const saved = await ipc(page, 'load_state')
    assert(saved.includes('SSH · 粘贴私钥'))
    for (const value of [encrypted.split('\n')[1], test.phrase, test.marker, 'keyContent', 'PRIVATE KEY']) {
      assert(!saved.includes(value), 'Unexpected SSH credential in workspace')
    }
    const profile = await field('server').and(page.locator('[aria-current=true]')).getAttribute('value')
    await field('add').click()
    await field('server').and(page.locator(`[value="${profile}"]`)).click()
    assert.equal(await field('auth').inputValue(), 'inline')
    await cleared()
    await sign(encrypted, test.phrase, 'inline-cancel')
    await error('已取消')
    await cleared()
    assert.equal(test.attempts, 0)
    await sign(encrypted, randomUUID(), 'inline-trust')
    await error('无法解锁私钥')
    await cleared()
    assert.equal(test.signed, 0)
    await sign(`\uFEFF${encrypted.trim().replaceAll('\n', '\r\n')}\r\n`, test.phrase, 'inline')
    await online()
    assert.equal(test.signed, 1)
    assert.equal(test.reads, 1)
    assert.equal(await area.count(), 0)
    assert((await field('page').innerText()).includes('私钥认证'))
    await disconnect()
    await test.useRsa()
    const rsa = await readFile(test.keyPath, 'utf8')
    const pem = ssh2.utils.parseKey(rsa).getPrivatePEM()
    const pkcs8 = createPrivateKey(pem).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: test.phrase })
    for (const key of [rsa, pem, pkcs8]) {
      const count = test.signed
      await sign(key, key === pkcs8 ? test.phrase : '', 'inline')
      await online()
      assert.equal(test.signed, count + 1)
      assert.equal(test.reads, count + 1)
      await disconnect()
    }
    const persisted = await ipc(page, 'load_state')
    const bodies = [encrypted, rsa, pem, pkcs8].map(key => key.split('\n')[1])
    for (const term of [...bodies, test.phrase, test.marker, 'keyContent']) {
      assert(!persisted.includes(term), 'Unexpected SSH credential after signing')
    }
    await Promise.all([field('forget').click(), answer('forget')])
  })
}
