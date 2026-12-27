import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { isDeepStrictEqual } from 'node:util'

export const namespace = 'default'
export const otherNamespace = 'staging'
const deploymentName = 'dockyard-api'
const image = 'dockyard-api:1.2.3'
const nodeName = 'dockyard-node'
const apps = '/apis/apps/v1'
const deploymentPath = `${apps}/namespaces/${namespace}/deployments/${deploymentName}`
const scalePath = `${deploymentPath}/scale`
const restartAnnotation = 'kubectl.kubernetes.io/restartedAt'
const writeTypes = new Map([
  [`PATCH ${deploymentPath}`, 'application/strategic-merge-patch+json'],
  [`PATCH ${scalePath}`, 'application/merge-patch+json'],
  [`PUT ${scalePath}`, 'application/json'],
])
const initialState = () => ({ replicas: 2, restarts: 0, scales: 0, restartedAt: null })

function resource(name, singularName, kind, alias, namespaced = true) {
  return { name, singularName, kind, namespaced, shortNames: [alias], verbs: ['get', 'list'] }
}

function list(kind, items, apiVersion = 'v1', resourceVersion = '1') {
  return { apiVersion, kind: `${kind}List`, metadata: { resourceVersion }, items }
}

function addDeployment(api, scope, state) {
  const { replicas, restarts, scales, restartedAt } = state
  const generation = 1 + restarts + scales
  const resourceVersion = String(generation)
  const metadata = { name: deploymentName, namespace: scope, resourceVersion }
  const labels = { app: deploymentName }
  const annotations = restartedAt ? { [restartAnnotation]: restartedAt } : {}
  const deployment = {
    apiVersion: 'apps/v1', kind: 'Deployment', metadata: { ...metadata, generation },
    spec: {
      replicas, selector: { matchLabels: labels },
      template: { metadata: { labels, annotations }, spec: { containers: [{ name: 'app', image }] } },
    },
    status: {
      observedGeneration: generation, replicas, updatedReplicas: replicas,
      readyReplicas: replicas, availableReplicas: replicas,
    },
  }
  const path = `${apps}/namespaces/${scope}/deployments`
  api.set(path, list('Deployment', [deployment], 'apps/v1', resourceVersion))
  api.set(`${path}/${deploymentName}`, deployment)
  api.set(`${path}/${deploymentName}/scale`, {
    apiVersion: 'autoscaling/v1', kind: 'Scale', metadata,
    spec: { replicas }, status: { replicas, selector: `app=${deploymentName}` },
  })
}

function addDiagnostics(api, resources, version, writable) {
  const group = { groupVersion: 'apps/v1', version: 'v1' }
  api.get('/apis').groups.push({ name: 'apps', versions: [group], preferredVersion: group })
  const deployments = resource('deployments', 'deployment', 'Deployment', 'deploy')
  if (writable) deployments.verbs.push('patch')
  api.set(apps, {
    kind: 'APIResourceList', apiVersion: 'v1', groupVersion: 'apps/v1',
    resources: [deployments, {
      name: 'deployments/scale', namespaced: true, kind: 'Scale', group: 'autoscaling', version: 'v1',
      verbs: writable ? ['get', 'update', 'patch'] : ['get'],
    }],
  })
  resources.push(resource('events', 'event', 'Event', 'ev'), resource('nodes', 'node', 'Node', 'no', false))
  api.set('/api/v1/nodes', list('Node', [{
    apiVersion: 'v1', kind: 'Node', metadata: { name: nodeName },
    status: { conditions: [{ type: 'Ready', status: 'True' }], nodeInfo: { kubeletVersion: version } },
  }]))
}

