import { describe, expect, it } from 'vitest'
import type { KubeTarget } from '../../kube/session'
import {
  choiceKey, clientConfig, coversKube, initialDraft, kubeKey, kubeTools, prepareShare, publicText, retainVerified,
  searchChoices, toggleKube, workspaceSummary, type Choice,
} from './model'

const kube: KubeTarget = {
  session: 'cluster-session', context: 'dev', namespace: 'api', label: '开发', cluster: 'east',
  serverVersion: 'v1.29.1', clientVersion: 'v1.29.2', environment: 'Dev',
}
const other = { ...kube, session: 'other-session', label: '测试', cluster: 'west', environment: 'Test' }
const basic = { diagnostics: false, clusterRead: false, changes: false }
const grant = { session: 'cluster-session', context: 'dev', namespace: 'api', label: '开发', ...basic }
const first: Choice = { session: 'connection-1', server: 'Docs', name: 'lookup', description: '按标题查找' }
const second: Choice = { session: 'connection-2', server: 'Catalog', name: 'lookup' }
const current = { project: 'Dockyard', kube: [kube, other], choices: [first, second] }

describe('MCP 共享范围', () => {
  const ssh = { session: 'ssh-first', host: 'dev.internal', user: 'admin', port: 22 }

  it('已连接 SSH 时所有内容均需主动选择，提交只带会话和权限', () => {
    const scope = { ...current, ssh }
    const draft = initialDraft(current.project, ssh)
    expect(prepareShare(draft, scope).options).toBeNull()
    const permission = { ...ssh, java: true, paths: false, docker: false }
    draft.ssh.set(ssh.session, permission)
    const java = prepareShare(draft, scope)
    expect(java.count).toBe(3)
    expect(java.options).toStrictEqual({
      port: 18642, workspace: false, ports: false, tools: [], kube: [],
      ssh: { session: ssh.session, java: true, paths: false, docker: false },
    })
    permission.paths = true
    permission.docker = true
    expect(prepareShare(draft, scope).count).toBe(4)
    permission.java = false
    expect(prepareShare(draft, scope).selected).toEqual([{ session: ssh.session, java: false, paths: false, docker: true }])
    permission.docker = false
    expect(prepareShare(draft, scope).options).toBeNull()
  })

  it('SSH 断开或同一主机重连后旧权限失效', () => {
    const draft = initialDraft('', ssh)
    draft.ssh.set(ssh.session, { ...ssh, java: true, paths: true, docker: true })
    expect(prepareShare(draft, { ...current, ssh: null }).options).toBeNull()
    expect(prepareShare(draft, { ...current, ssh: { ...ssh, session: 'next' } }).options).toBeNull()
    draft.ports = true
    expect(prepareShare(draft, { ...current, ssh: null }).options).not.toHaveProperty('ssh')
  })

  it('项目摘要只保留六个授权字段，排除路径、标识、脚本、任务与变量', () => {
    const summary = { name: 'api', env: 'Test', branch: 'main', commit: 'abcd', stack: ['Rust'], changes: 3 }
    const context = {
      ...summary, projectId: 'internal-only', path: 'D:/private', vars: { KEY: 'private' },
      scripts: ['internal task'], work: { notes: 'private' },
    }
    expect(workspaceSummary(context)).toEqual(summary)
  })

  it('有项目时默认只共享项目摘要，无项目时只共享本机端口', () => {
    const defaults = { port: 18642, workspace: true, ports: false, kube: [], tools: [] }
    expect(prepareShare(initialDraft(current.project), current).options).toEqual(defaults)
    expect(prepareShare(initialDraft(''), { ...current, project: '' }).options)
      .toEqual({ ...defaults, workspace: false, ports: true })
  })

  it('项目不可用或取消所有勾选时不能开启空共享', () => {
    const draft = initialDraft(current.project)
    expect(prepareShare(draft, { ...current, project: ' ' }).options).toBeNull()
    expect(prepareShare({ ...draft, workspace: false }, current).options).toBeNull()
  })

  it.each(['0', '1024', '18642', '65535'])('允许监听端口 %s，保留 0 表示自动分配', port => {
    expect(prepareShare({ ...initialDraft(current.project), port }, current).options?.port).toBe(Number(port))
  })

  it.each(['', ' ', '-1', '1', '1023', '1024.5', '1e4', '0x800', '65536'])('拒绝无效端口 %j', port => {
    expect(prepareShare({ ...initialDraft(current.project), port }, current))
      .toMatchObject({ invalidPort: true, error: expect.stringContaining('1024–65535'), options: null })
  })

  it('未选目标不能单独开启权限，取消目标再勾选时全部权限重置', () => {
    const key = kubeKey(kube)
    const initial = initialDraft(current.project).kube
    expect(toggleKube(initial, key, true, 'changes').size).toBe(0)
    const selected = toggleKube(initial, key, true)
    const diagnostic = toggleKube(selected, key, true, 'diagnostics')
    const both = toggleKube(diagnostic, key, true, 'changes')
    expect(selected.get(key)).toEqual(basic)
    expect(both.get(key)).toEqual({ ...basic, diagnostics: true, changes: true })
    expect(toggleKube(both, key, false, 'changes')).toEqual(diagnostic)
    const removed = toggleKube(both, key, false)
    expect(removed.size).toBe(0)
    expect(toggleKube(removed, key, true)).toEqual(selected)
  })

  it('K8s 仅传授权字段，默认开放基础查询，连接、上下文或命名空间失效时撤权', () => {
    const draft = { ...initialDraft(current.project), workspace: false }
    draft.kube = toggleKube(draft.kube, kubeKey(kube), true)
    const { options, grants, count } = prepareShare(draft, current)
    expect(options?.kube).toStrictEqual([grant])
    expect(kubeTools(grants)).toEqual(['dockyard_kube_get', 'dockyard_kube_targets', 'dockyard_kube_overview'])
    expect(count).toBe(3)
    for (const targets of [[], [{ ...kube, session: 'new' }], [{ ...kube, context: 'prod' }], [{ ...kube, namespace: 'web' }]]) {
      expect(prepareShare(draft, { ...current, kube: targets }).options).toBeNull()
      expect(coversKube(targets, grants)).toBe(false)
    }
  })

  it.each([
    ['diagnostics', ['dockyard_kube_describe', 'dockyard_kube_logs', 'dockyard_kube_events', 'dockyard_kube_images', 'dockyard_kube_rollout_status']],
    ['clusterRead', ['dockyard_kube_namespaces', 'dockyard_kube_nodes']],
    ['changes', ['dockyard_kube_restart', 'dockyard_kube_scale']],
  ] as const)('独立授权 %s 只增加对应工具，多目标重复勾选不重复计数', (key, names) => {
    const draft = { ...initialDraft(current.project), workspace: false }
    for (const target of current.kube) draft.kube.set(kubeKey(target), { ...basic, [key]: true })
    const { count, grants } = prepareShare(draft, current)
    expect(kubeTools(grants)).toEqual(['dockyard_kube_get', 'dockyard_kube_targets', 'dockyard_kube_overview', ...names])
    expect(count).toBe(3 + names.length)
  })

  it('按连接顺序生成目标，权限分别保留，工具按并集计数', () => {
    const draft = { ...initialDraft(current.project), ports: true }
    draft.kube.set(kubeKey(other), { ...basic, clusterRead: true, changes: true })
    draft.kube.set(kubeKey(kube), { ...basic, diagnostics: true })
    const { options, count, grants } = prepareShare(draft, current)
    expect(options?.kube).toStrictEqual([
      { ...grant, diagnostics: true },
      { ...grant, session: other.session, label: other.label, clusterRead: true, changes: true },
    ])
    expect(count).toBe(14)
    expect(coversKube([other, { ...kube, label: '改名' }], grants)).toBe(true)
    expect(coversKube([kube], grants)).toBe(false)
    expect(coversKube([kube], [grant])).toBe(true)
    expect(coversKube([], [])).toBe(true)
  })

  it('断开后清除旧选择，目标恢复或换会话都需重新授权，保留其余目标', () => {
    const draft = initialDraft(current.project)
    draft.kube.set(kubeKey(kube), { ...basic, changes: true })
    draft.kube.set(kubeKey(other), basic)
    expect(retainVerified(draft, [other, kube])).toBe(draft)
    const retained = retainVerified(draft, [other])
    expect(prepareShare(retained, current).grants).toEqual([{ ...grant, session: other.session, label: other.label }])
    expect(prepareShare(draft, { ...current, kube: [{ ...kube, session: 'new' }] }).options?.kube).toEqual([])
    expect(kubeTools([])).toEqual([])
  })

  it('支持搜索服务、工具名和描述，不以连接标识匹配', () => {
    expect(searchChoices(current.choices, ' cAtA ')).toEqual([second])
    expect(searchChoices(current.choices, 'LOOK')).toEqual(current.choices)
    expect(searchChoices(current.choices, '标题')).toEqual([first])
    expect(searchChoices(current.choices, first.session)).toEqual([])
    expect(searchChoices(current.choices, '')).toEqual(current.choices)
  })

  it('同名工具可独立多选，断开或换会话后不会沿用旧选择', () => {
    const draft = { ...initialDraft(current.project), workspace: false, tools: new Set([choiceKey(first)]) }
    expect(prepareShare(draft, current).options?.tools).toEqual([first])
    draft.tools.add(choiceKey(second))
    expect(prepareShare(draft, current)).toMatchObject({ count: 2, options: { tools: [first, second] } })
    const updated = { ...second, description: '已更新说明' }
    const choices = [{ ...first, session: 'new' }, updated]
    expect(prepareShare(draft, { ...current, choices }).options?.tools).toEqual([updated])
    expect(prepareShare(draft, { ...current, choices: [] }).options).toBeNull()
  })

  it('24 个上游工具可以和五个内置工具一起共享', () => {
    const choices = Array.from({ length: 24 }, (_, index) => ({ ...first, name: `lookup_${index}` }))
    const draft = { ...initialDraft(current.project), ports: true, tools: new Set(choices.map(choiceKey)) }
    draft.kube.set(kubeKey(kube), basic)
    expect(prepareShare(draft, { ...current, choices })).toMatchObject({
      error: '', count: 29, options: { workspace: true, ports: true, kube: [grant], tools: choices },
    })
  })

  it('上游工具超过 24 个时拒绝启动，断连的工具不占名额', () => {
    const choices = Array.from({ length: 25 }, (_, index) => ({ ...first, session: `connection-${index}` }))
    const draft = { ...initialDraft(current.project), tools: new Set(choices.map(choiceKey)) }
    expect(prepareShare(draft, { ...current, choices }))
      .toMatchObject({ error: expect.stringContaining('最多共享 24 个上游工具'), options: null })
    const connected = choices.slice(1)
    expect(prepareShare(draft, { ...current, choices: connected }).options?.tools).toEqual(connected)
  })
})

describe('MCP 共享凭据', () => {
  const url = 'http://127.0.0.1:43210/mcp'
  const token = 'temporary-test-value'

  it('预览始终使用遮罩，显式复制时才生成带凭据的 HTTP 配置', () => {
    const config = JSON.parse(clientConfig(url, token))
    expect(config.mcpServers.dockyard).toEqual({ type: 'http', url, headers: { Authorization: `Bearer ${token}` } })
    const preview = clientConfig(url)
    expect(preview).not.toContain(token)
    expect(JSON.parse(preview).mcpServers.dockyard.headers.Authorization).toBe('Bearer ••••••')
  })

  it('隐藏错误和调用记录中回显的凭据，也处理没有活动会话的 Bearer 值', () => {
    expect(publicText(`${token} / ${token}`, token)).not.toContain(token)
    expect(publicText(`Authorization: bearer ${token}`)).toBe('Authorization: Bearer ••••••')
    expect(publicText('端口已占用', token)).toBe('端口已占用')
  })
})
