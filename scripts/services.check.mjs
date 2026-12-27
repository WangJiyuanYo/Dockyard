import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from 'react-dom/client'
      import { mockIPC } from '@tauri-apps/api/mocks'
      import './src/base.css'
      import './src/pages.css'
      import { newProject } from './src/model'
      import { editProject, navigate, set, update, useStore } from './src/store'
      import Services from './src/services'
      import Ports from './src/ports'
      import Runner from './src/runner'

      const steps = ['api', 'web'].map((scriptId, index) => ({ scriptId, port: 8100 + index, wait: 'port', timeout: 30 }))
      const plan = { id: 'plan', name: '联调', steps }
      const project = { ...newProject({ name: 'App', path: 'D:/app', stack: [] }), id: 'alpha', servicePlans: [plan] }
      const scripts = steps.map(step => ({
        projectId: project.id, name: step.scriptId, id: step.scriptId, shell: 'cmd',
        group: '', favorite: false, cwd: '', command: 'echo ' + step.scriptId
      }))
      const fixture = window.fixture = {
        tasks: [], stops: [], consent: false, creation: '100', starts: 0, kills: [], reads: 0,
        external: [
          { address: '127.0.0.1', protocol: 'TCP', port: 8080, process: 'java.exe', pid: 5100, identity: { created: '134112255011234567', taskId: null } },
          { address: '::1', protocol: 'TCP', port: 8080, process: 'System', pid: 4, identity: null },
        ],
      }
      mockIPC(async (name, args) => {
        if (name === 'start_services') {
          fixture.starts++
          const emit = index => {
            const task = { id: 'task-' + index, pid: 1234 + index, started: Date.now(), status: 'running', processes: 1, ended: null, code: null }
            fixture.tasks.push(task)
            args.channel.onmessage({ index, task })
          }
          emit(0)
          await new Promise(resolve => { fixture.ready = resolve })
          emit(1)
          return
        }
        if (name === 'runner_list') return structuredClone(fixture.tasks)
        if (name === 'runner_output') return {
          first: 1, pending: [], more: false, lines: args.after ? [] : [
            { seq: 1, time: Date.now(), channel: 'stdout', text: 'log for ' + args.id }
          ],
        }
        if (name === 'confirm_action') {
          fixture.question = args.message
          return fixture.consent
        }
        if (name === 'runner_stop') {
          fixture.stops.push(args.id)
          Object.assign(fixture.tasks.find(task => task.id === args.id), { status: 'stopped', ended: Date.now() })
          return
        }
        if (name === 'list_ports') {
          fixture.reads++
          return fixture.tasks.filter(task => task.status === 'running').map(task => ({
            address: '127.0.0.1', protocol: 'TCP', port: task.pid - 1234 + 8100,
            process: 'mock-service.exe', pid: task.pid, identity: { created: fixture.creation, taskId: task.id },
          })).concat(fixture.external)
        }
        if (name === 'terminate_port_process') {
          fixture.kills.push(args)
          if (fixture.kills.length === 1) return false
          if (fixture.kills.length === 2) throw new Error('进程身份已变化')
          fixture.external = fixture.external.filter(row => row.pid !== args.target.pid)
          return true
        }
        throw new Error('unexpected IPC ' + name)
      })
      window.addEventListener('dockyard-notice', event => { fixture.notice = event.detail })
      update({ projects: [project], current: project.id, runner: { scripts, history: [] } })
      const change = transform => update(data => ({ runner: transform(data.runner) }))
      function TestApp() {
        const { page, data, panel, runRequest, highlight } = useStore()
        const current = data.projects[0]
        const context = { projectId: current.id, env: current.env, name: current.name, path: current.path,
          scripts: [], vars: {}, branch: '', commit: '' }
        return <>
          <button onClick={() => editProject({ env: 'Production' })}>切换环境</button>
          <button onClick={() => { navigate('services'); set({ panel: null }) }}>返回编排</button>
          <section style={{height: 480}}>
            {page === 'ports'
              ? <Ports project={current} initialQuery={highlight} onHttp={() => {}} />
              : <Services project={current} context={context} focus="" />}
          </section>
          <section style={{height: 290}} hidden={!panel}>
            <Runner data={data.runner} update={change} context={context} active={!!panel} openRequest={runRequest} />
          </section>
        </>
      }
      createRoot(document.querySelector('main')).render(<TestApp />)
    `,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  conditions: ['style'],
  loader: { '.woff2': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' },
  bundle: true,
  outfile: 'services.js',
  write: false,
})

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1040, height: 840 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('https://dockyard.test/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('https://dockyard.test/')
  await page.evaluate(() => { window.isTauri = true })
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text })
  const button = name => page.getByRole('button', { name, exact: true })
  const stops = () => page.evaluate(() => window.fixture.stops)
  await button('启动服务组').click()
  await page.getByText('等待第 1 步就绪…').waitFor()
  assert(await page.getByTitle('编辑服务组').isDisabled())
  await button('切换环境').click()
  await page.getByText(/本次服务仍使用启动时的 Local 环境/).waitFor()
  await page.evaluate(() => window.fixture.ready())
  await button('停止整组').waitFor()
  assert.equal(await page.evaluate(() => window.fixture.starts), 1)
  await page.locator('.sv-step').last().getByText(/运行中.*日志/).click()
  await page.getByText('log for task-1').waitFor()
  await button('返回编排').click()
  await button('停止整组').click()
  await page.waitForFunction(() => window.fixture.question?.includes('2 个任务'))
  assert.deepEqual(await stops(), [])
  await page.getByTitle('检查端口 8100 占用').click()
  const release = page.getByTestId('ports-release')
  await release.waitFor()
  assert.equal(await release.count(), 1)
  await page.evaluate(() => { Object.assign(window.fixture, { consent: true, creation: '200' }) })
  await release.click()
  await page.waitForFunction(() => window.fixture.notice?.includes('已变化'))
  assert.deepEqual(await stops(), [])
  await release.click()
  await release.waitFor({ state: 'detached' })
  assert.deepEqual(await stops(), ['task-0'])
  await page.getByTestId('ports-search').fill('8080')
  const kill = page.getByTestId('ports-kill')
  assert.equal(await kill.count(), 1)
  assert.equal(await release.count(), 0)
  const reads = await page.evaluate(() => window.fixture.reads)
  await kill.click()
  await page.waitForFunction(before => window.fixture.reads > before, reads)
  assert.equal(await kill.count(), 1)
  await kill.click()
  await page.waitForFunction(before => window.fixture.reads === before + 2 && window.fixture.notice === '进程身份已变化', reads)
  await kill.click()
  await page.waitForFunction(() => window.fixture.notice === '已结束 java.exe · PID 5100，TCP 8080 仍有占用')
  assert.equal(await kill.count(), 0)
  assert.equal(await page.getByTestId('ports-occupancy').getAttribute('data-occupied'), 'true')
  assert.deepEqual(await page.evaluate(() => window.fixture.kills), Array(3).fill({
    target: { address: '127.0.0.1', protocol: 'TCP', port: 8080, process: 'java.exe', pid: 5100, created: '134112255011234567' },
  }))
  assert.deepEqual(await stops(), ['task-0'])
  await button('返回编排').click()
  await page.locator('.sv-step').first().getByText(/已停止.*日志/).waitFor()
  await button('停止整组').click()
  await button('启动服务组').waitFor()
  assert.deepEqual(await stops(), ['task-0', 'task-1'])
  assert.deepEqual(errors, [])
  console.log('服务分步就绪、切换环境、单步日志、端口易主保护、外部进程取消与终止、剩余占用和整组停止通过')
} finally {
  await browser.close()
}
