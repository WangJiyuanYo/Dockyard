import { afterEach, describe, expect, it } from 'vitest'
import { commandHint, parseCommand, validCount, validName } from './commands'
import { filterLines, initialScope, mergeVersions, namespaceNames, resolvePaths, resources, scopeFor, validNamespace, validVersion, type Connection } from './model'
import { clearTarget, publishTarget, useKubeSession } from './session'

const connection: Connection = {
  session: 'verified', version: 'v1.30.0', executable: 'D:/bin/kubectl.exe', current: 'dev',
  contexts: [
    { name: 'dev', cluster: 'local', namespace: 'apps' },
    { name: 'staging', cluster: 'cloud', namespace: '' },
  ],
}
const details = { label: '连接 1', environment: 'Dev', serverVersion: 'v1.30.1', clientVersion: 'v1.30.0' }

describe('Kubernetes 目标', () => {
  afterEach(() => { useKubeSession.setState({ targets: [] }) })

  it('支持从 Kubernetes 1.20 起的次版本、精确版本和 stable，不以 1.30 为上限', () => {
    for (let minor = 20; minor <= 35; minor++) expect(validVersion(`1.${minor}`)).toBe(true)
    for (const value of ['stable', ' v1.23.17 ', '1.20.0', 'v1.30', '1.100.999']) expect(validVersion(value), value).toBe(true)
    for (const value of [
      '', 'v1.19.16', '1.9', '1.019', '1.020', '1.20.01', '1.20.1000', '1.1000', 'v2.23.17', 'latest',
      '1.23.', '1.23.17+local', '1.23.17-alpha.1', '1.23/../', 'https://example.test', '1.23\nstable',
    ]) expect(validVersion(value), value).toBe(false)
  })

  it('版本列表晚于下载完成时保留新条目，同版本以新下载的路径和大小为准', () => {
    const cached = { version: 'v1.20.15', executable: 'D:/cache/old.exe', size: 1024 }
    const installed = { version: 'v1.23.17', executable: 'D:/cache/new.exe', size: 2048 }
    const replaced = { ...cached, executable: 'D:/cache/replaced.exe', size: 4096 }
    const recent = mergeVersions([installed])
    expect(mergeVersions(recent, [cached])).toEqual([installed, cached])
    expect(mergeVersions(mergeVersions([replaced], recent), [cached, installed])).toEqual([replaced, installed])
  })

  it('探测仅补全空路径，不覆盖用户选择或项目中已有的路径', () => {
    const detected = { executable: 'D:/tools/kubectl.exe', config: 'D:/home/.kube/config' }
    expect(resolvePaths({ executable: ' ', config: '' }, detected)).toEqual(detected)
    expect(resolvePaths({ executable: ' D:/Program Files/kubectl.exe ', config: '' }, detected))
      .toEqual({ ...detected, executable: 'D:/Program Files/kubectl.exe' })
    expect(resolvePaths({ executable: '', config: 'D:/team/config' }, detected)).toEqual({ ...detected, config: 'D:/team/config' })
    expect(resolvePaths({ executable: '', config: '' })).toEqual({ executable: '', config: '' })
  })

  it('只恢复当前连接包含的上下文，不将过期命名空间带到另一个集群', () => {
    const saved = { context: 'staging', namespace: 'api-v2' }
    expect(initialScope(connection, saved)).toEqual(saved)
    expect(initialScope(connection, { ...saved, context: 'removed' })).toBeUndefined()
    expect(initialScope(connection, { ...saved, context: '' })).toEqual({ context: 'dev', namespace: 'apps' })
    expect(initialScope(connection, { context: 'dev', namespace: '--all' })).toEqual({ context: 'dev', namespace: 'apps' })
    expect(scopeFor(connection.contexts[1])).toEqual({ context: 'staging', namespace: 'default' })
    expect(initialScope({ ...connection, current: '' })).toBeUndefined()
    expect(initialScope({ ...connection, current: 'removed' })).toBeUndefined()
  })

  it('空会话、未选目标、未知上下文及非法命名空间均不可发布', () => {
    const scope = scopeFor(connection.contexts[0])
    expect(publishTarget(connection, undefined, details)).toBeNull()
    expect(publishTarget({ ...connection, session: '' }, scope, details)).toBeNull()
    expect(publishTarget(connection, { ...scope, context: 'removed' }, details)).toBeNull()
    expect(publishTarget(connection, { ...scope, namespace: 'a/b' }, details)).toBeNull()
    expect(publishTarget(connection, scope, { ...details, label: connection.executable })).toBeNull()
    expect(useKubeSession.getState().targets).toEqual([])
  })

  it('MCP 按会话更新目标，旧项目的清理不影响新项目', () => {
    publishTarget(connection, scopeFor(connection.contexts[0]), details)
    expect(useKubeSession.getState().targets[0]).toMatchObject({ session: 'verified', context: 'dev', namespace: 'apps' })
    publishTarget(connection, { context: 'staging', namespace: 'app' }, details)
    expect(useKubeSession.getState().targets).toEqual([
      { session: 'verified', context: 'staging', cluster: 'cloud', namespace: 'app', ...details },
    ])
    publishTarget({ ...connection, session: 'next' }, scopeFor(connection.contexts[1]), { ...details, label: '连接 2' })
    expect(useKubeSession.getState().targets).toHaveLength(2)
    clearTarget(connection.session)
    expect(useKubeSession.getState().targets.map(item => item.session)).toEqual(['next'])
    clearTarget('next')
    expect(useKubeSession.getState().targets).toEqual([])
  })

  it('从命名空间表格和 -o name 提取候选，排除表头、空行和无效名称', () => {
    expect(namespaceNames('NAME     STATUS    AGE\r\napp-2    Active    2d\r\ndefault  Active    1d\r\n')).toEqual(['app-2', 'default'])
    expect(namespaceNames('namespace/app\nnamespace/app\nnamespace/kube-system\nBAD\na.b\n')).toEqual(['app', 'kube-system'])
    expect(namespaceNames('No resources found')).toEqual([])
  })
})

