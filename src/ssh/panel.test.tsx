import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { newProject } from '../model'
import SshWorkspace, { Panel } from './index'
import { exportInventory, filterInventory, pageSize, statistics } from './inventory'
import InventoryPanel from './InventoryPanel'
import { passwordAuth, type Container, type Inventory, type JavaProcess } from './model'
import { useSsh, type Ssh } from './useSsh'

const process: JavaProcess = {
  pid: 1234, name: '应用 <script>', path: `/srv/${'very-long/'.repeat(100)}app.jar`, cwd: '/var/run/api',
  executable: '/opt/jdk/bin/java', ports: [8080, 8081],
}
const container: Container = {
  id: 'a10a7e', name: 'name-web', image: 'registry/web:1.2', state: 'running', status: 'Up 5 hours',
  ports: '0.0.0.0:3000->80/tcp', networks: 'private', project: 'site', service: 'frontend',
}
const empty: Inventory = { java: [], docker: [], dockerVersion: '', warnings: [] }
const inventory: Inventory = { java: [process], docker: [container], dockerVersion: '27.0', warnings: ['可见性受限'] }

function View({ state }: { state: Partial<Ssh['session']> }) {
  const ssh = useSsh(undefined, true)
  const draft = { ...ssh.draft, user: 'tester', host: '::1' }
  const session = { ...ssh.session, ...state }
  return <Panel active ssh={{ ...ssh, session, draft }} />
}