function endpoints({ version, podName, otherPodName, serviceName, state }, writable) {
  const resources = [
    resource('pods', 'pod', 'Pod', 'po'),
    resource('services', 'service', 'Service', 'svc'),
    resource('namespaces', 'namespace', 'Namespace', 'ns', false),
  ]
  const api = new Map([
    ['/version', { major: '1', minor: version.split('.')[1], gitVersion: version }],
    ['/api', { kind: 'APIVersions', apiVersion: 'v1', versions: ['v1'], serverAddressByClientCIDRs: [] }],
    ['/apis', { kind: 'APIGroupList', apiVersion: 'v1', groups: [] }],
    ['/api/v1', { kind: 'APIResourceList', apiVersion: 'v1', groupVersion: 'v1', resources }],
  ])
  if (state) addDiagnostics(api, resources, version, writable)
  const namespaces = [namespace, otherNamespace]
  api.set('/api/v1/namespaces', list('Namespace', namespaces.map(name => ({
    apiVersion: 'v1', kind: 'Namespace', metadata: { name }, status: { phase: 'Active' },
  }))))
  for (const name of namespaces) {
    const base = `/api/v1/namespaces/${name}`
    const pod = {
      apiVersion: 'v1', kind: 'Pod', metadata: { name: name === namespace ? podName : otherPodName, namespace: name },
      spec: { containers: [{ name: 'app', image: state ? image : 'dockyard-qa' }] }, status: { phase: 'Running' },
    }
    const service = {
      apiVersion: 'v1', kind: 'Service', metadata: { name: serviceName, namespace: name },
      spec: { type: 'ClusterIP', clusterIP: 'None', ports: [{ port: 80, protocol: 'TCP' }] },
    }
    if (state) {
      pod.metadata.labels = { app: deploymentName }
      pod.spec.nodeName = nodeName
      pod.status.podIP = '10.0.0.2'
      const startedAt = new Date().toISOString()
      pod.status.containerStatuses = [{ name: 'app', image, ready: true, restartCount: 0, state: { running: { startedAt } } }]
      api.set(`${base}/events`, list('Event', [{
        apiVersion: 'v1', kind: 'Event', metadata: { name: `${pod.metadata.name}.started`, namespace: name },
        involvedObject: { kind: 'Pod', name: pod.metadata.name, namespace: name },
        type: 'Normal', reason: 'Started', message: 'Started container app', source: { component: 'kubelet' },
        count: 1, firstTimestamp: startedAt, lastTimestamp: startedAt,
      }]))
      addDeployment(api, name, name === namespace ? state : initialState())
    }
    api.set(`${base}/pods/${pod.metadata.name}/log`, `ready ${pod.metadata.name}\nhealthy ${name}\n`)
    for (const [resourceName, item] of [['pods', pod], ['services', service]]) {
      api.set(`${base}/${resourceName}`, list(item.kind, [item]))
      api.set(`${base}/${resourceName}/${item.metadata.name}`, item)
    }
  }
  return api
}

function wideTable(data) {
  const table = (columns, cells) => ({
    apiVersion: 'meta.k8s.io/v1', kind: 'Table', metadata: data.metadata,
    columnDefinitions: columns.map(name => ({ name, type: 'string', format: name === 'Name' ? 'name' : '' })),
    rows: data.items.map(item => ({ cells: cells(item), object: item })),
  })
  switch (data.kind) {
    case 'PodList':
      return table(['Name', 'Ready', 'Status', 'Restarts', 'IP', 'Node'], pod =>
        [pod.metadata.name, '1/1', pod.status.phase, '0', pod.status.podIP, pod.spec.nodeName])
    case 'DeploymentList':
      return table(['Name', 'Ready', 'Up-to-date', 'Available', 'Containers', 'Images'], ({ metadata, spec, status }) =>
        [metadata.name, `${status.readyReplicas}/${spec.replicas}`, `${status.updatedReplicas}`, `${status.availableReplicas}`, 'app', image])
    case 'ServiceList':
      return table(['Name', 'Type', 'Cluster-IP', 'Port(s)'], service =>
        [service.metadata.name, service.spec.type, service.spec.clusterIP, '80/TCP'])
    case 'EventList':
      return table(['Type', 'Reason', 'Object', 'Source', 'Message'], event =>
        [event.type, event.reason, `pod/${event.involvedObject.name}`, event.source.component, event.message])
    case 'NamespaceList':
      return table(['Name', 'Status'], item => [item.metadata.name, item.status.phase])
    case 'NodeList':
      return table(['Name', 'Status', 'Version'], node => [node.metadata.name, 'Ready', node.status.nodeInfo.kubeletVersion])
    default:
      return data
  }
}

