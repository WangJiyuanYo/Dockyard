import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { projectName } from './workflows.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const label = (root, name) => root.getByLabel(name, { exact: true })
const library = page => page.getByRole('navigation', { name: '凭据列表' })
const preview = page => page.getByTestId('private-preview')
const modal = page => page.getByRole('dialog')
const menu = page => button(page, '私密空间')
async function redactSelection(page, text) {
  const box = preview(page)
  await box.dblclick({ position: { x: 40, y: 18 } })
  assert(await box.evaluate((node, value) => node.value.slice(node.selectionStart, node.selectionEnd) === value, text))
  const hide = button(page, '脱敏选中内容')
  assert(await hide.isEnabled())
  await hide.click()
  await page.waitForFunction(value => !document.querySelector('[data-testid="private-preview"]')?.value.includes(value), text)
}
const cancel = async (page, pid, name) => {
  const [response] = await Promise.all([
    page.waitForResponse(result => /\/private_(copy|restore)$/.test(result.url()), { timeout: 20000 }),
    button(page, name).click(),
    promisify(execFile)('pwsh.exe', ['-NoProfile', '-File', 'scripts/cancel-dialog.ps1', String(pid)], { windowsHide: true, timeout: 18000 }),
  ])
  assert.equal(await response.json(), false)
}

async function add(page, type, name, values, global = false) {
  await button(page, '新建凭据').click()
  const form = modal(page)
  await button(form, type).click()
  await form.getByLabel('显示名称').fill(name)
  if (global) await label(form, '保存范围').selectOption('global')
  for (const [field, value] of Object.entries(values)) await label(form, field).fill(value)
  await button(form, '保存凭据').click()
  await form.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name, exact: true }).waitFor()
}

async function remove(page, name) {
  await library(page).getByText(name, { exact: true }).click()
  await button(page, '删除凭据').click()
  await button(modal(page), '确认删除').click()
  await library(page).getByText(name, { exact: true }).waitFor({ state: 'hidden' })
}