describe('SSH 工作区页面', () => {
  it('已保存私钥登录仅展示操作，省略可输入的凭据和内部引用', () => {
    const project = newProject({ name: '测试', path: 'D:/app', stack: [], git: null, scripts: [] })
    const credentialId = crypto.randomUUID()
    project.ssh = { Local: { selected: 'one', servers: [
      { id: 'one', host: 'one.test', port: 22, user: 'tester', name: '服务器', auth: 'inline', keyPath: '', credentialId },
    ] } }
    const html = renderToStaticMarkup(<SshWorkspace project={project} active />)
    expect(html).toContain('已加密保存')
    expect(html).toContain('重新输入')
    expect(html).toContain('忘记凭据')
    for (const value of ['ssh-secret', 'ssh-key-content', credentialId]) expect(html).not.toContain(value)
  })

  it('还原粘贴私钥配置时仅显示空的遮挡输入框、口令和清空操作', () => {
    const project = newProject({ name: '测试项目', path: 'D:/app', stack: [], git: null, scripts: [] })
    project.ssh = { Local: { selected: 'one', servers: [
      { id: 'one', host: 'one.test', port: 22, user: 'tester', name: '服务器', auth: 'inline', keyPath: '' },
    ] } }
    const html = renderToStaticMarkup(<SshWorkspace project={project} active />)
    expect(html).toContain('<option value="inline" selected="">粘贴私钥</option>')
    expect(html).toContain('私钥口令（可选）')
    expect(html).toContain('仅本次连接使用，不保存')
    expect(html).toContain('显示私钥')
    expect(html).toContain('清空私钥和口令')
    expect(html).not.toContain('ssh-key-path')
    const area = html.match(/<textarea[^>]*data-testid="ssh-key-content"[^>]*><\/textarea>/)?.[0]
    expect(area).toContain('ssh-masked')
    expect(area).toContain('autoComplete="off"')
    expect(area).toContain('spellCheck="false"')
  })

  it('独立工作区仅展示手动连接入口，密码输入没有初始值', () => {
    const html = renderToStaticMarkup(<SshWorkspace active />)
    for (const id of ['page', 'name', 'save', 'host', 'port', 'user', 'auth', 'secret', 'connect', 'forget']) {
      expect(html).toContain(`data-testid="ssh-${id}"`)
    }
    expect(html).toContain('独立连接')
    expect(html).toContain('未连接')
    expect(html).toContain('切换页面保留连接')
    expect(html).toContain('15 分钟未刷新自动断开')
    expect(html).toContain(`<option value="${passwordAuth}" selected="">`)
    expect(html).toMatch(/<select[^>]*data-testid="ssh-auth"/)
    const input = html.match(/<input[^>]*data-testid="ssh-secret"[^>]*>/)?.[0]
    expect(input).toContain('type="password"')
    expect(input).toContain('autoComplete="off"')
    expect(input).not.toContain('value=')
    for (const id of ['key-path', 'disconnect', 'refresh', 'java', 'docker', 'warning', 'fingerprint', 'share', 'server-list']) {
      expect(html).not.toContain(`data-testid="ssh-${id}"`)
    }
    expect(renderToStaticMarkup(<SshWorkspace active={false} />)).not.toContain('ssh-secret')
  })

  it('恢复当前环境选中的服务器与私钥路径，切换环境不显示旧字段', () => {
    const project = newProject({ name: '生产服务', path: 'D:/app', stack: [], git: null, scripts: [] })
    project.env = 'Production'
    const shared = { port: 2222, user: 'tester' }
    project.ssh = { Production: { selected: 'two', servers: [
      { ...shared, id: 'one', host: 'one.test', name: '服务器一', auth: passwordAuth, keyPath: '' },
      { ...shared, id: 'two', host: 'two.test', name: '服务器二', auth: 'key', keyPath: 'C:/keys/file' },
    ] } }
    const html = renderToStaticMarkup(<SshWorkspace project={project} active />)
    expect(html).toContain('Production')
    expect(html).toContain('danger')
    expect(html).toContain('服务器一')
    expect(html).toContain('服务器二')
    expect(html).toContain('value="two.test"')
    expect(html).toContain('tester@one.test:2222')
    expect(html).not.toContain('value="one.test"')
    expect(html).toMatch(/data-testid="ssh-server" value="two" aria-current="true"/)
    expect(html).toContain('value="C:/keys/file"')
    expect(html).toContain('私钥口令（可选）')
    expect(html).toContain('未连接')
    expect(html.match(/data-testid="ssh-server"/g)).toHaveLength(2)
    for (const id of ['key-path', 'browse', 'name', 'server-list', 'save', 'add', 'delete']) {
      expect(html.match(new RegExp(`data-testid="ssh-${id}"`, 'g'))).toHaveLength(1)
    }
    const local = renderToStaticMarkup(<SshWorkspace project={{ ...project, env: 'Local' }} active />)
    expect(local).not.toContain('two.test')
    expect(local).not.toContain('C:/keys/file')
  })

  it('连接中可取消，连接失败可重试，错误内容按文本显示', () => {
    expect(renderToStaticMarkup(<View state={{ phase: 'connecting' }} />)).toContain('data-testid="ssh-cancel"')
    const html = renderToStaticMarkup(<View state={{ error: '<img src="unknown">' }} />)
    expect(html).toContain('data-testid="ssh-error"')
    expect(html).toContain('重新连接')
    expect(html).not.toContain('<img')
  })

  it('握手、首次检查及检查失败时不提供共享，已有有效清单时允许切到共享页', () => {
    for (const phase of ['connecting', 'checking', 'connected'] as const) {
      const html = renderToStaticMarkup(<View state={{ phase, error: phase === 'connected' ? '检查失败' : '' }} />)
      expect(html).not.toContain('data-testid="ssh-share"')
    }
    const refreshing = renderToStaticMarkup(<View state={{ phase: 'checking', inventory: empty, checkedAt: 1000 }} />)
    expect(refreshing).toContain('data-testid="ssh-share"')
    expect(refreshing).toContain('MCP 共享')
    expect(refreshing).toContain('data-testid="ssh-cancel"')
  })

  it('成功后展示实际地址、指纹、检查时间与告警，移除凭据输入', () => {
    const html = renderToStaticMarkup(<View state={{
      phase: 'connected', fingerprint: 'SHA256:verified', inventory, checkedAt: 123456789,
    }} />)
    for (const id of ['disconnect', 'refresh', 'checked', 'warning', 'fingerprint', 'search', 'java', 'tab-java', 'tab-docker', 'copy', 'export', 'share']) {
      expect(html).toContain(`data-testid="ssh-${id}"`)
    }
    expect(html).toContain('tester@[::1]:22')
    expect(html).toContain('SHA256:verified')
    expect(html).toContain('复制主机指纹')
    expect(html).toContain('导出全部Java 进程为 JSON')
    expect(html).toContain(new Date(123456789).toISOString())
    expect(html).toContain('可见性受限')
    expect(html).not.toContain('ssh-secret')
    expect(html).toContain(process.path)
    expect(html).toContain('8080, 8081')
    expect(html).toContain('复制启动路径')
    expect(html).not.toContain('<script>')
  })
})

