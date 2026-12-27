import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, realpathSync } from 'node:fs'
import { mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createCluster, namespace, otherNamespace } from './kube-api.mjs'

const executable = fileURLToPath(new URL('../release/tools/kubectl.exe', import.meta.url))
const current = { context: 'dockyard-qa', version: 'v1.38.0', prefix: '' }
const legacy = { context: 'dockyard-qa-120', version: 'v1.20.8+k3s1', prefix: '/clusters/qa-120' }
const serverUrl = ({ port, prefix }) => `http://127.0.0.1:${port}${prefix}`

export async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function findKubectl() {
  const candidate = resolve(process.env.DOCKYARD_QA_KUBECTL || executable)
  if (relative(executable, candidate)) return
  try {
    if (!(await stat(candidate)).isFile() || relative(executable, await realpath(candidate))) return
    assert.equal(await sha256(candidate), 'c3e0e4e867cb37aa0e84cb40d7a371701381d9d456798d5fa723dc3b440fbd63',
      `预期 release/tools/README.md 中的 Windows amd64 kubectl ${current.version}，已停止以免离线回归触发下载`)
    return executable
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export function createKubeFixture({ versions = false, operations = false } = {}) {
  const marker = randomUUID()
  const directory = join(realpathSync(tmpdir()), `dockyard-qa-kube-${marker}`)
  const config = join(directory, 'config')
  const env = Object.freeze({
    KUBECONFIG: config, KUBECACHEDIR: join(directory, 'cache'), KUBERC: 'off', KUBECTL_KUBERC: 'false',
    HOME: directory,
  })
  return { env, run: check => withKubeFixture(check, marker, directory, env, versions, operations === true) }
}

async function withKubeFixture(check, marker, directory, env, versions, operations) {
  const config = env.KUBECONFIG
  const requests = []
  const instances = (versions || operations ? [legacy, current] : [current]).map(spec =>
    createCluster(spec, marker.slice(0, 8), requests, { operations, writable: operations && spec === current }))
  const clusters = instances.map(instance => instance.cluster)
  await mkdir(directory, { mode: 0o700 })
  try {
    for (const { server, cluster } of instances) {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      cluster.port = server.address().port
    }
    const content = JSON.stringify({
      apiVersion: 'v1', kind: 'Config',
      clusters: clusters.map(cluster => ({ name: cluster.context, cluster: { server: serverUrl(cluster) } })),
      contexts: clusters.map(({ context }) => ({ name: context, context: { cluster: context, namespace } })),
      'current-context': clusters[0].context, users: [],
    })
    await writeFile(config, content, { flag: 'wx', mode: 0o600 })
    const configHash = createHash('sha256').update(content).digest('hex')
    const test = { config, configHash, marker, directory, env, requests, clusters, namespace, otherNamespace }
    if (operations) test.state = clusters[1].state
    await check(test)
  } finally {
    await Promise.all(instances.map(({ server }) => {
      server.closeAllConnections()
      return server[Symbol.asyncDispose]()
    }))
    assert.equal(await realpath(directory), directory)
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

export function assertPodQuery(requests, cluster, client, scope = namespace) {
  const { context, prefix } = cluster
  assert(requests.every(request => request.context === context && request.method === 'GET' && request.status === 200),
    `${context} 只应收到该上下文的成功 GET 请求`)
  const probe = requests.findIndex(request => request.path === `${prefix}/version`)
  assert.equal(requests[probe]?.client, current.version, `${context} 未通过所选 Windows amd64 kubectl 查询 ${prefix}/version`)
  const path = `${prefix}/api/v1/namespaces/${scope}/pods`
  assert(requests.findIndex(request => request.path === path) > probe, `${context} 应先探测版本再查询 ${path}`)
  for (const request of requests.filter(request => request.path === path)) {
    assert.equal(request.client, client, `${context} 查询 Pods 的 kubectl 版本不符`)
  }
}

async function fixtureCli({ config, configHash, directory, env }) {
  const binary = await findKubectl()
  assert(binary, '需要仓库 release/tools/kubectl.exe')
  const options = {
    cwd: directory, windowsHide: true, timeout: 12000,
    env: {
      SystemRoot: process.env.SystemRoot, USERPROFILE: directory, HOME: directory, TEMP: directory, TMP: directory,
      APPDATA: directory, LOCALAPPDATA: directory, ...env,
    },
  }
  return async (cluster, ...args) => {
    assert.equal(await sha256(config), configHash, '临时匿名 kubeconfig 已变更')
    const flags = [`--kubeconfig=${config}`, `--server=${serverUrl(cluster)}`, `--cache-dir=${env.KUBECACHEDIR}`, '--request-timeout=5s']
    const { stdout, stderr } = await promisify(execFile)(binary, [...flags, ...args], options)
    if (cluster.context === current.context) assert.equal(stderr.trim(), '', args.join(' '))
    return stdout.trim()
  }
}

async function verifyCli(test) {
  const { requests, clusters } = test
  const [{ context, podName, otherPodName, serviceName }] = clusters
  const cli = await fixtureCli(test)
  const run = (...args) => cli(clusters[0], ...args)
  const version = JSON.parse(await run('version', '--client', '-o', 'json')).clientVersion.gitVersion
  const settings = JSON.parse(await run('config', 'view', '-o', 'json'))
  assert.equal(settings['current-context'], context)
  assert.equal(settings.contexts[0].context.namespace, namespace)
  const detected = JSON.parse(await run('version', '-o', 'json', '--context', context))
  assert.equal(detected.serverVersion.gitVersion, clusters[0].version)
  assert.equal(detected.clientVersion.gitVersion, version)
  assert((await run('get', 'pods')).includes(podName))
  assertPodQuery(requests, clusters[0], version)
  assert((await run('get', 'pods', '--context', context, '--namespace', namespace, '-o', 'wide')).includes(podName))
  assert((await run('get', 'namespaces')).includes(otherNamespace))
  assert((await run('get', 'pods', '--namespace', otherNamespace)).includes(otherPodName))
  assert((await run('logs', otherPodName, '-c', 'app', '--tail=2', '--namespace', otherNamespace)).includes(`healthy ${otherNamespace}`))
  assert((await run('get', 'services', '--namespace', otherNamespace)).includes(serviceName))
  for (const path of ['/api', '/apis', '/api/v1', `/api/v1/namespaces/${namespace}/pods`,
    `/api/v1/namespaces/${otherNamespace}/pods`, `/api/v1/namespaces/${otherNamespace}/services`]) {
    assert(requests.some(request => request.path === path), `未请求 ${path}`)
  }
  assert(requests.every(request => request.method === 'GET' && request.status === 200))
  console.log('PASS kubectl', version, context, requests.map(request => request.path).join(' '))
}

function scopedCli(cli, cluster, scope = namespace) {
  return (...args) => cli(cluster, `--context=${cluster.context}`, `--namespace=${scope}`, ...args)
}

async function verifyDiagnostics({ clusters, requests }, cli) {
  const [old, cluster] = clusters
  assert.notEqual(old.port, cluster.port)
  const settings = JSON.parse(await cli(cluster, 'config', 'view', '-o', 'json'))
  assert.equal(settings['current-context'], legacy.context)
  assert.equal(settings.users?.length ?? 0, 0)
  for (const item of clusters) {
    assert.equal(settings.clusters.find(entry => entry.name === item.context)?.cluster.server, serverUrl(item))
    const start = requests.length
    const run = scopedCli(cli, item)
    const detected = JSON.parse(await run('version', '-o', 'json'))
    assert.equal(detected.clientVersion.gitVersion, current.version)
    assert.equal(detected.serverVersion.gitVersion, item.version)
    const pods = await run('get', 'pods', '-o', 'wide')
    assert(pods.includes(item.podName) && pods.includes('Running') && pods.includes(item.nodeName))
    assertPodQuery(requests.slice(start), item, current.version)
  }
  const { podName, serviceName, nodeName } = cluster
  const run = scopedCli(cli, cluster)
  const image = 'dockyard-api:1.2.3'
  const event = 'Started container app'
  for (const [resource, ...expected] of [
    ['deployments', 'dockyard-api', '2/2', image],
    ['services', serviceName, 'ClusterIP', '80/TCP'],
    ['events', `pod/${podName}`, 'Normal', 'Started', event],
    ['namespaces', namespace, otherNamespace, 'Active'],
    ['nodes', nodeName, 'Ready', current.version],
  ]) {
    const text = await run('get', resource, '-o', 'wide')
    for (const value of expected) assert(text.includes(value), `${resource} 缺少 ${value}`)
  }
  const description = await run('describe', 'pod', podName)
  for (const value of [podName, nodeName, image, event]) assert(description.includes(value), `Pod 详情缺少 ${value}`)
  assert.equal(await run('logs', podName, '--tail=500'), `ready ${podName}\nhealthy ${namespace}`)
  assert.equal(await run('get', 'deployments', 'dockyard-api', '-o', 'jsonpath={.spec.template.spec.containers[*].image}'), image)
  assert.equal(await run('get', 'pods', podName, '-o', 'jsonpath={.spec.containers[*].image}'), image)
  assert.equal(await run('rollout', 'status', 'deployment/dockyard-api', '--watch=false'), 'deployment "dockyard-api" successfully rolled out')
  const base = `/api/v1/namespaces/${namespace}`
  assert(requests.some(({ path, query }) => path === `${base}/pods/${podName}/log` && query.tailLines === '500'))
  assert(requests.some(({ path, query }) => path === `${base}/events` && query.fieldSelector?.includes(`involvedObject.name=${podName}`)))
  assert(requests.every(request => request.method === 'GET' && request.status === 200 && request.client === current.version))
}

async function verifyWriteLimits({ clusters: [old, cluster], requests }, cli, target) {
  const annotations = { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() }
  const mixed = JSON.stringify({ spec: { replicas: 3, template: { metadata: { annotations } } } })
  const patch = ['patch', target, '--type=strategic', '--field-manager=kubectl-rollout', `--patch=${mixed}`]
  const scale = ['scale', target, '--replicas=3']
  for (const [item, scope, method, status, args] of [
    [old, namespace, 'PATCH', 405, ['rollout', 'restart', target]],
    [old, namespace, 'PATCH', 405, scale],
    [cluster, otherNamespace, 'PATCH', 405, scale],
    [cluster, namespace, 'PATCH', 422, patch],
    [cluster, namespace, 'PATCH', 422, ['scale', target, '--replicas=4']],
    [cluster, namespace, 'PUT', 422, ['scale', target, '--replicas=4', '--current-replicas=2']],
  ]) {
    const start = requests.length
    await assert.rejects(scopedCli(cli, item, scope)(...args), { code: 1 })
    const writes = requests.slice(start).filter(request => request.method !== 'GET')
    assert.deepEqual(writes.map(request => [request.context, request.method, request.status]), [[item.context, method, status]])
  }
}

async function verifyOperations(test, scaleMethod) {
  const { clusters: [old, cluster], requests, state } = test
  const cli = await fixtureCli(test)
  const run = scopedCli(cli, cluster)
  const target = 'deployment/dockyard-api'
  const path = '/apis/apps/v1/namespaces/default/deployments/dockyard-api'
  const initial = { replicas: 2, restarts: 0, scales: 0, restartedAt: null }
  assert.equal(state, cluster.state)
  if (scaleMethod === 'PATCH') await verifyDiagnostics(test, cli)
  else await verifyWriteLimits(test, cli, target)
  assert.deepEqual(state, initial)
  const start = requests.length
  assert.equal(await run('rollout', 'restart', target), 'deployment.apps/dockyard-api restarted')
  const scaleFlags = scaleMethod === 'PUT' ? ['--current-replicas=2'] : []
  assert.equal(await run('scale', target, '--replicas=3', ...scaleFlags), 'deployment.apps/dockyard-api scaled')
  const deployment = JSON.parse(await run('get', 'deployments', 'dockyard-api', '-o', 'json'))
  assert.equal(deployment.spec.replicas, 3)
  assert.equal(deployment.status.availableReplicas, 3)
  assert((await run('get', 'deployments', '-o', 'wide')).includes('3/3'))
  assert.equal(await run('rollout', 'status', target, '--watch=false'), 'deployment "dockyard-api" successfully rolled out')
  const trace = requests.slice(start)
  assert(trace.every(request => request.context === current.context && request.status === 200 && request.client === current.version))
  const writes = trace.filter(request => request.method !== 'GET')
  assert.deepEqual(writes.map(request => [request.method, request.path]), [['PATCH', path], [scaleMethod, `${path}/scale`]])
  const restartedAt = writes[0].body.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt']
  assert(Number.isFinite(Date.parse(restartedAt)))
  assert.equal(deployment.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt'], restartedAt)
  assert.equal(writes[1].body.spec.replicas, 3)
  assert.deepEqual(state, { replicas: 3, restarts: 1, scales: 1, restartedAt })
  assert.deepEqual(old.state, initial)
  console.log('PASS kubectl', current.version, cluster.context, 'restart PATCH, scale', scaleMethod, '2 -> 3')
}

if (process.argv[1] && !relative(fileURLToPath(import.meta.url), process.argv[1])) {
  if (process.argv.includes('--operations')) {
    for (const method of ['PATCH', 'PUT']) await createKubeFixture({ operations: true }).run(test => verifyOperations(test, method))
  } else await createKubeFixture().run(verifyCli)
}
