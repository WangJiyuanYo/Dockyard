import { describe, expect, it } from 'vitest'
import { editDraft, linkOptions, newDraft, prepareAgent, type Agent, type AgentProject } from './model'

const projects: AgentProject[] = Array.from({ length: 25 }, (_, index) => ({
  id: `p${index}`, name: `项目 ${index}`, env: 'Local',
}))
const agent: Agent = {
  id: 'alpha', name: '开发', port: 18643, projectIds: ['p0', 'p1'], ports: false, enabled: true,
  running: true, error: '', url: 'http://127.0.0.1:18643/mcp', linked: false, tools: [], calls: [],
}
const draft = { ...newDraft([]), name: '  开发  ', projectIds: ['p0'] }

describe('常驻 Agent 配置', () => {
  it('从 18643 起跳过已有固定端口，默认自启但不预选权限', () => {
    expect(newDraft([])).toEqual({ id: null, name: '', port: '18643', projectIds: [], ports: false, enabled: true })
    const stopped = { ...agent, id: 'beta', port: 18644, enabled: false, running: false }
    expect(newDraft([agent, stopped]).port).toBe('18645')
    expect(newDraft([stopped]).port).toBe('18643')
  })

  it('仅传有效项目 ID 和配置字段，编辑保留原端口和独立开关', () => {
    const previous = { ...agent, enabled: false, projectIds: ['deleted', 'p1', 'p0'] }
    const edit = editDraft(previous, projects)
    expect(edit.projectIds).toEqual(['p1', 'p0'])
    const selected = { ...edit, name: '  调试  ', ports: true }
    const { config } = prepareAgent(selected, projects, [previous])
    expect(config).toEqual({
      id: 'alpha', name: '调试', port: 18643, projectIds: ['p1', 'p0'], ports: true, enabled: false,
    })
    expect(prepareAgent(draft, projects, []).config).toEqual({
      id: null, name: '开发', port: 18643, projectIds: ['p0'], ports: false, enabled: true,
    })
  })

  it('同名新项目不继承权限，编辑中项目失效后端口权限不能单独保存', () => {
    const edit = editDraft(agent, projects)
    const replacement = [{ ...projects[0], id: 'replacement' }]
    expect(editDraft(agent, replacement).projectIds).toEqual([])
    expect(prepareAgent({ ...edit, ports: true }, replacement, [agent]).config).toBeNull()
    expect(prepareAgent(edit, projects.slice(1), [agent]).config?.projectIds).toEqual(['p1'])
    expect(prepareAgent(edit, projects, []).config).toBeNull()
  })

  it('按整数范围和现有 Agent 校验端口', () => {
    for (const port of ['1024', '65535']) {
      expect(prepareAgent({ ...draft, port }, projects, []).config?.port).toBe(Number(port))
    }
    for (const port of ['', '0', '-1', '1023', '65536', '1024.5', '1e4', '0x400', '18643']) {
      const result = prepareAgent({ ...draft, port }, projects, [agent])
      expect(result.portError, port).toBeTruthy()
      expect(result.config, port).toBeNull()
    }
  })

  it('名称上限 48 个字符，最多授权 24 个不同项目', () => {
    const all = projects.map(project => project.id)
    const name = '🚢'.repeat(48)
    const limited = { ...draft, name, projectIds: all.slice(0, 24) }
    expect(prepareAgent(limited, projects, []).config?.projectIds).toHaveLength(24)
    expect(prepareAgent({ ...draft, projectIds: all }, projects, []).config).toBeNull()
    expect(prepareAgent({ ...draft, projectIds: ['p1', 'p1'] }, projects, []).config?.projectIds).toEqual(['p1'])
    for (const invalid of ['  ', name + '多', '不可\u200b见', '换\n行', 'hello\u202eworld']) {
      expect(prepareAgent({ ...draft, name: invalid }, projects, []).config).toBeNull()
    }
  })

  it('满 16 个 Agent 仍可编辑，不能再新增', () => {
    const agents = Array.from({ length: 16 }, (_, index) => ({ ...agent, id: String(index), port: 20000 + index }))
    expect(prepareAgent(draft, projects, agents.slice(1)).config).toBeTruthy()
    expect(prepareAgent(draft, projects, agents).config).toBeNull()
    expect(prepareAgent(editDraft(agents[0], projects), projects, agents).config?.id).toBe('0')
  })
})

describe('临时授权', () => {
  const base = ['dockyard_workspace', 'dockyard_port']
  const temporary = ['dockyard_ssh_java', 'dockyard_kube_get', 'dockyard_http_call', 'upstream_3_check']

  it('从本次共享中接入 SSH、Kubernetes、HTTP 和上游工具', () => {
    expect(linkOptions(agent, projects[0], [...base, 'other', ...temporary])).toEqual({ tools: temporary, reason: '' })
    expect(linkOptions(agent, projects[0], base).reason).toContain('未授权')
    expect(linkOptions(agent, projects[0]).reason).toContain('开启临时共享')
  })

  it('必须运行中且当前项目有效、在白名单内', () => {
    expect(linkOptions({ ...agent, running: false }, projects[0], temporary).reason).toContain('启动')
    expect(linkOptions(agent, undefined, temporary).reason).toContain('选择当前项目')
    expect(linkOptions(agent, projects[2], temporary).reason).toContain('勾选当前项目')
  })
})
