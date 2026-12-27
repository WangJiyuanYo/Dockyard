import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const execute = promisify(execFile)
export async function measureIdle(verify) {
  const processUnderTest = spawn(resolve('qa-output/dockyard-qa.exe'), [], { windowsHide: true })
  const finished = once(processUnderTest, 'exit')
  try {
    await delay(7500)
    if (processUnderTest.exitCode !== null) throw new Error('请先关闭其他测试实例')
    await verify?.(processUnderTest.pid)
    const result = await execute('pwsh.exe',
      ['-NoProfile', '-File', 'scripts/idle.ps1', '-ApplicationId', String(processUnderTest.pid)], { windowsHide: true })
    await verify?.(processUnderTest.pid)
    await execute('pwsh.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${processUnderTest.pid}).CloseMainWindow()`], { windowsHide: true })
    await Promise.race([finished, delay(5000, null, { ref: false })])
    return JSON.parse(result.stdout)
  } finally {
    if (processUnderTest.exitCode === null) processUnderTest.kill()
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await measureIdle(), null, 2))
}
