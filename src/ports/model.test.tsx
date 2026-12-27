import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { newProject } from '../model'
import Ports, { PortTable } from './index'
import { endpoint, externalTarget, findPorts, httpUrl, managed, sameOwner, stopPrompt, type Port } from './model'

const identity = { created: '134112255011234567', taskId: '1766751000000-112' }
const tcp: Port = { protocol: 'TCP', address: '127.0.0.1', port: 8080, pid: 200, process: 'Node.EXE', identity }
const udp: Port = { protocol: 'UDP', address: '::1', port: 8080, pid: 3200, process: 'dns.exe', identity: null }
const other: Port = { ...tcp, port: 18080, pid: 8080, identity: null, process: null }
const rows = [tcp, udp, other]
const java: Port = { ...tcp, process: 'java.exe', identity: { created: identity.created, taskId: null } }

describe('端口与进程筛选', () => {
  it('数字同时精确查端口和 PID，带前缀时只匹配指定字段', () => {
    expect(findPorts(rows, ' 8080 ', '', '').filtered).toEqual(rows)
    expect(findPorts(rows, 'port:8080', '', '').filtered).toEqual([tcp, udp])
    expect(findPorts(rows, 'PID: 8080', '', '').filtered).toEqual([other])
    expect(findPorts(rows, '80', '', '').filtered).toEqual([])
  })

  it('按进程名忽略大小写，也能按地址查找', () => {
    expect(findPorts(rows, 'node', '', '').filtered).toEqual([tcp])
    expect(findPorts(rows, 'name:DNS.exe', '', '').filtered).toEqual([udp])
    expect(findPorts(rows, '[::1]:8080', '', '').filtered).toEqual([udp])
    expect(findPorts(rows, '', 'TCP', 'IPv4').filtered).toEqual([tcp, other])
  })

  it('按协议与地址族过滤时仍按本机全部记录报告占用', () => {
    expect(findPorts(rows, '8080', 'UDP', 'IPv4')).toMatchObject({ filtered: [], port: 8080, tcp: 1, udp: 1 })
    expect(findPorts(rows, '200', '', '')).toMatchObject({ filtered: [tcp], port: 200, tcp: 0, udp: 0 })
    expect(findPorts(rows, 'pid:8080', '', '').port).toBeNull()
  })

  it('拒绝非法精确条件，超出端口范围的数字仍可按 PID 查', () => {
    for (const query of ['port:0', 'port:65536', 'pid:-1', 'pid:4294967296', 'name:']) {
      expect(findPorts(rows, query, '', '').error).toBeTruthy()
    }
    const high = { ...tcp, pid: 80000 }
    expect(findPorts([high], '80000', '', '')).toMatchObject({ port: null, filtered: [high] })
  })
})

describe('复制和 HTTP 传递', () => {
  it('复制真实绑定地址，HTTP 通配地址改用同族回环', () => {
    expect(endpoint(udp)).toBe('[::1]:8080')
    expect(endpoint({ ...tcp, address: '0.0.0.0' })).toBe('0.0.0.0:8080')
    expect(httpUrl({ ...tcp, address: '0.0.0.0' })).toBe('http://127.0.0.1:8080/')
    expect(httpUrl({ ...tcp, address: '::' })).toBe('http://[::1]:8080/')
    expect(httpUrl({ ...tcp, address: '2001:db8::2' })).toBe('http://[2001:db8::2]:8080/')
    expect(httpUrl(tcp)).toBe('http://127.0.0.1:8080/')
  })

  it('UDP、带作用域编号的地址和非 IP 文本不生成请求 URL', () => {
    expect(httpUrl(udp)).toBeUndefined()
    expect(endpoint({ ...tcp, address: 'fe80::2%5' })).toBe('[fe80::2%5]:8080')
    for (const address of ['fe80::2%5', 'localhost', '127.0.0.1@host', '127.0.0.1/path', ':::']) {
      expect(httpUrl({ ...tcp, address })).toBeUndefined()
    }
  })
})

