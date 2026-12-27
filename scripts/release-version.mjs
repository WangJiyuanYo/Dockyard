import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const current = JSON.parse(readFileSync('package.json', 'utf8')).version
const next = process.argv[2] ?? current
if (process.argv.length > 3 || !versionPattern.test(current) || !versionPattern.test(next)) {
  throw new Error('使用 node scripts/release-version.mjs 检查版本，或在末尾填写新版本号，例如 0.10.1')
}

const manifests = [
  ['package.json', /^  "version": "([^"]+)"/m],
  ['package-lock.json', /^  "version": "([^"]+)"/m, /^      "name": "dockyard",\r?\n      "version": "([^"]+)"/m],
  ['src-tauri/tauri.conf.json', /^  "version": "([^"]+)"/m],
  ['src-tauri/Cargo.toml', /^\[package\]\r?\nname = "dockyard"\r?\nversion = "([^"]+)"/m],
  ['src-tauri/Cargo.lock', /^\[\[package\]\]\r?\nname = "dockyard"\r?\nversion = "([^"]+)"/m],
]

const changes = manifests.map(([name, ...patterns]) => {
  const path = resolve(name)
  let text = readFileSync(path, 'utf8')
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match?.[1] !== current) throw new Error(`${name} 的版本与 package.json 中的 ${current} 不一致`)
    text = text.replace(pattern, match[0].replace(current, next))
  }
  return { path, text }
})

if (next !== current) {
  for (const { path, text } of changes) writeFileSync(path, text)
}
console.log(next)