export async function verifyPrivacy({ run, step, ipc, screenshot, resetProjects, phase }) {
  const user = randomUUID()
  const secret = randomUUID()
  const link = `https://${randomUUID()}.invalid/test`
  const shared = randomUUID()
  const multiline = `${randomUUID()}\n${randomUUID()}`
  const connection = `redis://${randomUUID()}.invalid:6379`
  const login = '订单服务 · 只读账号'
  const sharedLabel = `QA 公共标识 ${randomUUID().slice(0, 6)}`
  const values = [user, secret, link, shared, multiline, connection]
  const assertSafe = text => assert(values.every(value => !text.includes(value)))
  await run(async (page, pid) => {
    await step('UI34 私密凭据、字段保留、收藏和环境切换', async () => {
      await resetProjects(page, async () => {
        phase('未添加项目时创建全局凭据')
        await page.keyboard.press('Control+Shift+l')
        const scope = { projectId: null, environment: 'Local' }
        for (const item of await ipc(page, 'private_list', { scope })) {
          if (item.global && /^QA 公共标识 [\da-f]{6}$/.test(item.name)) await remove(page, item.name)
        }
        await add(page, '私密文本', sharedLabel, { 私密文本: shared })
      })
      phase('当前项目创建账号、密钥和连接信息')
      await menu(page).click()
      await add(page, '账号密码', login, { 用户名: user, 密码: secret, 连接地址: link })
      await button(page, '收藏凭据').click()
      await button(page, '取消收藏').waitFor()
      await add(page, '密钥', '构建签名 · 测试', { 密钥: randomUUID() })
      await button(page, '编辑').click()
      const field = label(modal(page), '密钥')
      assert.equal(await field.inputValue(), '')
      await field.fill('a'.repeat(65537))
      await button(modal(page), '保存凭据').click()
      await modal(page).getByRole('alert').filter({ hasText: '密钥超过 64 KiB' }).waitFor()
      assert.equal((await field.inputValue()).length, 65537)
      await field.fill(multiline)
      assert(await field.evaluate(node => getComputedStyle(node).webkitTextSecurity === 'disc'))
      await field.press('Control+Enter')
      await modal(page).waitFor({ state: 'hidden' })
      await add(page, '连接信息', '缓存服务 · 内网', { 连接信息: connection })
      phase('搜索与密文编辑')
      await page.getByPlaceholder('搜索名称、类型或范围').fill('只读')
      await button(page, '编辑').click()
      for (const name of ['用户名', '密码', '连接地址']) assert.equal(await label(modal(page), name).inputValue(), '')
      await button(modal(page), '保存凭据').click()
      await modal(page).waitFor({ state: 'hidden' })
      assertSafe(await page.locator('body').innerHTML())
      await screenshot(page, 'privacy-library')
      phase('拒绝原生复制')
      await cancel(page, pid, '复制密码')
      await button(page, '收藏').click()
      assert.equal(await library(page).getByRole('button').count(), 1)
      phase('生产环境隔离')
      await label(page, '当前环境').selectOption('Production')
      await library(page).getByText(sharedLabel, { exact: true }).waitFor()
      assert.equal(await library(page).getByText(login, { exact: true }).count(), 0)
      await label(page, '当前环境').selectOption('Local')
      await library(page).getByText(login, { exact: true }).waitFor()
      phase('同环境下项目隔离')
      await page.locator('.dy-project').filter({ hasText: 'src-tauri' }).click()
      await menu(page).click()
      await library(page).getByText(sharedLabel, { exact: true }).waitFor()
      assert.equal(await library(page).getByRole('button').count(), 1)
      await page.locator('.dy-project').filter({ hasText: projectName }).click()
      await menu(page).click()
      await library(page).getByText(login, { exact: true }).waitFor()
    })
  })
  await run(async (page, pid) => {
    await step('UI35 重启后加密读取、脱敏还原、拒绝与清理', async () => {
      phase('重启后读取凭据')
      await page.keyboard.press('Control+k')
      await page.getByRole('dialog').getByRole('textbox').fill('文本脱敏')
      await page.keyboard.press('Enter')
      const input = label(page, '待脱敏文本')
      await input.waitFor()
      await page.keyboard.press('Control+Shift+l')
      await library(page).getByText(login, { exact: true }).waitFor()
      await button(page, '文本脱敏').click()
      await input.waitFor()
      const raw = await ipc(page, 'load_state')
      assertSafe(raw)
      assert(!raw.includes(login) && !raw.includes(sharedLabel))
      const scope = { projectId: JSON.parse(raw).current, environment: 'Local' }
      const metadata = await ipc(page, 'private_list', { scope })
      assertSafe(JSON.stringify(metadata))
      assert(metadata.some(item => item.name === login && item.hasLink && item.favorite))
      phase('精确匹配、重复占位符和内置规则')
      const extra = randomUUID()
      const manual = 'UnlistedId'
      await input.fill([manual, manual, ...values, secret, `API_KEY=${extra}`].join('\n'))
      const [response] = await Promise.all([
        page.waitForResponse(result => result.url().endsWith('/private_mask')),
        input.press('Control+Enter'),
      ])
      const { session } = await response.json()
      assert(session)
      await preview(page).waitFor()
      const masked = await preview(page).inputValue()
      assertSafe(masked)
      assert(!masked.includes(extra))
      assert.equal(masked.split('\n')[3], masked.split('\n')[8])
      assert.equal((masked.match(/\{\{/g) ?? []).length, 8)
      assertSafe(await page.locator('body').innerHTML())
      await page.setViewportSize({ width: 860, height: 600 })
      assert(await page.locator('.pv-page').evaluate(node => node.scrollWidth <= node.clientWidth))
      const copy = button(page, '复制脱敏结果')
      assert(await copy.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight - 28))
      phase('重复选区、原有映射及预览复制')
      await redactSelection(page, manual)
      const amended = await preview(page).inputValue()
      assertSafe(amended)
      assert(amended.endsWith(masked.split('\n').slice(2).join('\n')))
      assert.equal(amended.split('\n')[0], amended.split('\n')[1])
      await page.getByText('10 处已替换 · 8 个不同值').waitFor()
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: async text => { window.qaCopiedPreview = text === document.querySelector('[data-testid="private-preview"]').value },
        })
      })
      await copy.click()
      assert(await page.evaluate(() => {
        delete navigator.clipboard.writeText
        return window.qaCopiedPreview
      }))
      await screenshot(page, 'privacy-preview')
      phase('带有本次占位符的回复与外部占位符')
      await button(page, '还原回复').click()
      const reply = label(page, '带占位符的回复')
      await reply.fill('无效占位符')
      await button(page, '还原并复制').click()
      await page.getByText('没有本次可还原的占位符').waitFor()
      await reply.fill(`解决方案 ${amended}`)
      await cancel(page, pid, '还原并复制')
      await Promise.all([
        page.waitForResponse(result => result.url().endsWith('/private_forget')),
        button(page, '清空').click(),
      ])
      assert.equal(await input.inputValue(), '')
      phase('撤销映射及删除测试记录')
      await assert.rejects(ipc(page, 'private_mask', { scope, text: manual, selected: manual, session, detect: false }), /映射已清除/)
      await input.fill(`${manual}\n普通回归检查`)
      await button(page, '脱敏预览').click()
      assert(await button(page, '复制脱敏结果').isDisabled())
      await redactSelection(page, manual)
      assert(await button(page, '复制脱敏结果').isEnabled())
      await Promise.all([
        page.waitForResponse(result => result.url().endsWith('/private_forget')),
        label(page, '当前环境').selectOption('Dev'),
      ])
      assert.equal(await preview(page).count(), 0)
      await label(page, '当前环境').selectOption('Local')
      await button(page, '凭据库').click()
      await remove(page, login)
      await remove(page, '构建签名 · 测试')
      await remove(page, '缓存服务 · 内网')
      await remove(page, sharedLabel)
      const remaining = await ipc(page, 'private_list', { scope })
      assert(!remaining.some(row => [login, sharedLabel].includes(row.name)))
    })
  })
}
