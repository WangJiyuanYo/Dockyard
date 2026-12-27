import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const tools = [
  {
    name: 'echo', title: '回显消息', description: '返回 Markdown 文本及结构化结果，不读取文件。',
    inputSchema: {
      type: 'object', required: ['message'], additionalProperties: false,
      properties: {
        message: { type: 'string', title: '消息', minLength: 1, description: '支持项目变量' },
        repeat: { type: 'integer', title: '次数', minimum: 1, maximum: 5, default: 1 },
        style: { type: 'string', enum: ['plain', 'bold'], default: 'plain' },
        uppercase: { type: 'boolean', default: false },
        metadata: { type: 'object', properties: { tags: { type: 'array', items: { type: 'string' } } } },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'fail', description: '返回工具执行错误，用于验证失败记录。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'delay', description: '等待指定毫秒数，用于验证超时与回收。',
    inputSchema: { type: 'object', properties: { ms: { type: 'integer', minimum: 0, maximum: 30000, default: 5000 } } },
  },
]

async function handle(message) {
  const { id, method, params = {} } = message
  if (id === undefined) return
  const ok = result => ({ jsonrpc: '2.0', id, result })
  const error = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } })
  const text = value => ({ type: 'text', text: value })
  switch (method) {
    case 'initialize':
      return ok({
        protocolVersion: '2025-11-25', serverInfo: { name: 'dockyard-example', version: '1.0.0' },
        capabilities: { tools: {}, resources: {}, prompts: {} },
      })
    case 'ping': return ok({})
    case 'tools/list':
      return ok(params.cursor === 'second' ? { tools: tools.slice(1) } : { tools: tools.slice(0, 1), nextCursor: 'second' })
    case 'tools/call': {
      const args = params.arguments ?? {}
      if (params.name === 'fail') return ok({ isError: true, content: [text('示例工具按预期失败')] })
      if (params.name === 'delay') {
        await wait(Math.min(30000, Math.max(0, Number(args.ms ?? 5000))))
        return ok({ content: [text('等待结束')] })
      }
      const count = args.repeat ?? 1
      if (params.name !== 'echo' || typeof args.message !== 'string' || !args.message ||
          !Number.isInteger(count) || count < 1 || count > 5) return error(-32602, '参数错误')
      const value = args.uppercase ? args.message.toUpperCase() : args.message
      const line = args.style === 'bold' ? `**${value}**` : value
      return ok({ content: [text(Array(count).fill(line).join('\n\n'))], structuredContent: { value, count, metadata: args.metadata ?? {} } })
    }
    case 'resources/list':
      return ok({ resources: [{ uri: 'demo://notes/start', name: '开始使用', mimeType: 'text/markdown' }] })
    case 'resources/templates/list':
      return ok({ resourceTemplates: [{ uriTemplate: 'demo://notes/{topic}', name: '按主题读取' }] })
    case 'resources/read':
      if (!params.uri?.startsWith('demo://notes/')) return error(-32002, '资源不存在')
      return ok({ contents: [{ uri: params.uri, mimeType: 'text/markdown', text: `## 示例笔记\n\n${params.uri}` }] })
    case 'prompts/list':
      return ok({ prompts: [{ name: 'review', description: '生成评审清单', arguments: [{ name: 'branch', required: true }] }] })
    case 'prompts/get':
      if (params.name !== 'review' || !params.arguments?.branch) return error(-32602, '请传入分支')
      return ok({ messages: [{ role: 'user', content: text(`请检查 ${params.arguments.branch} 的兼容性与测试覆盖。`) }] })
    default: return error(-32601, '未提供此方法')
  }
}

async function parse(line) {
  try {
    return await handle(JSON.parse(line))
  } catch {
    return { jsonrpc: '2.0', id: null, error: { code: -32700, message: '无效 JSON' } }
  }
}

export async function listen(port) {
  const sessions = new Set()
  const server = createServer(async (request, response) => {
    const finish = status => response.writeHead(status).end()
    if (request.url !== '/mcp') return finish(404)
    if (request.headers.origin) return finish(403)
    if (process.env.DOCKYARD_DEMO_TOKEN && request.headers.authorization !== `Bearer ${process.env.DOCKYARD_DEMO_TOKEN}`) return finish(401)
    let session = request.headers['mcp-session-id']
    if (session && !sessions.has(session)) return finish(404)
    if (request.method === 'DELETE') return finish(sessions.delete(session) ? 204 : 404)
    if (request.method !== 'POST') return finish(405)
    request.setEncoding('utf8')
    let body = ''
    try {
      for await (const chunk of request) {
        body += chunk
        if (body.length > 1024 * 1024) return finish(413)
      }
    } catch {
      return finish(400)
    }
    const reply = await parse(body)
    if (!session && reply?.result?.serverInfo) {
      session = randomUUID()
      sessions.add(session)
    }
    if (!session) return finish(400)
    if (!reply) return finish(202)
    response.setHeader('Mcp-Session-Id', session)
    if (reply.result?.content) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)
    } else {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply))
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--http') {
    const server = await listen(Number(process.argv[3] ?? 8787))
    console.log(`http://127.0.0.1:${server.address().port}/mcp`)
  } else {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of lines) {
      const response = await parse(line)
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
    }
  }
}
