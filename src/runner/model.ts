export type Shell = 'powershell' | 'cmd'
export type Status = 'ok' | 'failed' | 'running' | 'stopped'

export type Script = {
  id: string
  projectId: string
  name: string
  command: string
  shell: Shell
  cwd: string
  group: string
  favorite: boolean
}

export type Run = {
  id: string
  planId?: string
  scriptId?: string
  stepIndex?: number
  batchId?: string
  projectId: string
  name: string
  status: Status
  started: number
  ended: number | null
  code: number | null
  shell: Shell
  command: string
  cwd: string
  environment: string
}

export type Context = {
  projectId: string
  name: string
  path: string
  branch: string
  commit: string
  env: string
  vars: Record<string, string>
  scripts: string[]
  suggestions?: Script[]
}

export type Task = Pick<Run, 'id' | 'status' | 'started' | 'ended' | 'code'> & {
  pid: number
  processes: number
  stopping: boolean
}

export type RunnerData = {
  scripts: Script[]
  history: Run[]
}

export const emptyRunner: RunnerData = { scripts: [], history: [] }
export const statusText: Record<Status, string> = {
  ok: '成功', failed: '失败', running: '运行中', stopped: '已停止',
}

export function duration(ms: number) {
  const seconds = Math.max(0, ms) / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`
  return `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`
}

export function visibleScripts(data: RunnerData, projectId: string) {
  return data.scripts.filter(script => script.projectId === projectId || script.projectId === '*')
    .sort((left, right) => Number(right.favorite) - Number(left.favorite))
}

function displayName(value: string) {
  if (/[:=\\/@?&]|bearer\s|passw(or)?d|secret|token|api[_-]?key|[a-zA-Z0-9_-]{24,}/i.test(value)) return '自定义脚本'
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 48) || '临时命令'
}

export function runEntries(data: RunnerData, projectId: string): { id: string, name: string, detail: string }[] {
  return visibleScripts(data, projectId).map(script => ({
    id: script.id,
    name: displayName(script.name),
    detail: `${script.projectId === '*' ? '全局' : '项目'} · ${script.shell === 'cmd' ? 'CMD' : 'PowerShell'}`,
  }))
}

export function runHistory(data: RunnerData, projectId: string): { id: string, name: string, status: Status, summary: string }[] {
  return data.history.filter(run => run.projectId === projectId)
    .sort((left, right) => right.started - left.started)
    .map(run => ({
      id: run.id, name: displayName(run.name), status: run.status,
      summary: [
        statusText[run.status],
        run.ended == null ? '' : duration(run.ended - run.started),
        run.code == null ? '' : `退出码 ${run.code}`,
      ].filter(Boolean).join(' · '),
    }))
}

const aliases: Record<string, string> = {
  'project.name': 'projectName', 'project.path': 'projectPath', 'project.id': 'projectId',
  project: 'projectName', path: 'projectPath', workspaceFolder: 'projectPath',
  'git.branch': 'branch', 'git.commit': 'commit', environment: 'env', 'env.name': 'env',
}
const tokens = /\{\{\s*([^{}]+?)\s*\}\}|(?<!`)\$\{(project\.(?:name|path)|git\.(?:branch|commit)|env\.[A-Za-z_]\w*)\}/g
const reservedNames = new Set([...Object.keys(aliases), ...Object.values(aliases), ...Object.getOwnPropertyNames(Object.prototype)])
const safeValue = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/
const valueHelp = '需为 1–128 位字母、数字、下划线、点或短横线，不能以点或短横线开头'

type Parameter = { name: string, fallback?: string, value: string, error: string }

export function inspectTemplate(command: string, vars: Context['vars'], values: Record<string, string> = {}) {
  const fields = new Map<string, Parameter>()
  const names = new Set<string>()
  const customNames = new Set(Object.keys(vars).map(name => name.toLowerCase()))
  let problem = ''
  for (const [, key] of command.matchAll(tokens)) {
    if (!key) continue
    const name = key.split('=', 1)[0]
    const fallback = key === name ? undefined : key.slice(name.length + 1)
    if (reservedNames.has(name) || Object.hasOwn(vars, name) || !/^[A-Za-z_]\w{0,47}$/.test(name)) {
      if (fallback !== undefined) problem ||= '参数名无效或与已有变量重名，请使用 1–48 位英文标识符'
      continue
    }
    const field = fields.get(name) ?? { name, value: '', error: '' }
    if (customNames.has(`param_${name.toLowerCase()}`)) problem ||= `参数 ${name} 与注入变量重名，请更换参数名`
    if (!fields.has(name) && names.has(name.toLowerCase())) problem ||= '参数名不能仅大小写不同'
    names.add(name.toLowerCase())
    if (fallback !== undefined) {
      if (!safeValue.test(fallback)) problem ||= `参数 ${name} 的默认值${valueHelp}`
      if (field.fallback !== undefined && field.fallback !== fallback) problem ||= `参数 ${name} 的默认值冲突`
      field.fallback = fallback
    }
    fields.set(name, field)
  }
  for (const field of fields.values()) {
    field.value = Object.hasOwn(values, field.name) ? values[field.name] : field.fallback ?? ''
    if (!field.value) field.error = `请填写参数 ${field.name}`
    else if (!safeValue.test(field.value)) field.error = `参数 ${field.name} ${valueHelp}`
  }
  const preview = command.replace(tokens, (raw, key?: string) => {
    const field = key && fields.get(key.split('=', 1)[0])
    return field && !field.error && !problem ? field.value : raw
  })
  return { fields, preview, problem }
}

