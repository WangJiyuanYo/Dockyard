import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { newProject } from '../model'
import ConnectForm from './ConnectForm'
import Connections from './Connections'
import Kubernetes, { Workspace } from './index'
import { resources, type Connection, type RunResult, type VersionMatch } from './model'
import Output from './Output'
import { useKubeSession } from './session'
import { useKube, type Execution } from './useKube'
import { VersionManager, VersionTask } from './Versions'
import { createWorkspace } from './workspace'

const connection: Connection = {
  session: 'session-only', version: 'v1.30.0', executable: 'D:/bin/kubectl.exe', current: 'dev',
  contexts: [{ name: 'dev', cluster: 'east', namespace: 'team' }, { name: 'qa', cluster: 'west', namespace: 'test' }],
}
const result: RunResult = {
  ok: true, stdout: '<img src="external">\n', stderr: 'warning', truncated: true, code: 0, durationMs: 120,
}

function Connected({ execution, selected = true, match, versionError = '', automatic = true }: {
  execution?: Execution; selected?: boolean; match?: VersionMatch; versionError?: string; automatic?: boolean
}) {
  const state = useKube(undefined, false)
  const settings = { ...state.settings, automatic, context: selected ? 'dev' : '', namespace: selected ? 'team' : '' }
  const target = selected && !versionError ? { session: connection.session, context: 'dev', namespace: 'team' } : null
  const kube = { ...state, settings, target, execution, match, versionError }
  return <Workspace active production={false} connection={connection} kube={kube} />
}

