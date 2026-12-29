import { invoke } from '@tauri-apps/api/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { KubeTarget } from '../../kube/session'
import { useSharing } from '../useSharing'
import Share from './index'
import { KubeOptions, KubeSummary } from './Kube'
import { initialDraft, kubeKey, kubeTools, prepareShare, type ShareProps } from './model'

const east: KubeTarget = {
  session: 'private-east', context: 'dev', cluster: 'east', label: '开发集群', namespace: 'apps',
  environment: 'Dev', serverVersion: 'v1.29.3', clientVersion: 'v1.29.5',
}
const west = {
  ...east, session: 'private-west', cluster: 'west', context: 'prod', label: '生产集群',
  namespace: 'shop', environment: 'Production', clientVersion: 'v1.30.1',
}
const props: ShareProps = {
  project: 'Dockyard', env: 'Local', kube: [east, west], choices: [], published: null,
  busy: false, error: '', start: vi.fn(), stop: vi.fn(),
}

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }))
vi.mock('../../store', () => ({ set: vi.fn(), useStore: () => undefined }))
vi.mock('../../kube/session', () => ({
  useKubeSession: (select: (state: { targets: KubeTarget[] }) => KubeTarget[]) => select({ targets: props.kube }),
}))

function selection(multiple: boolean) {
  const draft = initialDraft(props.project)
  draft.kube.set(kubeKey(east), { diagnostics: true, clusterRead: false, changes: false })
  if (multiple) draft.kube.set(kubeKey(west), { diagnostics: false, clusterRead: true, changes: true })
  return { selected: draft.kube, grants: prepareShare(draft, props).grants }
}