describe('服务清单', () => {
  it('导出仅包含当前视图匹配的全部记录、统计、检查时间及告警', () => {
    const processes = Array.from({ length: 42 }, (_, index) => ({ ...process, pid: index + 1 }))
    const data = { ...inventory, java: [...processes, { ...process, name: 'other', ports: [] }] }
    const exported = JSON.parse(exportInventory(data, '8080', 'java', 1000))
    expect(exported).toEqual({
      checkedAt: '1970-01-01T00:00:01.000Z', filtered: true, warnings: data.warnings,
      processCount: 42, distinctPortCount: 2, java: processes,
    })
    const docker = JSON.parse(exportInventory(data, '', 'docker', 1000))
    expect(docker).toMatchObject({ dockerVersion: '27.0', containerCount: 1, running: 1, composeServices: 1, docker: [container] })
    expect(docker).not.toHaveProperty('java')
  })
  it('区分空数据与采集告警，有容器无进程时直接显示 Docker', () => {
    expect(renderToStaticMarkup(<InventoryPanel data={empty} />)).toContain('未发现 Java 进程')
    const warning = renderToStaticMarkup(<InventoryPanel data={{ ...empty, warnings: ['权限受限'] }} />)
    expect(warning).toContain('采集告警')
    expect(warning).not.toContain('未发现')
    const html = renderToStaticMarkup(<InventoryPanel data={{ ...inventory, java: [] }} />)
    expect(html).toContain('data-testid="ssh-docker"')
    expect(html).toContain('Docker 27.0')
    expect(html).toContain('复制容器信息')
    for (const field of [container.name, container.image, container.status, container.state, container.networks, container.project, container.service]) {
      expect(html).toContain(field)
    }
  })

  it('只挂载当前页，筛选可以命中后续页和展开字段', () => {
    const java = Array.from({ length: 512 }, (_, index) => ({ ...process, path: `/server/${index}.jar`, pid: index + 1 }))
    const docker = Array.from({ length: 4096 }, (_, index) => ({ ...container, id: `abc-${index}` }))
    const data = { ...inventory, java, docker }
    const html = renderToStaticMarkup(<InventoryPanel data={data} />)
    expect(html.match(/data-testid="ssh-java-row"/g)).toHaveLength(pageSize)
    expect(html).not.toContain('/server/511.jar')
    expect(html).toContain('data-testid="ssh-next"')
    expect(filterInventory(data, ' 511.jar 8081  /var/RUN /opt/jdk ').java).toEqual([java.at(-1)])
    expect(filterInventory(data, 'ABC-4095 3000 FRONTEND site running private').docker).toEqual([docker.at(-1)])
  })

  it('监听端口和 Compose 服务去重，按当前搜索结果统计运行中的容器', () => {
    const rows = {
      ...inventory, java: [process, { ...process, pid: 22 }], docker: [
        container, { ...container, id: 'other', state: 'exited' }, { ...container, id: 'third', project: 'backoffice' },
      ],
    }
    expect(statistics(rows)).toEqual({ ports: 2, running: 2, services: 2 })
    expect(statistics(filterInventory(rows, 'exited'))).toEqual({ ports: 0, running: 0, services: 1 })
  })
})