describe('Kubernetes 工作区', () => {
  it('无项目时可独立配置，首次渲染不连接、不发布会话', () => {
    const markup = renderToStaticMarkup(<Kubernetes active />)
    for (const id of ['page', 'connection-list', 'exe', 'config', 'connect', 'add', 'tab', 'rename', 'remove', 'preselect']) {
      expect(markup).toContain(`data-testid="kube-${id}"`)
    }
    expect(markup.match(/data-testid="kube-tab"/g)).toHaveLength(1)
    expect(markup).not.toContain('kube-open-context')
    expect(markup).toContain('独立连接')
    expect(markup).toContain('可信来源')
    expect(markup).toContain('认证插件')
    expect(markup).not.toContain('kube-disconnect')
    expect(markup).not.toContain('kube-run')
    expect(useKubeSession.getState().targets).toEqual([])
  })

  it('旧项目预填路径和目标并突出显示 Production，已存目标不代表当前连接', () => {
    const project = newProject({ name: '生产服务', path: 'D:/api', git: null, stack: [], scripts: [] })
    project.env = 'Production'
    project.kube = { Production: { executable: 'D:/bin/kubectl.exe', config: 'D:/local/config', context: 'prod-admin', namespace: 'system' } }
    const markup = renderToStaticMarkup(<Kubernetes project={project} active />)
    expect(markup).toContain('value="D:/bin/kubectl.exe"')
    expect(markup).toContain('value="D:/local/config"')
    expect(markup).toContain('Production')
    expect(markup).toMatch(/data-testid="kube-production"[^>]*disabled[^>]*checked/)
    expect(markup).toContain('danger')
    expect(markup).toMatch(/data-testid="kube-preselect"[^>]*value="prod-admin"/)
    expect(markup).not.toContain('data-testid="kube-context"')
    expect(markup).not.toContain('data-testid="kube-run"')
    expect(renderToStaticMarkup(<Kubernetes project={project} active={false} />)).toContain('hidden=""')
    const local = renderToStaticMarkup(<Kubernetes project={{ ...project, env: 'Local' }} active />)
    expect(local).not.toContain('D:/local/config')
    expect(local).not.toContain('D:/bin/kubectl.exe')
    expect(useKubeSession.getState().targets).toEqual([])
  })

  it('恢复多条配置时只渲染选中连接的表单', () => {
    const project = newProject({ name: '多集群', path: 'D:/api', git: null, stack: [], scripts: [] })
    const settings = { executable: '', automatic: true, namespace: 'apps' }
    project.kube = { Local: { selected: 'second', connections: [
      { ...settings, id: 'first', label: '主集群', context: 'dev', config: 'D:/first/config' },
      { ...settings, id: 'second', label: '备用集群', context: 'qa', config: 'D:/second/config' },
    ] } }
    const markup = renderToStaticMarkup(<Kubernetes active project={project} />)
    expect(markup.match(/data-testid="kube-tab"/g)).toHaveLength(2)
    expect(markup).toMatch(/id="kube-tab-second"[^>]*aria-selected="true"/)
    expect(markup).toContain('主集群')
    expect(markup).toContain('备用集群')
    expect(markup).toContain('dev / apps')
    expect(markup).toContain('qa / apps')
    expect(markup).toContain('aria-orientation="vertical"')
    expect(markup).toContain('0 个在线')
    expect(markup.match(/data-testid="kube-connect"/g)).toHaveLength(1)
    expect(markup).not.toContain('D:/first/config')
    expect(markup).toContain('D:/second/config')
    expect(markup).not.toContain('kube-output')
    expect(useKubeSession.getState().targets).toEqual([])
  })

  it('从已载入的配置新开，表单选中指定上下文且仍需手动连接', () => {
    const workspace = createWorkspace()
    workspace.activate(true)
    const current = () => {
      const { connections, selected } = workspace.store.getState()
      return { connections, selected, ...workspace.actions, ...selected.actions, ...selected.store.getState() }
    }
    const settings = { config: 'D:/local/config', executable: connection.executable, context: 'dev', namespace: 'team', automatic: true }
    current().selected.store.setState({ connection, settings })
    const toolbar = renderToStaticMarkup(<Connections active kube={current()} />)
    expect(toolbar).toContain('data-testid="kube-open-context"')
    expect(toolbar).toContain('value="qa"')
    expect(toolbar).not.toContain(connection.session)
    expect(toolbar).not.toContain(connection.executable)
    current().add('qa')
    const form = renderToStaticMarkup(<ConnectForm active project={false} kube={current()} />)
    expect(form).toContain('value="D:/local/config"')
    expect(form).toMatch(/<select[^>]*data-testid="kube-preselect"/)
    expect(form).toContain('value="qa" selected=""')
    expect(form).toContain('data-testid="kube-connect"')
    expect(form).not.toContain(connection.session)
    expect(useKubeSession.getState().targets).toEqual([])
  })

  it('未选上下文时不展示可执行命令，选中后提供资源查询、操作入口与可编辑命令', () => {
    const waiting = renderToStaticMarkup(<Connected selected={false} />)
    expect(waiting).toContain('选择上下文')
    expect(waiting).not.toContain('kube-run')
    const ready = renderToStaticMarkup(<Connected />)
    for (const id of ['context', 'namespace', 'command', 'run', 'output', 'search', 'copy', 'describe', 'logs', 'status', 'restart', 'scale']) {
      expect(ready).toContain(`data-testid="kube-${id}"`)
    }
    for (const [kind] of resources) expect(ready).toContain(`data-testid="kube-get-${kind}"`)
    expect(ready).toContain('value="team"')
    expect(ready).toContain('value="get pods"')
    expect(ready).not.toContain(connection.session)
  })

  it('运行时提供取消入口，取消中禁止重复提交', () => {
    const running = renderToStaticMarkup(<Connected execution={{ command: 'get pods', pending: 'running' }} />)
    expect(running).toContain('data-testid="kube-cancel"')
    expect(running).not.toContain('data-testid="kube-run"')
    const cancelling = renderToStaticMarkup(<Connected execution={{ command: 'get pods', pending: 'cancelling' }} />)
    expect(cancelling).toContain('正在取消')
    expect(cancelling).toMatch(/data-testid="kube-cancel"[^>]*disabled/)
  })

  it('输出作为纯文本渲染，标明警告、耗时、退出码和截断', () => {
    const markup = renderToStaticMarkup(<Output execution={{ command: 'logs api', result }} error="" />)
    expect(markup).toContain('&lt;img')
    expect(markup).not.toContain('<img')
    expect(markup).toContain('warning')
    expect(markup).toContain('120 ms')
    expect(markup).toContain('退出码 0')
    expect(markup).toContain('输出已截断')
    expect(markup).not.toContain('kube-error')
  })

  it('失败诊断和 IPC 错误可见，不为空退出码伪造数值', () => {
    const failed = { ...result, ok: false, code: null, stdout: '', stderr: '读取超时' }
    const markup = renderToStaticMarkup(<Output execution={{ command: 'get pods', result: failed }} error="" />)
    expect(markup).toContain('data-testid="kube-error"')
    expect(markup).toContain('读取超时')
    expect(markup).not.toContain('退出码')
    const rejected = renderToStaticMarkup(<Output execution={{ command: 'get pods' }} error="操作已取消" />)
    expect(rejected).toContain('role="alert"')
    expect(rejected).toContain('操作已取消')
  })
})