describe('MCP 共享界面', () => {
  it('SSH 连接只展示本地身份，完整路径依赖 Java，空工具列表不显示搜索', () => {
    const ssh = { session: 'ssh-private-session', user: 'ops', host: '::1', port: 2202 }
    const markup = renderToStaticMarkup(<Share {...props} ssh={ssh} />)
    expect(markup).toContain('ops@[::1]:2202')
    expect(markup).not.toContain(ssh.session)
    expect(markup).not.toContain('搜索上游工具')
    expect(markup).toMatch(/data-testid="share-ssh-paths"[^>]*disabled/)
    expect(markup).not.toMatch(/data-testid="share-ssh-[^"]*"[^>]*checked/)
    expect(markup).toMatch(/data-testid="share-start"[^>]*disabled/)
    const published = {
      token: 'private-token', url: 'http://127.0.0.1:18642/mcp', kube: [], calls: [],
      tools: ['dockyard_ssh_targets', 'dockyard_ssh_docker'],
      ssh: { session: ssh.session, java: false, paths: false, docker: true },
    }
    const running = renderToStaticMarkup(<Share {...props} ssh={ssh} published={published} />)
    expect(running).toContain('Docker 容器')
    expect(running).not.toContain('完整路径')
    expect(running).not.toContain(published.token)
    expect(running).not.toContain(ssh.session)
    const changed = renderToStaticMarkup(<Share {...props} ssh={{ ...ssh, session: 'next' }} published={published} />)
    expect(changed).not.toContain('ops@')
  })

  it.each([false, true])('share_start 仅传所选范围与权限，启用 Kubernetes 为 %s', async enabled => {
    const context = {
      projectId: 'project', name: props.project, env: props.env, branch: 'main', commit: 'abcd', path: 'D:/private', vars: {},
    }
    let sharing!: ShareProps
    function Probe() {
      sharing = useSharing(context, [], {}, true)
      return null
    }
    renderToStaticMarkup(<Probe />)
    expect(sharing.kube).toEqual(props.kube)
    const draft = { ...initialDraft(props.project), workspace: false, ports: true }
    if (enabled) draft.kube = selection(true).selected
    const { options } = prepareShare(draft, sharing)
    vi.mocked(invoke).mockResolvedValueOnce({ url: 'http://127.0.0.1:18642/mcp', tools: [], token: 'private-token', calls: [] })
    await sharing.start(options!)
    expect(invoke).toHaveBeenLastCalledWith('share_start', {
      scope: expect.any(String),
      options: {
        port: 18642, workspace: null, ports: true, tools: [],
        kube: enabled ? [
          { session: east.session, context: 'dev', namespace: 'apps', label: east.label, diagnostics: true, clusterRead: false, changes: false },
          { session: west.session, context: 'prod', namespace: 'shop', label: west.label, diagnostics: false, clusterRead: true, changes: true },
        ] : [],
      },
    })
  })

  it('已验证目标均独立列出，首次不勾选，选定目标前禁用附加权限', () => {
    const markup = renderToStaticMarkup(<Share {...props} />)
    for (const [index, target] of props.kube.entries()) {
      const suffix = index ? '-1' : ''
      expect(markup).toContain(`data-testid="share-kube${suffix}"`)
      expect(markup).not.toMatch(new RegExp(`data-testid="share-kube${suffix}"[^>]*(disabled|checked)`))
      for (const key of ['diagnostics', 'clusterRead', 'changes']) {
        expect(markup).toMatch(new RegExp(`data-testid="share-kube-${key}${suffix}"[^>]*disabled`))
      }
      for (const field of ['label', 'context', 'cluster', 'namespace', 'environment', 'clientVersion'] as const) {
        expect(markup).toContain(target[field])
      }
      expect(markup).not.toContain(target.session)
    }
    expect(markup).not.toMatch(/data-testid="share-kube[^"]*"[^>]*checked/)
    expect(markup).toContain('生产环境需二次确认')
    expect(markup).toContain('已选 1 个工具')
    const offline = renderToStaticMarkup(<Share {...props} kube={[]} openServices={vi.fn()} />)
    expect(offline).toContain('data-testid="share-open-kube"')
    expect(offline).toContain('data-testid="share-open-ssh"')
    expect(offline).toContain('连接 MCP 服务')
    expect(offline).not.toContain('data-testid="share-kube"')
  })

  it('单目标保留 get 省略 target 的提示，预览与各项勾选一致', () => {
    const markup = renderToStaticMarkup(<KubeOptions targets={props.kube} {...selection(false)} busy={false} change={vi.fn()} />)
    expect(markup).toContain('可省略 <code>target</code>')
    expect(markup).toMatch(/data-testid="share-kube-diagnostics"[^>]*checked/)
    expect(markup).not.toMatch(/data-testid="share-kube-changes"[^>]*(checked|disabled)/)
    expect(markup).toMatch(/data-testid="share-kube-diagnostics-1"[^>]*disabled/)
    expect(markup).toContain('已选 7 个 Kubernetes 工具')
    expect(markup).toContain('>dockyard_kube_logs</code>')
    expect(markup).not.toContain('>dockyard_kube_scale</code>')
  })

  it('只授权第二个连接时分配 k1，单目标变更仍需指定 target', () => {
    const markup = renderToStaticMarkup(<KubeSummary targets={props.kube} grants={selection(true).grants.slice(1)} token="private-token" />)
    expect(markup).toContain('<code>k1</code> · 生产集群')
    expect(markup).not.toContain('开发集群')
    expect(markup).toContain('重启和扩缩容仍须指定 <code>target</code>')
  })

  it('运行时按授权顺序显示目标与权限，忽略未授权连接，调用记录可单独带目标或命名空间', () => {
    const { grants } = selection(true)
    const token = 'private-token'
    const call = { time: 1, tool: 'dockyard_kube_get', ok: true, durationMs: 6 }
    const published = {
      url: 'http://127.0.0.1:18642/mcp', token, kube: grants, tools: [...kubeTools(grants), call.tool],
      calls: [
        call, { ...call, target: 'k1' }, { ...call, namespace: 'only-ns' },
        { ...call, target: 'k2', namespace: 'shop' }, { ...call, target: token, namespace: token },
      ],
    }
    const kube = [west, east, { ...east, session: 'new', label: '未授权连接' }]
    const markup = renderToStaticMarkup(<Share {...props} kube={kube} published={published} />)
    expect(markup).toContain('须显式指定 <code>target</code>')
    const [first, second] = markup.split('<code>k1</code> · ')[1].split('<code>k2</code> · ')
    expect(first).toContain('开发集群')
    expect(first).toContain('诊断')
    expect(first).not.toContain('变更')
    expect(second).toContain('生产集群')
    expect(second).toContain('集群级读取')
    expect(second).toContain('变更')
    expect(second).not.toContain('诊断')
    expect(markup).not.toContain('未授权连接')
    expect(markup).toContain('已共享工具<small>11</small>')
    expect(markup).toContain('目标 k2 · 命名空间 shop')
    expect(markup).toContain('目标 k1</small>')
    expect(markup).toContain('命名空间 only-ns</small>')
    expect(markup).not.toContain(token)
    expect(markup).not.toContain('undefined')
  })
})