function watchDeployments(response, deployments) {
  for (const object of deployments.items) response.write(`${JSON.stringify({ type: 'ADDED', object })}\n`)
  const bookmark = {
    kind: 'Deployment', apiVersion: 'apps/v1',
    metadata: { ...deployments.metadata, annotations: { 'k8s.io/initial-events-end': 'true' } },
  }
  response.write(`${JSON.stringify({ type: 'BOOKMARK', object: bookmark })}\n`)
}

async function change(request, record, api, state) {
  const { method, path, query } = record
  const type = writeTypes.get(`${method} ${path}`)
  if (!type) return 405
  const contentType = request.headers['content-type']
  if (contentType !== type && !(method === 'PUT' && contentType === undefined)) return 415
  for (const key of Object.keys(query)) {
    if (key === 'timeout') continue
    if (path === deploymentPath && key === 'fieldManager' && query[key] === 'kubectl-rollout') continue
    return 400
  }
  const length = Number(request.headers['content-length'])
  if (!Number.isSafeInteger(length)) return 411
  if (length > 4096) return 413
  let body
  try {
    body = await json(request)
  } catch {
    return 400
  }
  if (path === deploymentPath) {
    const timestamp = body?.spec?.template?.metadata?.annotations?.[restartAnnotation]
    const expected = { spec: { template: { metadata: { annotations: { [restartAnnotation]: timestamp } } } } }
    if (typeof timestamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)
      || !Number.isFinite(Date.parse(timestamp)) || !isDeepStrictEqual(body, expected)) return 422
    state.restartedAt = timestamp
    state.restarts++
  } else {
    const spec = { replicas: 3 }
    const expected = method === 'PUT' ? { ...api.get(scalePath), spec } : { spec }
    if (!isDeepStrictEqual(body, expected)) return 422
    state.replicas = spec.replicas
    state.scales++
  }
  record.body = body
  addDeployment(api, namespace, state)
  return 200
}

export function createCluster(spec, suffix, requests, { operations, writable }) {
  const cluster = {
    ...spec, podName: `${spec.context}-${suffix}`, otherPodName: `dockyard-staging-${suffix}`, serviceName: `dockyard-api-${suffix}`,
  }
  if (operations) Object.assign(cluster, { deploymentName, image, nodeName, state: initialState() })
  const api = endpoints(cluster, writable)
  const server = createServer(async (request, response) => {
    const [path, search] = request.url.split('?')
    const relativePath = path.startsWith(cluster.prefix) ? path.slice(cluster.prefix.length) : undefined
    const allowed = request.headers.host === `127.0.0.1:${cluster.port}` && !('authorization' in request.headers)
    const client = /^kubectl(?:\.exe)?\/(v[\d.]+) \(windows\/amd64\) kubernetes\//.exec(request.headers['user-agent'])?.[1]
    const record = { context: cluster.context, method: request.method, path, client }
    if (operations) record.query = Object.fromEntries(new URLSearchParams(search))
    let status
    if (!allowed) status = 403
    else if (request.method === 'GET') status = api.has(relativePath) ? 200 : 404
    else status = writable ? await change(request, record, api, cluster.state) : 405
    record.status = status
    requests.push(record)
    if (cluster.holdVersion && status === 200 && relativePath === '/version') return
    let body = status === 200 ? api.get(relativePath) : {
      apiVersion: 'v1', kind: 'Status', status: 'Failure', code: status,
      message: writable ? 'Rejected QA fixture request' : 'Read-only QA fixture',
    }
    if (typeof body === 'string') {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
      return response.end(body)
    }
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    if (body.kind === 'DeploymentList' && record.query.watch === 'true') return watchDeployments(response, body)
    if (operations && request.headers.accept?.includes('as=Table')) body = wideTable(body)
    response.end(JSON.stringify(body))
  })
  return { cluster, server }
}