export function prepare(script: Script, context: Context, values: Record<string, string> = {}) {
  const shell = script.shell
  const input = script.cwd.trim().replace(/\{\{\s*(?:project\.path|projectPath|path|workspaceFolder)\s*\}\}|\$\{project\.path\}/g, () => context.path)
  const cwd = !input ? context.path : /^[a-z]:[\\/]/i.test(input) ? input
    : context.path && !/^[\\/]|^[a-z]:/i.test(input) ? `${context.path.replace(/[\\/]$/, '')}\\${input}` : ''
  if (!cwd) throw new Error('请选择项目或填写本机绝对工作目录')
  const params = inspectTemplate(script.command, context.vars, values)
  if (params.problem) throw new Error(params.problem)
  const fields: Record<string, string> = {
    projectPath: context.path, projectName: context.name, projectId: context.projectId, branch: context.branch,
    commit: context.commit, env: context.env,
  }
  const variables: Record<string, string> = {}
  function reference(variable: string, value: string) {
    variables[variable] = value
    return shell === 'cmd' ? `%${variable}%` : '${env:' + variable + '}'
  }
  const command = script.command.replace(tokens, (_, braces: string, dollar: string) => {
    const key = braces ?? dollar
    const param = braces && params.fields.get(braces.split('=', 1)[0])
    if (param) {
      if (param.error) throw new Error(param.error)
      return reference(`DOCKYARD_VAR_PARAM_${param.name}`, param.value)
    }
    const name = Object.hasOwn(aliases, key) ? aliases[key] : key.replace(/^(?:env|vars?|variable)[.:]/, '')
    const custom = !Object.hasOwn(aliases, key) && (!Object.hasOwn(fields, name) || /^(?:env|vars?|variable)[.:]/.test(key))
    const target = custom ? context.vars : fields
    if (!/^\w+$/.test(name) || !Object.hasOwn(target, name)) throw new Error(`变量不存在或名称不合法 · ${key}`)
    const value = target[name]
    if (shell === 'cmd' && /[&|!%<>^"()\r\n]/.test(value)) throw new Error(`变量 ${key} 包含 CMD 元字符，请使用 PowerShell`)
    return reference(`DOCKYARD_${custom ? 'VAR_' : ''}${name}`, value)
  }).replace(/\r\n/g, '\n')
  return { command, cwd, shell, variables, environment: context.env }
}

export function reconcile(data: RunnerData, tasks: Task[], observed: Set<string>): RunnerData {
  const byId = new Map(tasks.map(task => [task.id, task]))
  let changed = false
  const history = data.history.map(run => {
    if (run.status !== 'running' || !observed.has(run.id)) return run
    const task = byId.get(run.id)
    if (task?.status === 'running') return run
    changed = true
    return {
      ...run, status: task?.status ?? ('stopped' as const),
      ended: task?.ended ?? null, code: task?.code ?? null,
    }
  })
  return changed ? { ...data, history } : data
}

export function sensitive(text: string, vars: Record<string, string>, template = false) {
  const literal = template ? text.replace(/\{\{\s*[\w.:]+\s*\}\}|(?<!`)\$\{(?:env|project|git)\.\w+\}/g, '\0') : text
  if (Object.values(vars).some(value => value && literal.includes(value))) return true
  const plain = literal.replace(/(?:authorization|bearer|basic|token|passw(?:ord|d)|secret|api[-_]?key|cookie)["']?[\s:=]+["']?(?:bearer\s+)?\0(?=["'\s]|$)/gi, '')
  return /(?:token|passw(?:ord|d)|secret|api[-_]?key|access[-_]?key|authorization|cookie|密码|密钥|口令)["']?[\s:=]+\S|(?:bearer|basic)\s+\S|:\/\/[^/\s]+@|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{6,}|eyJ[\w-]+\.[\w-]+\.|-----BEGIN .*PRIVATE KEY/i.test(plain)
}

export function protectHistory(run: Run, vars: Record<string, string>): Run {
  const hideName = run.name !== '临时命令' && sensitive(run.name, vars)
  const hidePath = sensitive(run.cwd, vars)
  const hideCommand = hidePath || sensitive(run.command, vars, true)
  if (!hideName && !hideCommand) return run
  return { ...run, name: hideName ? '临时命令' : run.name, cwd: hidePath ? '' : run.cwd, command: hideCommand ? '' : run.command }
}

export function appendRun(data: RunnerData, run: Run, vars: Record<string, string> = {}): RunnerData {
  let completed = run.status === 'running' ? 0 : 1
  return {
    ...data,
    history: [protectHistory(run, vars), ...data.history.filter(item => item.id !== run.id && (
      item.status === 'running' || ++completed <= 500
    ))],
  }
}
