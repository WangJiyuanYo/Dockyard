import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const output = resolve(process.argv[2] ?? 'output')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const root = `https://github.com/WangJiyuanYo/Dockyard/releases/download/v${version}`
const { DOCKYARD_NSIS_SIGNING_KEY, DOCKYARD_PORTABLE_SIGNING_KEY, ...env } = process.env
if (!DOCKYARD_NSIS_SIGNING_KEY || !DOCKYARD_PORTABLE_SIGNING_KEY || DOCKYARD_NSIS_SIGNING_KEY === DOCKYARD_PORTABLE_SIGNING_KEY) {
  throw new Error('正式发布需要安装版与免安装版各自的签名密钥')
}

function sign(name, key) {
  const path = join(output, name)
  const result = spawnSync(process.execPath, [
    'node_modules/@tauri-apps/cli/tauri.js', 'signer', 'sign', '--app-version', version, path,
  ], {
    env: { ...env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' },
    stdio: 'ignore', timeout: 60000,
  })
  if (result.status !== 0) throw new Error(`未能签名 ${name}`)
  return { signature: readFileSync(`${path}.sig`, 'utf8').trim(), url: `${root}/${name}` }
}

let notes = ''
try {
  notes = readFileSync(join(output, 'notes.md'), 'utf8').trim()
    .replace(/^#+\s+/gm, '').replaceAll('**', '').replaceAll('`', '')
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
const manifest = {
  version, notes, pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': sign(`Dockyard_${version}_x64-setup.exe`, DOCKYARD_NSIS_SIGNING_KEY),
    'windows-x86_64-portable': sign(`Dockyard_${version}.exe`, DOCKYARD_PORTABLE_SIGNING_KEY),
  },
}
const text = `${JSON.stringify(manifest, null, 2)}\n`
if (Buffer.byteLength(text) > 24000) throw new Error('更新清单过大，请精简更新说明')
writeFileSync(join(output, 'latest.json'), text)
console.log(`已为 Dockyard ${version} 生成安装版与免安装版签名`)
