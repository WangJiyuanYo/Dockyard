import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const execute = promisify(execFile)
export async function measureIdle(verify, { tray = false, seconds = 10 } = {}) {
  const executable = resolve('qa-output/dockyard-qa.exe')
  const processUnderTest = spawn(executable, tray ? ['--tray'] : [], { windowsHide: true })
  const finished = once(processUnderTest, 'exit')
  const pid = processUnderTest.pid
  try {
    await delay(seconds < 10 ? 2000 : 7500)
    if (processUnderTest.exitCode !== null) throw new Error('请先关闭其他测试实例')
    await verify?.(pid)
    const result = await execute('pwsh.exe',
      ['-NoProfile', '-File', 'scripts/idle.ps1', '-ApplicationId', String(pid), '-Seconds', String(seconds)], { windowsHide: true })
    const sample = JSON.parse(result.stdout)
    await verify?.(pid)
    if (tray) {
      assert.equal(sample.ProcessCount, 1, '命令行托盘模式不应启动 WebView2')
      await execute(executable, [], { timeout: 8000, windowsHide: true })
      await execute('pwsh.exe', ['-NoProfile', '-Command',
        `for ($try = 0; $try -lt 80; $try++) { if ((Get-Process -Id ${pid}).MainWindowHandle -ne 0) { exit 0 }; Start-Sleep -Milliseconds 100 }; exit 1`],
      { windowsHide: true })
      await delay(1600)
      await verify?.(pid, true)
    }
    await execute('pwsh.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).CloseMainWindow()`], { windowsHide: true })
    assert(await Promise.race([finished, delay(6000, null, { ref: false })]), '测量后关闭主窗口超时')
    return sample
  } finally {
    if (processUnderTest.exitCode === null) processUnderTest.kill()
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await measureIdle(), null, 2))
}
