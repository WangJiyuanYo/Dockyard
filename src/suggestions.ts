import type { Inspection } from './model'
import type { Script } from './runner/model'

export function suggestions(projectId: string, info?: Inspection): Script[] {
  if (!info) return []
  const { stack, scripts } = info
  const manager = stack.includes('pnpm') ? 'pnpm' : stack.includes('Yarn') ? 'yarn' : 'npm'
  const commands: Script[] = []
  const add = (group: string, command: string, name = command) => commands.push({
    id: `suggested:${command}`, name, command, group, projectId, shell: 'cmd', cwd: '', favorite: false,
  })
  for (const script of scripts) {
    if (/^(?!-)[\w:.-]{1,128}$/.test(script)) add('package.json', `${manager} run ${script}`, `${manager} · ${script}`)
  }
  for (const [label, presets] of Object.entries({
    Cargo: ['cargo build', 'cargo test', 'cargo run'],
    Maven: ['mvn package', 'mvn test'],
    Gradle: ['gradle build', 'gradle test'],
    Python: ['python -m pytest'],
    Go: ['go build ./...', 'go test ./...'],
  })) if (stack.includes(label)) for (const preset of presets) add(label, preset)
  return commands
}
