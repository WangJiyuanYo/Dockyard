import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { listen } from './server.mjs'

async function exercise(send) {
  let counter = 0
  async function rpc(method, params) {
    const id = ++counter
    const reply = await send({ jsonrpc: '2.0', id, method, params })
    assert.equal(reply.id, id)
    assert.equal(reply.jsonrpc, '2.0')
    return reply
  }
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(init.result.serverInfo.name, 'dockyard-example')
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  const first = await rpc('tools/list')
  const next = await rpc('tools/list', { cursor: first.result.nextCursor })
  assert.deepEqual([...first.result.tools, ...next.result.tools].map(tool => tool.name), ['echo', 'fail', 'delay'])
  const result = await rpc('tools/call', { name: 'echo', arguments: { message: '工作区', repeat: 2 } })
  assert.equal(result.result.content[0].text, '工作区\n\n工作区')
  assert.equal((await rpc('tools/call', { name: 'echo' })).error.code, -32602)
  assert.equal((await rpc('tools/call', { name: 'fail' })).result.isError, true)
  const resource = (await rpc('resources/list')).result.resources[0]
  assert.equal((await rpc('resources/read', { uri: resource.uri })).result.contents[0].uri, resource.uri)
  assert.match((await rpc('resources/templates/list')).result.resourceTemplates[0].uriTemplate, /topic/)
  assert.equal((await rpc('prompts/list')).result.prompts[0].name, 'review')
  assert.match((await rpc('prompts/get', { name: 'review', arguments: { branch: 'main' } })).result.messages[0].content.text, /main/)
}

test('stdio · 真实子进程与 EOF 回收', { timeout: 10000 }, async context => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], { windowsHide: true })
  context.after(() => { if (child.exitCode === null) child.kill() })
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  await exercise(async message => {
    child.stdin.write(`${JSON.stringify(message)}\n`)
    if (message.id) return JSON.parse((await reader.next()).value)
  })
  const closed = once(child, 'close')
  child.stdin.end()
  assert.equal((await closed)[0], 0)
})

test('Streamable HTTP · JSON、SSE 与会话删除', { timeout: 10000 }, async context => {
  const server = await listen(0)
  context.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/mcp`
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  if (process.env.DOCKYARD_DEMO_TOKEN) headers.authorization = `Bearer ${process.env.DOCKYARD_DEMO_TOKEN}`
  await exercise(async message => {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message) })
    if (!message.id) return assert.equal(response.status, 202)
    assert.equal(response.status, 200)
    headers['mcp-session-id'] = response.headers.get('mcp-session-id')
    headers['mcp-protocol-version'] = '2025-11-25'
    if (response.headers.get('content-type') === 'text/event-stream') return JSON.parse((await response.text()).split('data: ')[1])
    return response.json()
  })
  assert.equal((await fetch(url, { method: 'DELETE', headers })).status, 204)
  assert.equal((await fetch(url, { method: 'DELETE', headers })).status, 404)
})