describe('受管任务的停止边界', () => {
  it('确认后逐项复核绑定、进程、创建时间和任务，拒绝复用 PID 的新进程', () => {
    expect(sameOwner(tcp, { ...tcp, identity: { ...identity } })).toBe(true)
    const changes: Partial<Port>[] = [
      { protocol: 'UDP' }, { address: '::1' }, { port: 8081 }, { pid: 201 }, { process: 'other.exe' },
      { identity: null }, { identity: { ...identity, taskId: '1766751000000-120' } },
      { identity: { ...identity, created: '134112255011234568' } },
    ]
    for (const change of changes) expect(sameOwner(tcp, { ...tcp, ...change })).toBe(false)
    expect(sameOwner(other, other)).toBe(false)
    expect(managed({ ...tcp, pid: 4 })).toBe(false)
    expect(managed({ ...tcp, process: null })).toBe(false)
  })

  it('确认文本列出端口、PID、任务和影响范围，移除进程名中的方向控制符', () => {
    const message = stopPrompt({ ...tcp, process: 'app\u202e.exe' })
    for (const part of ['TCP 127.0.0.1:8080', 'PID 200', identity.taskId, '全部子进程']) expect(message).toContain(part)
    expect(message).not.toContain('\u202e')
  })

  it('真实组件默认关闭自动刷新，表格仅给受管任务显示释放，UDP 无 HTTP 入口', () => {
    const unexpected = () => { throw new Error('渲染时不应执行操作') }
    const page = renderToStaticMarkup(<Ports onHttp={unexpected} />)
    expect(page).toContain('data-testid="ports-auto"')
    expect(page).not.toContain('checked=""')
    const project = newProject({ name: '端口测试', path: 'D:\\ports', stack: [], git: null, scripts: [] })
    const table = renderToStaticMarkup(<PortTable rows={rows} project={project} locked={false}
      onHttp={unexpected} search={unexpected} release={unexpected} />)
    expect(table.match(/data-testid="ports-copy"/g)).toHaveLength(3)
    expect(table.match(/data-testid="ports-http"/g)).toHaveLength(2)
    expect(table.match(/data-testid="ports-release"/g)).toHaveLength(1)
    expect(table).toContain('data-managed="true"')
    expect(table).toContain('未知进程')
  })
})

describe('外部进程的结束操作', () => {
  it('只传选定的绑定和进程身份，完整保留 FILETIME 精度', () => {
    expect(managed(java)).toBe(false)
    expect(externalTarget(java)).toStrictEqual({
      protocol: 'TCP', address: '127.0.0.1', port: 8080, pid: 200, process: 'java.exe', created: identity.created,
    })
    expect(externalTarget({ ...java, protocol: 'UDP', address: '::1' })).toMatchObject({ protocol: 'UDP', address: '::1' })
  })

  it('受管任务、系统 PID、身份缺失或绑定无效时不生成终止目标', () => {
    for (const row of [tcp, other, udp, { ...java, pid: 4 }, { ...java, pid: -1 }, { ...java, process: null },
      { ...java, port: 0 }, { ...java, address: '' }, { ...java, identity: { ...identity, taskId: '' } }]) {
      expect(externalTarget(row)).toBeNull()
    }
    for (const created of ['', '0', '1.1', '-1', 'unknown']) {
      expect(externalTarget({ ...java, identity: { taskId: null, created } })).toBeNull()
    }
  })

  it('未选择项目时也提供结束按钮，受管任务和只读进程仍使用各自的操作', () => {
    const unexpected = () => { throw new Error('渲染时不应执行操作') }
    const render = (locked: boolean) => renderToStaticMarkup(<PortTable rows={[java, tcp, udp]} locked={locked}
      onHttp={unexpected} search={unexpected} release={unexpected} />)
    const table = render(false)
    expect(table.match(/data-testid="ports-kill"/g)).toHaveLength(1)
    expect(table.match(/data-testid="ports-release"/g)).toHaveLength(1)
    expect(table.match(/>只读</g)).toHaveLength(1)
    expect(table).toContain('结束进程 java.exe，PID 200，TCP 127.0.0.1:8080')
    expect(table).not.toMatch(/data-testid="ports-kill"[^>]*disabled/)
    expect(render(true)).toMatch(/data-testid="ports-kill"[^>]*disabled/)
  })
})
