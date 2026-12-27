import assert from 'node:assert/strict'
import { request } from 'node:http'

const protocolVersion = '2025-11-25'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
let stage = 'input'

async function readJson(stream, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    assert(size <= limit)
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function post(port, token, message, status = 200) {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message })
  const response = await new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, path: '/mcp', method: 'POST', agent: false,
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, resolve)
    req.on('error', reject)
    if (token) req.setHeader('Authorization', `Bearer ${token}`)
    if (message.method !== 'initialize') req.setHeader('MCP-Protocol-Version', protocolVersion)
    req.end(body)
  })
  if (response.statusCode !== 200 || status !== 200) {
    response.destroy()
    assert(response.statusCode === status)
    return
  }
  assert(/^application\/json(?:\s*;|$)/i.test(response.headers['content-type'] ?? ''))
  const reply = await readJson(response, 1024 * 1024)
  assert(reply.jsonrpc === '2.0' && reply.id === message.id && !('error' in reply) && object(reply.result))
  return reply.result
}

function discover({ tools, nextCursor }, port) {
  assert(Array.isArray(tools) && nextCursor == null)
  const names = tools.map(tool => tool.name)
  assert.deepEqual([...names].sort(), ['dockyard_port', 'dockyard_projects', 'dockyard_workspace'])
  function properties(name) {
    const { inputSchema, annotations } = tools.find(tool => tool.name === name)
    assert(annotations?.readOnlyHint === true && annotations.destructiveHint !== true)
    assert(inputSchema.type === 'object' && object(inputSchema.properties))
    return Object.entries(inputSchema.properties)
  }
  assert(properties('dockyard_projects').length === 0)
  const workspace = properties('dockyard_workspace')
  const listener = properties('dockyard_port')
  assert(workspace.length === 1 && listener.length === 1)
  const [[projectKey, projectSchema]] = workspace
  const [[portKey, portSchema]] = listener
  assert(projectSchema.type === 'string' && projectSchema.format === 'uuid')
  assert(portSchema.type === 'integer' && port >= portSchema.minimum && port <= portSchema.maximum)
  return { names, projectKey, portKey }
}

async function probe({ url, token, port, pid, deniedProjectId }) {
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535)
  assert(url === `http://127.0.0.1:${port}/mcp`)
  assert(typeof token === 'string' && /^[a-z0-9._~+/-]+=*$/i.test(token))
  assert(Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff)
  assert(typeof deniedProjectId === 'string' && uuid.test(deniedProjectId))

  let id = 0
  const rpc = (method, params) => post(port, token, { id: ++id, method, params })
  const call = (name, args) => rpc('tools/call', { name, arguments: args })
  async function read(name, args) {
    stage = name
    const result = await call(name, args)
    assert((result.isError ?? false) === false && object(result.structuredContent))
    return result.structuredContent
  }

  stage = 'initialize'
  const server = await rpc('initialize', {
    protocolVersion, capabilities: {}, clientInfo: { name: 'dockyard-agent-probe', version: '1.0.0' },
  })
  assert(server.protocolVersion === protocolVersion && server.serverInfo?.name === 'Dockyard')
  assert(object(server.capabilities?.tools))
  stage = 'notifications/initialized'
  await post(port, token, { method: 'notifications/initialized' }, 202)
  stage = 'tools/list'
  const { names, projectKey, portKey } = discover(await rpc('tools/list', {}), port)

  const { projects } = await read('dockyard_projects', {})
  assert(Array.isArray(projects) && projects.length === 1)
  const [project] = projects
  assert(project.name === 'Dockyard' && typeof project.id === 'string' && uuid.test(project.id))
  assert(project.id.toLowerCase() !== deniedProjectId.toLowerCase())

  const summary = await read('dockyard_workspace', { [projectKey]: project.id })
  assert(summary.name === project.name && summary.env === project.env)
  const { branch, commit, changes, stack } = summary
  assert(typeof branch === 'string' && /^[\p{L}\p{N}._/-]{1,256}$/u.test(branch))
  assert(typeof commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit))
  assert(Number.isSafeInteger(changes) && changes >= 0)
  assert(Array.isArray(stack) && stack.length <= 64)
  assert(stack.every(label => typeof label === 'string' && /^[a-z][a-z0-9.+#-]{0,31}$/i.test(label)))
  assert(['React', 'TypeScript', 'Tauri', 'Rust'].every(label => stack.includes(label)))

  const listener = await read('dockyard_port', { [portKey]: port })
  assert(listener.port === port && Array.isArray(listener.owners))
  assert(listener.owners.some(owner =>
    owner.protocol === 'TCP' && owner.address === '127.0.0.1' && owner.pid === pid))

  stage = 'denied'
  const denial = await call('dockyard_workspace', { [projectKey]: deniedProjectId })
  assert(denial.isError === true && denial.structuredContent == null)
  assert(Array.isArray(denial.content) && denial.content.length === 1)
  const [reason] = denial.content
  assert(reason.type === 'text' && reason.text === '项目未授权或已移除，请通过 dockyard_projects 查询可用项目')

  stage = 'unauthorized'
  await post(port, null, { id: ++id, method: 'tools/list', params: {} }, 401)
  return { tools: names, project: project.name, branch, commit, changes, stack, port, pid, denied: true, unauthorized: true }
}

try {
  const input = await readJson(process.stdin, 8192)
  const output = JSON.stringify(await probe(input))
  stage = 'output'
  assert(!output.includes(input.token))
  process.stdout.write(`${output}\n`)
} catch {
  process.exitCode = 1
  process.stderr.write(`${JSON.stringify({ error: stage })}\n`)
}
