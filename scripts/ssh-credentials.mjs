import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { withSshFixture } from './ssh-fixture.mjs'

export async function verifySshCredentials({ run, ipc, screenshot }) {
  await withSshFixture(async test => {
    const content = await readFile(test.keyPath, 'utf8')
    const redactions = [content.split('\n')[1], test.phrase, test.credential, 'keyContent', 'PRIVATE KEY']
    const ids = {}
    const profiles = async page => {
      const raw = await ipc(page, 'load_state')
      for (const term of redactions) assert(!raw.includes(term), 'Credential material in workspace')
      const data = JSON.parse(raw)
      return data.projects.find(project => project.id === data.current).ssh?.Local?.servers ?? []
    }
    const desktop = check => run(async (page, pid) => {
      await page.keyboard.press('Control+Shift+s')
      const field = name => page.getByTestId(`ssh-${name}`)
      const server = id => field('server').and(page.locator(`[value="${id}"]`))
      await field('page').waitFor()
      const answer = action => promisify(execFile)('pwsh.exe', [
        '-NoProfile', '-NonInteractive', '-File', 'scripts/confirm-ssh-fixture.ps1',
        String(pid), test.marker, String(test.port), test.fingerprint, test.keyHash, action,
      ], { windowsHide: true, timeout: 19000 })
      const fill = async secret => {
        await field('secret').focus()
        await page.keyboard.insertText(secret)
      }
      const connect = async (action, error) => {
        const before = test.reads
        await Promise.all([field('connect').click(), action ? answer(action) : Promise.resolve()])
        if (error) {
          await field('error').filter({ hasText: error }).waitFor()
          assert.equal(test.reads, before)
          return
        }
        await field('share').waitFor({ timeout: 12000 })
        assert.equal(test.reads, before + 1)
        await field('disconnect').click()
        await field('status').filter({ hasText: /^未连接$/ }).waitFor()
        await field('stored').waitFor()
        assert.equal(await field('secret').count(), 0)
        assert.equal(await field('key-content').count(), 0)
      }
      await check({ page, field, server, answer, fill, connect })
    })

    await desktop(async ({ page, field, fill, connect }) => {
      for (const mode of ['login', 'key', 'inline']) {
        if (await field('add').count()) await field('add').click()
        await field('name').fill(`QA · ${mode}`)
        await field('host').fill(test.host)
        await field('user').fill(test.user)
        await field('port').fill(String(test.port))
        if (mode !== 'login') await field('auth').selectOption(mode)
        if (mode === 'key') await field('key-path').fill(test.keyPath)
        if (mode === 'inline') {
          await field('key-content').focus()
          await page.keyboard.insertText(content)
        }
        assert(!(await field('remember').isChecked()))
        await field('remember').check()
        if (mode === 'login') {
          await screenshot(page, 'ssh-remember')
          await fill(randomUUID())
          await connect('trust', '认证失败')
          assert(!(await profiles(page)).some(item => item.name === 'QA · login'))
        }
        await fill(mode === 'login' ? test.credential : test.phrase)
        await connect(mode === 'inline' ? 'inline-save' : mode === 'key' ? 'key' : null)
        const profile = (await profiles(page)).find(item => item.name === `QA · ${mode}`)
        assert(profile?.credentialId && profile.id !== profile.credentialId)
        ids[mode] = profile.id
      }
    })
    assert.equal(test.signed, 2)
    assert.equal(test.reads, 3)
    await desktop(async ({ page, field, server, answer, fill, connect }) => {
      await field('stored').waitFor()
      assert.equal(await server(ids.inline).getAttribute('aria-current'), 'true')
      assert.equal(test.reads, 3)
      await screenshot(page, 'ssh-remembered')
      const original = page.viewportSize()
      await page.setViewportSize({ width: 850, height: 590 })
      assert(await field('page').locator('.ssh-content').evaluate(node => node.scrollWidth <= node.clientWidth + 1))
      await screenshot(page, 'ssh-remembered-compact')
      await page.setViewportSize(original ?? { width: 1360, height: 870 })
      await connect('inline-reuse')
      await server(ids.key).click()
      await field('stored').waitFor()
      await connect('key')
      assert.equal(test.signed, 4)
      await server(ids.login).click()
      await field('stored').waitFor()
      await field('user').fill('different-user')
      assert.equal(await field('stored').count(), 0)
      assert(await field('secret').evaluate(node => !node.value))
      await field('user').fill(test.user)
      await field('stored').waitFor()
      await connect()
      const originalId = (await profiles(page)).find(item => item.id === ids.login).credentialId
      await field('replace').click()
      await field('remember').check()
      await fill(randomUUID())
      await connect(null, '认证失败')
      assert((await profiles(page)).find(item => item.id === ids.login).credentialId === originalId)
      await field('reuse').click()
      await connect()
      test.credential = randomUUID()
      redactions.push(test.credential)
      await field('replace').click()
      await field('remember').check()
      await fill(test.credential)
      await connect()
      const replaced = (await profiles(page)).find(item => item.id === ids.login).credentialId
      assert(replaced && replaced !== originalId)
      await connect()
      for (const id of [ids.login, ids.inline, ids.key]) {
        await server(id).click()
        await field('stored').waitFor()
        await Promise.all([field('erase').click(), answer('erase')])
        await page.getByText('已忘记凭据。', { exact: true }).waitFor()
        assert(!(await profiles(page)).find(item => item.id === id).credentialId)
      }
      await Promise.all([field('forget').click(), answer('forget')])
    })
    await desktop(async ({ field, server }) => {
      for (const id of Object.values(ids)) {
        await server(id).click()
        assert.equal(await field('stored').count(), 0)
        assert(await field('secret').evaluate(node => !node.value))
        assert(!(await field('remember').isChecked()))
      }
    })
  })
}
