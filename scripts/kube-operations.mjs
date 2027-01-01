import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { findKubectl, assertPodQuery } from './kube-fixture.mjs'
import { trustFixture } from './kube-desktop.mjs'
import { setup, start } from './share-desktop.mjs'

const names = ['get', 'targets', 'overview', 'describe', 'logs', 'events', 'images', 'rollout_status', 'namespaces', 'nodes', 'restart', 'scale']
const prefix = 'dockyard_kube_'

async function change(test, pid, operation, call, approve) {
  const script = fileURLToPath(new URL('./confirm-kube-fixture.ps1', import.meta.url))
  const answer = step => promisify(execFile)('pwsh.exe', [
    '-NoProfile', '-NonInteractive', '-File', script, String(pid), test.marker, test.configHash,
    ...test.clusters.map(item => String(item.port)), '-Operation', operation, '-Step', step,
  ], { windowsHide: true, timeout: 15000 })
  const count = test.requests.length
  const confirmation = async () => {
    await answer('initial')
    assert.equal(test.requests.length, count, '第一次确认后不能访问 API')
    await answer(approve ? 'final' : 'cancel')
  }
  const [response] = await Promise.all([call(), confirmation()])
  if (!approve) {
    assert.equal(response.result.isError, true)
    assert.match(response.result.content[0].text, /取消/)
    assert.equal(test.requests.length, count, '取消生产变更后不能访问 API')
    return
  }
  assert(!response.result.isError, response.result.content[0].text)
  const writes = test.requests.slice(count).filter(item => item.method !== 'GET')
  const path = '/apis/apps/v1/namespaces/default/deployments/dockyard-api'
  assert.equal(writes.length, 1)
  assert.equal(writes[0].context, 'dockyard-qa')
  assert.equal(writes[0].path, operation === 'scale' ? `${path}/scale` : path)
  assert.equal(writes[0].method, 'PATCH')
  assert.equal(writes[0].status, 200)
}

