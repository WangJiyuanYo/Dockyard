import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assertPodQuery, createKubeFixture, findKubectl, sha256 } from './kube-fixture.mjs'
import { verifySharedKube } from './share-desktop.mjs'

const fixture = createKubeFixture()
export const kubeQaEnv = fixture.env
const qaIdentifier = 'dev.dockyard.workbench.qa'
const stable120 = 'v1.20.15'
const stable120Hash = '6c19ac49d5f7bea3f4ba7329041728f9bd7c7bbcf1116bbec6a6611bceaca3ea'

export async function trustFixture(field, pid, { marker, config, configHash, clusters }, executable, automatic = true) {
  assert.equal(await field('exe').inputValue(), executable)
  assert.equal(await field('config').inputValue(), config)
  assert.equal(await field('auto').isChecked(), automatic)
  const script = fileURLToPath(new URL('./confirm-kube-fixture.ps1', import.meta.url))
  const args = ['-NoProfile', '-NonInteractive', '-File', script, String(pid), marker, configHash, ...clusters.map(item => String(item.port))]
  if (!automatic) args.push('-Manual')
  const answer = promisify(execFile)('pwsh.exe', args, { windowsHide: true, timeout: 18000 })
  try {
    await Promise.all([field('connect').click({ timeout: 18000 }), answer])
  } finally {
    if (answer.child.exitCode === null) answer.child.kill()
  }
}

async function verifyVersions(field, cluster, { executable, client, source = '已选程序', automatic = true }) {
  assert.equal(await field('auto').isChecked(), automatic, '自动匹配开关状态不符')
  for (const [name, value] of [['server-version', cluster.version], ['client-version', client], ['version-source', source]]) {
    await field(name).waitFor()
    assert.equal(await field(name).innerText(), value, `${cluster.context} 的 ${name} 不符`)
  }
  assert.equal(await field('version-source').getAttribute('title'), executable, '使用的 kubectl 路径不符')
  const warning = field('page').getByRole('status').filter({ hasText: /超出兼容范围|版本不兼容/ })
  if (automatic) assert.equal(await warning.count(), 0, '自动匹配后仍提示版本不兼容')
  else await warning.waitFor()
}

async function compact(page, screenshot) {
  const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  try {
    await page.setViewportSize({ width: 850, height: 590 })
    await screenshot(page, 'kube-compact')
    const overflow = await page.locator('[data-testid="kube-page"] .connection-content, .dy-rail, .dy-titlebar').evaluateAll(
      nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className))
    assert.deepEqual(overflow, [], `小窗口 Kubernetes 布局溢出 ${overflow.join(', ')}`)
  } finally {
    await page.setViewportSize(original)
  }
}