describe('kubectl 命令', () => {
  it('参数提示识别带前缀和省略前缀的命令', () => {
    expect(commandHint('kubectl  logs api')).toContain('--tail=200')
    expect(commandHint('rollout status')).toContain('--watch=false')
    expect(commandHint('kubectl rollout restart')).toContain('restart deployment/')
    expect(commandHint('scale deploy/api')).toContain('--replicas=')
  })

  it('支持所有资源快捷查询、常见别名、可选前缀及指定资源详情', () => {
    for (const [type, , aliases] of resources) {
      for (const kind of [type, ...aliases.split(' ')]) {
        expect(parseCommand(`get ${kind}`)).toEqual({ command: `get ${type}` })
        expect(parseCommand(`  kubectl  get ${kind} api-0 -o wide `)).toEqual({ command: `get ${type} api-0 -o wide` })
        expect(parseCommand(`get ${kind}/api-0 -o name`)).toEqual({ command: `get ${type} api-0 -o name` })
        expect(parseCommand(`describe ${kind}/api-0`)).toEqual({ command: `describe ${type} api-0` })
      }
    }
    expect(parseCommand('describe po api-0')).toEqual({ command: 'describe pods api-0' })
  })

  it('允许有界日志选项和单次部署状态查询，区分需要确认的两类变更', () => {
    const command = 'logs api-0 --tail=200 -c server --previous --timestamps'
    expect(parseCommand(`kubectl ${command}`)).toEqual({ command })
    expect(parseCommand('logs api')).toEqual({ command: 'logs api' })
    expect(parseCommand('rollout status deploy/api --watch=false')).toEqual({ command: 'rollout status deployment/api --watch=false' })
    expect(parseCommand('kubectl rollout restart deploy/api')).toEqual({
      command: 'rollout restart deployment/api', change: { action: 'restart', name: 'api' },
    })
    expect(parseCommand('scale deployment/api --replicas=0')).toEqual({
      command: 'scale deployment/api --replicas=0', change: { action: 'scale', name: 'api', replicas: '0' },
    })
  })

  it('校验资源名称、命名空间和数量边界', () => {
    const label = 'a'.repeat(63)
    expect(validNamespace(label)).toBe(true)
    expect(validNamespace(`${label}0`)).toBe(false)
    expect(validNamespace('app.dev')).toBe(false)
    expect(validName('app.dev')).toBe(true)
    expect(validName(`api.${label}0`)).toBe(false)
    expect(validName([label, label, label, label].join('.'))).toBe(false)
    expect(validCount('2147483647')).toBe(true)
    expect(validCount('2147483648')).toBe(false)
  })

  it('拒绝越权资源、配置覆写、拼接命令、无界跟踪及参数混用', () => {
    for (const input of [
      '', 'kubectl', 'get secrets', 'exec api -- sh', 'config use-context prod', 'delete pod app', 'get pods -A',
      'get pods --context other', 'get po -n prod', 'kubectl --kubeconfig=other get po', 'get pods; id', 'get po | tee out',
      'get pods\nget nodes', 'get pods\0', 'get pods -o json', 'get pods -o wide -o name', 'get pod a b', 'get po/',
      'describe services', 'describe pod/name/other', 'describe pod/api -o wide', 'get po app.-dev', 'get pods ' + ' '.repeat(1024),
      'logs', 'logs api -f', 'logs api --tail=-1', 'logs api --tail=1 --tail=2', 'logs api -c name.name', 'logs api -c',
      'logs api --previous --previous', 'logs api --tail=2147483648', 'rollout status deployment/api',
      'rollout status deploy/app --watch=true', 'rollout restart pod/api', 'rollout restart deployment/app --force',
      'scale deployment/api --replicas=-1', 'scale deploy/api --replicas=2.5', 'scale deploy/api --replicas=1 --replicas=5',
    ]) expect(() => parseCommand(input), input).toThrow()
  })
})

it('结果搜索忽略大小写，按行匹配字面量，清空查询后复制原文', () => {
  const text = 'NAME\tREADY\r\napi.0\t1/1\r\napi-2\t1/1\r\n'
  expect(filterLines(text, ' API. ')).toBe('api.0\t1/1')
  expect(filterLines(text, '1/1')).toBe('api.0\t1/1\napi-2\t1/1')
  expect(filterLines(text, '.*')).toBe('')
  expect(filterLines(text, ' ')).toBe(text)
})