describe('kubectl 版本面板', () => {
  const match: VersionMatch = {
    serverVersion: 'v1.23.8+k3s1', clientVersion: 'v1.23.17', executable: 'D:/cache/v1.23.17/kubectl.exe',
    source: 'cache', compatible: true, warning: '',
  }

  it('首次进入勾选自动匹配，提供折叠管理入口，记住手动模式', () => {
    const markup = renderToStaticMarkup(<Kubernetes active />)
    expect(markup).toMatch(/type="checkbox" data-testid="kube-auto"[^>]*checked/)
    expect(markup).toMatch(/data-testid="kube-versions-toggle"[^>]*aria-expanded="false"/)
    expect(markup).not.toContain('data-testid="kube-install"')
    const project = newProject({ name: 'api', path: 'D:/api', git: null, stack: [], scripts: [] })
    project.kube = { Local: { executable: match.executable, config: 'D:/config', context: '', namespace: '', automatic: false } }
    const manual = renderToStaticMarkup(<Kubernetes active project={project} />)
    expect(manual).toContain('data-testid="kube-auto"')
    expect(manual).not.toMatch(/data-testid="kube-auto"[^>]*checked/)
  })

  it('展开后展示可用版本范围、安全提醒和已下载版本的使用按钮', () => {
    function Manager() {
      const state = useKube(undefined, false)
      const installed = { version: match.clientVersion, executable: match.executable, size: 1024 ** 2 }
      return <VersionManager active locked={false} kube={{ ...state, installed }} executable="" select={() => {}} />
    }
    const markup = renderToStaticMarkup(<Manager />)
    for (const id of ['version-input', 'install', 'versions']) expect(markup).toContain(`data-testid="kube-${id}"`)
    for (const text of ['1.23', 'v1.23.17', 'stable', 'KubeSphere 3.4.1', '1.20–1.26', '1.27–1.30', '更高版本', '可能已停止安全更新']) {
      expect(markup).toContain(text)
    }
    expect(markup).toMatch(/<li[^>]*>.*v1\.23\.17.*1\.0 MiB.*>使用<\/button><\/li>/)
    expect(markup).toContain('已校验 v1.23.17')
    expect(markup).toContain(match.executable)
  })

  it('进度有总量时显示百分比，未知总量时仍显示已收字节和取消状态', () => {
    const progress = { stage: 'download' as const, version: match.clientVersion, received: 512, total: 1024 }
    const task = { kind: 'install' as const, id: 'download', progress }
    const cancel = async () => {}
    const known = renderToStaticMarkup(<VersionTask task={task} cancel={cancel} />)
    expect(known).toContain('50%')
    expect(known).toContain('data-testid="kube-cancel"')
    const unknown = renderToStaticMarkup(<VersionTask cancel={cancel}
      task={{ ...task, cancelling: true, progress: { ...progress, total: null } }} />)
    expect(unknown).toContain('512 B')
    expect(unknown).toContain('正在取消')
    expect(unknown).not.toContain('%')
    expect(unknown).toMatch(/data-testid="kube-cancel"[^>]*disabled/)
  })

  it('连接后显示真实版本和来源，手动不匹配时警告并保留操作', () => {
    const markup = renderToStaticMarkup(<Connected match={match} />)
    expect(markup).toMatch(/data-testid="kube-auto"[^>]*disabled[^>]*checked/)
    expect(markup).toMatch(/data-testid="kube-server-version"[^>]*>v1\.23\.8\+k3s1</)
    expect(markup).toMatch(/data-testid="kube-client-version"[^>]*>v1\.23\.17</)
    expect(markup).toContain(`data-testid="kube-version-source" title="${match.executable}">本地缓存`)
    expect(markup).not.toContain(connection.version)
    const manual = renderToStaticMarkup(<Connected automatic={false}
      match={{ ...match, source: 'selected', compatible: false, warning: '超出兼容范围' }} />)
    expect(manual).toContain('已选程序')
    expect(manual).toContain('超出兼容范围')
    expect(manual).toContain('data-testid="kube-run"')
    expect(manual).not.toMatch(/data-testid="kube-auto"[^>]*checked/)
  })

  it('检测异常时仍可选择上下文和重试，不展示命令和旧版本', () => {
    const markup = renderToStaticMarkup(<Connected versionError="检测失败，请重试" />)
    expect(markup).toContain('检测失败，请重试')
    expect(markup).toContain('data-testid="kube-version-retry"')
    expect(markup).toContain('data-testid="kube-context"')
    expect(markup).toContain('value="dev" selected=""')
    expect(markup).not.toMatch(/data-testid="kube-context"[^>]*disabled/)
    expect(markup).not.toContain('data-testid="kube-run"')
    expect(markup).not.toContain('data-testid="kube-client-version"')
  })
})