async function verifyRouting(client, test, label) {
  const [legacy, current] = test.clusters
  assert.deepEqual(client.list.toSorted(), names.map(name => prefix + name).toSorted())
  for (const tool of client.tools) {
    const name = tool.name.slice(prefix.length)
    assert.equal(tool.inputSchema.additionalProperties, false)
    assert.equal(tool.annotations.readOnlyHint, !['restart', 'scale'].includes(name))
    if (name === 'targets') continue
    assert(tool.inputSchema.required.includes('target'))
    assert.deepEqual(tool.inputSchema.properties.target.enum, ['get', 'overview'].includes(name) ? ['k1', 'k2'] : ['k2'])
  }
  const read = async (name, args) => {
    const response = await client.call(prefix + name, args)
    assert(!response.error, name)
    assert(!response.result.isError, `${name} ${response.result.content[0].text}`)
    return response.result.structuredContent
  }
  const { targets } = await read('targets')
  assert.equal(targets.length, 2)
  assert.deepEqual(targets.map(item => item.label), ['连接 1', label])
  for (const [index, item] of targets.entries()) {
    const cluster = test.clusters[index]
    assert.deepEqual(item, {
      id: `k${index + 1}`, label: index ? label : '连接 1', context: cluster.context, cluster: cluster.context,
      environment: index ? 'Production' : 'Test', production: !!index, namespace: 'default', serverVersion: cluster.version,
      clientVersion: index ? current.version : 'v1.20.15',
      permissions: { diagnostics: !!index, clusterRead: !!index, changes: !!index },
    })
  }
  const start = test.requests.length
  const deployment = current.deploymentName
  for (const [name, args] of [
    ['targets', { target: 'k2' }], ['get', { resource: 'pods' }], ['get', { target: 'unknown', resource: 'pods' }],
    ['get', { target: 'k2', resource: 'secrets' }], ['get', { target: 'k1', resource: 'jobs' }],
    ['get', { target: 'k1', resource: 'pods', namespace: 'staging' }],
    ['overview', {}], ['overview', { target: 'k2', namespace: 'staging' }],
    ['logs', { target: 'k1', pod: legacy.podName }], ['nodes', { target: 'k1' }],
    ['logs', { pod: current.podName }], ['logs', { target: 'k2', pod: current.podName, tail: 2001 }],
    ['logs', { target: 'k2', pod: 'app -n staging' }], ['images', { target: 'k2', resource: 'pods', name: 'app', jsonpath: '*' }],
    ['restart', { target: 'k1', deployment }], ['scale', { target: 'k2', deployment, replicas: -1 }],
    ['restart', { target: 'k2', deployment, context: legacy.context }],
  ]) {
    const response = await client.call(prefix + name, args)
    assert.equal(response.result?.isError, true, `应拒绝 ${name}`)
  }
  assert.equal(test.requests.length, start)
  await Promise.all(targets.map(async target => {
    const result = await read('get', { target: target.id, resource: 'pods' })
    const cluster = target.id === 'k1' ? legacy : current
    assert.equal(result.context, cluster.context)
    assert(result.output.includes(cluster.podName))
    assert(test.requests.slice(start).some(item => item.context === cluster.context && item.client === target.clientVersion
      && item.path === `${cluster.prefix}/api/v1/namespaces/default/pods`))
  }))
  const query = async (name, args, value) => {
    const result = await read(name, { target: 'k2', ...args })
    assert.equal(result.target, 'k2')
    assert(result.output.includes(value), `${name} 缺少 ${value}`)
    return result.output
  }
  const overview = await query('overview', {}, current.podName)
  assert(overview.includes(current.deploymentName) && overview.includes(current.serviceName))
  await query('get', { resource: 'deployments' }, '2/2')
  await query('get', { resource: 'services' }, current.serviceName)
  await query('describe', { resource: 'pods', name: current.podName }, current.image)
  const log = await query('logs', {
    pod: current.podName, container: 'app', tail: 500, previous: true, timestamps: true, filter: 'HEALTHY',
  }, 'healthy default')
  assert(!log.includes('ready'))
  const { query: parameters } = test.requests.find(item => item.path.endsWith(`/pods/${current.podName}/log`))
  assert.equal(parameters.tailLines, '500')
  assert.equal(parameters.previous, 'true')
  assert.equal(parameters.timestamps, 'true')
  assert.equal(parameters.container, 'app')
  await query('events', {}, 'Started container app')
  await query('images', { resource: 'deployments', name: deployment }, current.image)
  await query('images', { resource: 'pods', name: current.podName }, current.image)
  await query('rollout_status', { deployment }, 'successfully rolled out')
  await query('namespaces', {}, 'staging')
  await query('nodes', {}, current.nodeName)
  return query
}