export async function verifyKube(page, { step, screenshot, ipc, pid, cancel, verifySharedKube }) {
  if (!cancel) return console.log('SKIP UI22 需要 --dialogs')
  const executable = await findKubectl()
  if (!executable) return console.log('SKIP UI22 需要仓库 release/tools/kubectl.exe')

  await step('UI22 真实 kubectl 回环连接、命名空间、命令限制与取消变更', () => fixture.run(async test => {
    const { config, requests, clusters: [cluster], namespace, otherNamespace } = test
    const { context, version, podName, otherPodName, serviceName } = cluster
    const field = name => page.getByTestId(`kube-${name}`)
    const read = async (scope, resource, name) => {
      await field('output').filter({ hasText: name }).waitFor({ timeout: 20000 })
      assert.equal(await field('context').inputValue(), context)
      assert.equal(await field('namespace').inputValue(), scope)
      const path = `/api/v1/namespaces/${scope}/${resource}`
      assert(requests.some(request => request.path === path && request.status === 200), `未查询 ${path}`)
    }
    const command = async value => {
      await field('command').fill(value)
      await field('run').click()
    }

    assert.equal(await ipc(page, 'plugin:app|identifier'), qaIdentifier)
    assert(Number.isInteger(pid) && pid > 0, '缺少 QA 进程号')
    await page.keyboard.press('Control+0')
    try {
      await field('page').waitFor()
      assert(await field('auto').isChecked(), '默认应开启自动匹配 kubectl')
      await field('exe').fill(executable)
      await field('config').fill(config)
      await screenshot(page, 'kube-connect')
      await cancel(() => field('connect').click())
      await field('error').filter({ hasText: '已取消' }).waitFor()
      assert.deepEqual(requests, [])
      assert.equal(await field('exe').inputValue(), executable)
      assert.equal(await field('config').inputValue(), config)
      await trustFixture(field, pid, test, executable)
      await read(namespace, 'pods', podName)
      await verifyVersions(field, cluster, { executable, client: version })
      assertPodQuery(requests, cluster, version)
      let checkRevoked
      if (verifySharedKube) {
        checkRevoked = await verifySharedKube(page, { podName, namespace, context })
        await field('page').waitFor()
        await read(namespace, 'pods', podName)
      }
      await screenshot(page, 'kube')

      await field('namespace').fill(otherNamespace)
      await field('namespace').press('Enter')
      await read(otherNamespace, 'pods', otherPodName)
      await checkRevoked?.()
      await command('kubectl get services')
      await read(otherNamespace, 'services', serviceName)
      await compact(page, screenshot)
      await command(`logs ${otherPodName} -c app --tail=2`)
      await field('output').filter({ hasText: `healthy ${otherNamespace}` }).waitFor({ timeout: 20000 })
      assert(requests.some(request => request.path.endsWith(`/pods/${otherPodName}/log`)))
      await field('search').fill('healthy')
      assert(!(await field('output').innerText()).includes('ready'))
      await field('search').fill('')
      await field('output').filter({ hasText: `ready ${otherPodName}` }).waitFor()

      const count = requests.length
      await command('get pods --all-namespaces')
      await field('error').filter({ hasText: '命名空间' }).waitFor()
      assert.equal(requests.length, count, '被拒命令不应访问 API')

      const change = `rollout restart deployment/${serviceName}`
      await command(change)
      const dialog = page.getByRole('dialog', { name: '重启部署', exact: true })
      await dialog.getByText(`kubectl ${change}`, { exact: true }).waitFor()
      assert((await dialog.innerText()).includes(otherNamespace))
      await cancel(() => dialog.getByTestId('kube-confirm').click())
      await field('error').filter({ hasText: '已取消' }).waitFor()
      assert.equal(requests.length, count, '取消变更不应访问 API')
      assert(requests.every(request => request.method === 'GET' && request.status === 200))
      await field('disconnect').click()
      await page.locator('[data-testid="kube-connect"]:enabled').waitFor()
      assert.equal(await field('error').count(), 0)
      const reconnect = requests.length
      await trustFixture(field, pid, test, executable)
      await read(otherNamespace, 'pods', otherPodName)
      await verifyVersions(field, cluster, { executable, client: version })
      assertPodQuery(requests.slice(reconnect), cluster, version, otherNamespace)
      const environment = page.getByLabel('当前环境', { exact: true })
      await environment.selectOption('Dev')
      await page.locator('[data-testid="kube-connect"]:enabled').waitFor()
      assert.equal(await field('output').count(), 0)
      await environment.selectOption('Local')
      await page.locator('[data-testid="kube-connect"]:enabled').waitFor()
      assert.equal(await field('config').inputValue(), config)
      assert(requests.every(request => request.method === 'GET' && request.status === 200))
    } finally {
      if (await field('disconnect').isVisible()) await field('disconnect').click().catch(() => {})
      await page.keyboard.press('Control+1')
    }
    await page.locator('.dy-dashboard').waitFor()
  }))
}

