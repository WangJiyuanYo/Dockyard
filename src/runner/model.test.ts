import { describe, expect, it } from 'vitest'
import {
  appendRun, emptyRunner, inspectTemplate, prepare, reconcile, runEntries, runHistory, sensitive,
  type Context, type Run, type Script, type Task,
} from './model'

const context: Context = {
  projectId: 'a', path: 'D:\\my repo', name: '实验', branch: 'main', commit: 'abc',
  env: 'Test', vars: { TOKEN: 'secret value', BAD: 'ok & echo bad' }, scripts: [],
}
const script: Script = {
  id: 's', projectId: 'a', name: '打包', group: '构建', command: 'echo "{{env.TOKEN}}"',
  shell: 'powershell', cwd: '', favorite: false,
}
const run: Run = {
  id: 'r', projectId: 'a', name: '临时命令', started: 100, ended: null, status: 'running',
  code: null, shell: 'powershell', cwd: context.path, command: 'echo secret', environment: 'Test',
}

describe('运行中心', () => {
  it('按首次出现顺序合并参数和默认值，预览保留旧变量引用', () => {
    const command = 'echo {{ port }} {{host=dev-1.local}} {{port=8080}} {{project}} {{projectId}} {{env}} {{branch}} {{TOKEN}} {{var.BAD}} ${env.TOKEN} ${HOME}'
    const template = inspectTemplate(command, context.vars)
    expect([...template.fields.keys()]).toEqual(['port', 'host'])
    expect(template.preview).toBe('echo 8080 dev-1.local 8080 {{project}} {{projectId}} {{env}} {{branch}} {{TOKEN}} {{var.BAD}} ${env.TOKEN} ${HOME}')
    const request = prepare({ ...script, command }, context)
    expect(request.variables).toMatchObject({
      DOCKYARD_VAR_PARAM_port: '8080', DOCKYARD_VAR_PARAM_host: 'dev-1.local',
      DOCKYARD_VAR_TOKEN: context.vars.TOKEN, DOCKYARD_VAR_BAD: context.vars.BAD,
    })
    expect(request.command).toContain('${env:DOCKYARD_VAR_PARAM_port}')
    expect(request.command).not.toContain('8080')
  })

  it.each(['cmd', 'powershell'] as const)('%s 执行只传入已引用的安全参数，历史仅保留模板', shell => {
    const command = 'echo {{port=8080}} {{port}}'
    const request = prepare({ ...script, command, shell }, context, { port: '9051', unused: 'bad&' })
    const reference = shell === 'cmd' ? '%DOCKYARD_VAR_PARAM_port%' : '${env:DOCKYARD_VAR_PARAM_port}'
    expect(request.command).toBe(`echo ${reference} ${reference}`)
    expect(request.variables).toEqual({ DOCKYARD_VAR_PARAM_port: '9051' })
    expect(appendRun(emptyRunner, { ...run, command }, context.vars).history[0].command).toBe(command)
    for (const port of ['', '80 & whoami', 'x|dir', 'x;dir', 'x`n', 'x\n', 'x\r', 'abc\u200b', 'x"', "x'", 'x^', 'a b', '%PATH%', '$(pwd)', '../a', '-c', 'a'.repeat(129)]) {
      expect(() => prepare({ ...script, command, shell }, context, { port })).toThrow(/参数 port/)
    }
  })

  it('拒绝缺参、危险默认值、同名冲突和保留名覆盖', () => {
    for (const key of ['port', 'port=1&dir', 'port=', 'port=1}} {{port=2', 'path=abc', 'TOKEN=test', 'constructor=x', 'env.BAD=x', 'port=1}} {{PORT=1']) {
      expect(() => prepare({ ...script, command: `echo {{${key}}}` }, context, { unrelated: 'test' })).toThrow(/参数/)
    }
    expect(() => prepare({ ...script, command: 'echo {{port=1;bad}}' }, context, { port: '8080' })).toThrow(/默认值/)
    expect(() => prepare({ ...script, command: 'echo {{port=1}}' }, { ...context, vars: { PARAM_PORT: 'x' } })).toThrow(/重名/)
    for (const command of ['echo {{token=secret}}', 'echo {{key=opaque}}', 'tool --token abc {{port}}']) {
      expect(appendRun(emptyRunner, { ...run, command }, { OTHER: 'opaque' }).history[0].command).toBe('')
    }
  })

  it('只解析约定的美元别名，保留 PowerShell 变量、作用域和转义表达式', () => {
    const native = '${env:PATH} ${HOME} $(Get-Date) ${script:counter} `${env.TOKEN}'
    const command = '${project.name} ${project.path} ${git.branch} ${git.commit} ${env.name} ${env.TOKEN} ' + native
    const request = prepare({ ...script, cwd: '${project.path}\\app', command }, context)
    expect(request.cwd).toBe('D:\\my repo\\app')
    expect(request.command.endsWith(native)).toBe(true)
    expect(request.variables).toEqual({
      DOCKYARD_projectName: '实验', DOCKYARD_projectPath: context.path, DOCKYARD_branch: 'main',
      DOCKYARD_commit: 'abc', DOCKYARD_env: 'Test', DOCKYARD_VAR_TOKEN: 'secret value',
    })
    expect(() => prepare({ ...script, command: '${env.MISSING}' }, context)).toThrow()
  })

  it('敏感命令仅留元数据，普通命令和安全模板可重跑', () => {
    for (const command of ['echo secret value', 'tool --token=abc', 'Authorization: Bearer abc', 'pass' + 'word=abc', 'echo opaque']) {
      const vars = { ...context.vars, OTHER: 'opaque' }
      expect(sensitive(command, vars, true)).toBe(true)
      const entry = appendRun(emptyRunner, { ...run, command }, vars).history[0]
      expect(entry.command).toBe('')
      expect(entry.id).toBe(run.id)
    }
    for (const command of ['git status', 'tool --token "${env.TOKEN}"', script.command]) {
      expect(appendRun(emptyRunner, { ...run, command }, context.vars).history[0].command).toBe(command)
    }
  })

  it('首页只展示当前项目与全局脚本，收藏优先，不返回命令正文', () => {
    const scripts = [script, { ...script, projectId: 'b', id: 'other' }, { ...script, id: 'all', projectId: '*', favorite: true }]
    const items = runEntries({ scripts, history: [] }, 'a')
    expect(items.map(item => item.id)).toEqual(['all', 's'])
    expect(JSON.stringify(items)).not.toContain('TOKEN')
    expect(scripts[0].id).toBe('s')
  })

  it('快照按时间降序，不暴露路径、凭证与正文', () => {
    const items = runHistory({ ...emptyRunner, history: [
      run, { ...run, id: 'new', name: 'token=secret', started: 200 }, { ...run, projectId: 'b' },
    ] }, 'a')
    expect(items.map(item => item.id)).toEqual(['new', 'r'])
    expect(JSON.stringify(items)).not.toMatch(/secret|my repo|echo/)
  })

  it('只注入引用的变量，保留模板，按项目解析工作目录', () => {
    const request = prepare({ ...script, cwd: '{{project.path}}\\src' }, context)
    expect(request.cwd).toBe('D:\\my repo\\src')
    expect(request.command).toBe('echo "${env:DOCKYARD_VAR_TOKEN}"')
    expect(request.variables).toEqual({ DOCKYARD_VAR_TOKEN: 'secret value' })
    expect(script.command).toContain('{{env.TOKEN}}')
    expect(prepare({ ...script, shell: 'cmd', cwd: 'app', command: 'echo {{git.branch}}' }, context))
      .toMatchObject({ command: 'echo %DOCKYARD_branch%', cwd: 'D:\\my repo\\app' })
  })

  it('拒绝缺失变量、原型链字段、非本机目录和 CMD 元字符', () => {
    for (const key of ['missing', 'constructor', 'vars.__proto__', 'env.BAD']) {
      expect(() => prepare({ ...script, shell: 'cmd', command: `echo {{${key}}}` }, context)).toThrow()
    }
    expect(() => prepare({ ...script, cwd: '\\\\host\\share' }, context)).toThrow()
  })

  it('只归并轮询开始时已存在的运行，不误停刚启动的任务', () => {
    const previous = appendRun(emptyRunner, run)
    const data = appendRun(previous, { ...run, id: 'new' })
    const observed = new Set(['r'])
    const interrupted = reconcile(data, [], observed)
    expect(interrupted.history.map(item => item.status)).toEqual(['running', 'stopped'])
    expect(interrupted.history[1].ended).toBeNull()
    const task: Task = { ...run, pid: 99, processes: 1, stopping: false }
    expect(reconcile(data, [task], observed)).toBe(data)
    const finished = reconcile(data, [{ ...task, status: 'ok', code: 0, ended: 150 }], observed)
    expect(finished.history[1]).toMatchObject({ status: 'ok', code: 0, ended: 150 })
  })

  it('大量历史不会挤掉还在执行的任务', () => {
    let data = appendRun(emptyRunner, run)
    for (let index = 0; index < 600; index++) {
      data = appendRun(data, { ...run, id: String(index), status: 'ok' })
    }
    expect(data.history.find(item => item.id === 'r')?.status).toBe('running')
    expect(data.history.length).toBe(501)
  })
})