export async function verifyOperations(page, { pid, ipc, screenshot, test }) {
  assert.equal(await ipc(page, 'plugin:app|identifier'), 'dev.dockyard.workbench.qa')
  const executable = await findKubectl()
  assert(executable, 'UI25 需要仓库 release/tools/kubectl.exe')
  const [legacy, current] = test.clusters
  const field = name => page.getByTestId(`kube-${name}`)
  const share = name => page.getByTestId(`share-${name}`)
  const environment = page.getByLabel('当前环境', { exact: true })
  const original = await environment.inputValue()
  const label = `QA-${test.marker}`
  const connect = async (cluster, expected) => {
    const count = test.requests.length
    await trustFixture(field, pid, test, executable)
    await field('output').filter({ hasText: cluster.podName }).waitFor({ timeout: 300000 })
    assert.equal(await field('client-version').innerText(), expected)
    assertPodQuery(test.requests.slice(count), cluster, expected)
  }
  const compact = async (root, name) => {
    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    try {
      await page.setViewportSize({ width: 850, height: 590 })
      await screenshot(page, name)
      assert(await root.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
    } finally {
      await page.setViewportSize(size)
    }
  }
  await environment.selectOption('Production')
  await page.keyboard.press('Control+0')
  await field('env').filter({ hasText: 'Production' }).waitFor()
  assert(await field('production').isDisabled() && await field('production').isChecked())
  await environment.selectOption('Test')
  await field('env').filter({ hasText: 'Test' }).waitFor()
  assert(!await field('production').isChecked())
  await field('exe').fill(executable)
  await field('config').fill(test.config)
  await connect(legacy, 'v1.20.15')
  await field('open-context').selectOption(current.context)
  assert.equal(await field('tab').count(), 2)
  assert.equal(await field('preselect').inputValue(), current.context)
  await field('production').check()
  await field('env').filter({ hasText: 'Production' }).waitFor()
  await field('rename').click()
  await field('label').fill(label)
  await field('rename-save').click()
  await connect(current, current.version)
  const before = test.requests.length
  await field('tab').first().click()
  await field('output').filter({ hasText: legacy.podName }).waitFor()
  assert.equal(await field('env').innerText(), 'Test')
  await field('tab').first().press('ArrowDown')
  await field('output').filter({ hasText: current.podName }).waitFor()
  assert.equal(test.requests.length, before)
  const list = field('connection-list')
  await field('connection-count').filter({ hasText: '2 个在线' }).waitFor()
  assert.match(await list.getByTestId('kube-tab').last().innerText(), /已连接[\s\S]*生产/)
  assert.equal(await field('tab').last().getAttribute('aria-selected'), 'true')
  await screenshot(page, 'kube-multiple')
  await compact(field('page').locator('.connection-content'), 'kube-multiple-compact')
  await field('share').click()
  await share('page').waitFor()
  await setup(page, false, false, true)
  await share('kube-1').check()
  for (const key of ['diagnostics', 'clusterRead', 'changes']) {
    assert(!await share(`kube-${key}`).isChecked())
    assert(!await share(`kube-${key}-1`).isChecked())
    await share(`kube-${key}-1`).check()
  }
  await screenshot(page, 'mcp-kube-permissions')
  await compact(share('page'), 'mcp-kube-compact')
  const client = await start(page, pid, 'operations', 0, test.marker)
  await share('kube-summary').filter({ hasText: label }).waitFor()
  await page.keyboard.press('Control+0')
  await field('tab').first().click()
  const query = await verifyRouting(client, test, label)
  const target = { target: 'k2', deployment: current.deploymentName }
  const restart = () => client.call(`${prefix}restart`, target)
  await change(test, pid, 'restart', restart, false)
  assert.equal(test.state.restarts, 0)
  await change(test, pid, 'restart', restart, true)
  assert.equal(test.state.restarts, 1)
  await change(test, pid, 'scale', () => client.call(`${prefix}scale`, { ...target, replicas: 3 }), true)
  assert.equal(test.state.scales, 1)
  assert.equal(test.state.replicas, 3)
  await query('get', { resource: 'deployments' }, '3/3')
  assert(test.requests.every(item => item.context !== legacy.context || item.method === 'GET'))
  await page.keyboard.press('Control+3')
  await share('calls').filter({ hasText: 'dockyard_kube_scale' }).waitFor()
  const history = await share('calls').innerText()
  assert(history.includes('目标 k2') && history.includes('命名空间 default'))
  const saved = await ipc(page, 'load_state')
  for (const value of [client.token, current.podName, legacy.podName, current.image, 'healthy default']) {
    assert(!saved.includes(value) && !history.includes(value))
  }
  await screenshot(page, 'mcp-kube-running')
  await page.keyboard.press('Control+0')
  await field('disconnect').click()
  await client.stopped()
  await field('tab').last().click()
  await field('output').filter({ hasText: current.podName }).waitFor()
  await field('disconnect').click()
  await environment.selectOption('Dev')
  await field('env').filter({ hasText: 'Dev' }).waitFor()
  await environment.selectOption('Test')
  await field('env').filter({ hasText: 'Production' }).waitFor()
  assert.equal(await field('tab').count(), 2)
  assert(await field('production').isChecked())
  assert.equal(await field('preselect').inputValue(), current.context)
  assert.equal(await field('output').count(), 0)
  await field('remove').click()
  await field('remove-confirm').click()
  assert.equal(await field('tab').count(), 1)
  await environment.selectOption(original)
  await page.keyboard.press('Control+1')
}