async function cachedClient(path) {
  const info = await stat(path, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return
  assert(info.isFile() && !relative(path, await realpath(path)), 'QA kubectl 缓存路径被重定向')
  assert.equal(await sha256(path), stable120Hash, `Windows amd64 kubectl ${stable120} 的 SHA-256 不符`)
  return { ino: info.ino, modified: info.mtimeNs, size: info.size }
}

export async function verifyKubeVersions(page, { pid, ipc, screenshot, test }) {
  assert.equal(await ipc(page, 'plugin:app|identifier'), qaIdentifier)
  assert(Number.isInteger(pid) && pid > 0, '缺少 QA 进程号')
  const executable = await findKubectl()
  assert(executable, 'UI24 需要仓库 release/tools/kubectl.exe')
  const { config, requests, clusters: [legacy, current], namespace } = test
  const cached = join(process.env.LOCALAPPDATA, qaIdentifier, 'kubectl', stable120, 'kubectl.exe')
  const before = await cachedClient(cached)
  const selected = { executable, client: current.version }
  const matched = { executable: cached, client: stable120, source: '本地缓存' }
  const field = name => page.getByTestId(`kube-${name}`)
  const query = async (cluster, expected, trigger, timeout = 30000) => {
    const start = requests.length
    await trigger()
    const output = field('output').filter({ hasText: cluster.podName })
    await output.or(field('error')).first().waitFor({ timeout })
    if (await field('error').isVisible()) assert.fail(`${cluster.context} 查询失败：${await field('error').innerText()}`)
    assert.equal(await field('context').inputValue(), cluster.context)
    assert.equal(await field('namespace').inputValue(), namespace)
    await verifyVersions(field, cluster, expected)
    assertPodQuery(requests.slice(start), cluster, expected.client)
  }
  const disconnect = async () => {
    await field('disconnect').click()
    await page.locator('[data-testid="kube-connect"]:enabled').waitFor()
    assert.equal(await field('error').count(), 0)
  }

  const environment = page.getByLabel('当前环境', { exact: true })
  const original = await environment.inputValue()
  await environment.selectOption('Dev')
  await page.keyboard.press('Control+0')
  await field('env').filter({ hasText: 'Dev' }).waitFor()
  assert(await field('auto').isChecked(), '首次连接应默认开启自动匹配')
  await field('exe').fill(executable)
  await field('config').fill(config)
  assert.deepEqual(requests, [])
  const source = before ? '本地缓存' : '自动下载'
  await query(legacy, { ...matched, source }, () => trustFixture(field, pid, test, executable), before ? 30000 : 300000)
  const installed = await cachedClient(cached)
  assert(installed, `未找到 stable-1.20.txt 对应的 ${cached}`)
  if (before) assert.deepEqual(installed, before, '已有缓存被替换')
  console.log('UI24', source, stable120, 'SHA-256', stable120Hash)
  await screenshot(page, 'kube-version-matched')

  const beforeSharing = requests.length
  const revoked = await verifySharedKube(page, { pid, ipc, screenshot, podName: legacy.podName, context: legacy.context, namespace })
  const shared = requests.slice(beforeSharing).filter(request => request.path.endsWith('/pods'))
  assert.equal(shared.length, 1)
  assert.equal(shared[0].client, stable120)
  assert.equal(shared[0].context, legacy.context)
  const beforeCancel = requests.length
  current.holdVersion = true
  try {
    await field('context').selectOption(current.context)
    await field('version-progress').waitFor()
    await revoked()
    await field('cancel').click()
    await field('error').filter({ hasText: '取消' }).waitFor()
    assert.equal(await field('run').count(), 0)
    assert.equal(await field('client-version').count(), 0)
    assert(requests.slice(beforeCancel).every(request => request.context === current.context && request.path === '/version'))
    await screenshot(page, 'kube-version-cancel')
  } finally {
    current.holdVersion = false
  }
  await query(current, selected, () => field('version-retry').click())
  await query(legacy, matched, () => field('context').selectOption(legacy.context))
  assert.deepEqual(await cachedClient(cached), installed, '切回旧集群时未复用缓存')
  await disconnect()
  await field('auto').uncheck()
  await query(legacy, { ...selected, automatic: false }, () => trustFixture(field, pid, test, executable, false))
  await screenshot(page, 'kube-version-manual')
  await disconnect()

  const count = requests.length
  await field('auto').check()
  await field('versions-toggle').click()
  const row = field('versions').getByRole('listitem').filter({ has: page.getByText(stable120, { exact: true }) })
  await row.getByText(cached, { exact: true }).waitFor()
  await field('version-input').fill('1.19')
  assert(await field('install').isDisabled())
  await field('version-input').fill(stable120)
  assert(await field('install').isEnabled())
  await field('install').click()
  await page.locator('[data-testid="kube-install"]:enabled').waitFor()
  assert.equal(await field('error').count(), 0)
  await field('version-ready').filter({ hasText: stable120 }).waitFor()
  await row.getByRole('button', { name: '使用', exact: true }).click()
  assert.equal(await field('exe').inputValue(), cached)
  assert(!(await field('auto').isChecked()))
  await screenshot(page, 'kube-versions')
  const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  await page.setViewportSize({ width: 850, height: 590 })
  await screenshot(page, 'kube-versions-compact')
  for (const element of [field('page'), field('versions'), page.locator('.kube-manager')]) {
    assert(await element.evaluate(node => node.scrollWidth <= node.clientWidth + 1), '版本管理窄屏下出现横向溢出')
  }
  await page.setViewportSize(originalSize)
  assert.equal(requests.length, count, '选择已下载版本不应连接集群')
  assert.deepEqual(await cachedClient(cached), installed, '手动模式不应替换缓存')
  assert(requests.every(request => request.method === 'GET' && request.status === 200))
  await field('exe').fill(executable)
  await field('auto').check()
  await environment.selectOption(original)
  await page.keyboard.press('Control+1')
  await page.locator('.dy-dashboard').waitFor()
}
