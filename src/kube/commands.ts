import { resources, validNamespace } from './model'

export type Change = { action: 'restart' | 'scale'; name: string; replicas?: string }
export type Command = { command: string; change?: Change }

export function commandHint(input: string) {
  const [verb, action] = input.trim().replace(/^kubectl +/, '').split(/ +/)
  if (verb === 'get') return 'get 资源 [名称] [-o wide 或 -o name]'
  if (verb === 'describe') return 'describe 资源 名称'
  if (verb === 'logs') return 'logs POD [--tail=200] [-c 容器名] [--previous] [--timestamps]'
  if (verb === 'scale') return 'scale deployment/名称 --replicas=副本数'
  if (verb === 'rollout') return action === 'restart' ? 'rollout restart deployment/名称' : 'rollout status deployment/名称 --watch=false'
  return '支持 get、describe、logs、rollout 和 scale'
}

export function validName(name: string) {
  return name.length <= 253 && name.split('.').every(validNamespace)
}

export function validCount(value: string) {
  return /^\d+$/.test(value) && Number(value) <= 2147483647
}

function resource(value: string) {
  return resources.find(([kind, , aliases]) => kind === value || aliases.split(' ').includes(value))?.[0]
}

function query(verb: string, args: string[]) {
  let format = ''
  if (verb === 'get' && args.at(-2) === '-o') {
    const [, value] = args.splice(-2)
    if (value !== 'wide' && value !== 'name') throw new Error('输出格式仅支持 -o wide 或 -o name。')
    format = ` -o ${value}`
  }
  const [type, suffix, extra] = (args[0] ?? '').split('/')
  const kind = resource(type)
  if (!kind) throw new Error('请选择资源列表中的类型，例如 get pods 或 get svc。')
  const name = suffix ?? args[1]
  if (extra !== undefined || args.length > (suffix === undefined ? 2 : 1) || (name !== undefined && !validName(name))) {
    throw new Error('只可指定一个资源名称。上下文和命名空间请在上方切换。')
  }
  if (verb === 'describe' && !name) throw new Error('请指定资源名称，例如 describe pod api-0。')
  return `${verb} ${kind}${name ? ` ${name}` : ''}${format}`
}

function logs(args: string[]) {
  const pod = args.shift() ?? ''
  if (!validName(pod)) throw new Error('请指定 Pod 名称，例如 logs api-0 --tail=200。')
  const seen = new Set<string>()
  for (let index = 0; index < args.length; index++) {
    const option = args[index]
    const key = option.split('=')[0]
    if (seen.has(key)) throw new Error(`请勿重复指定 ${key}。`)
    seen.add(key)
    if (option === '-c' && validNamespace(args[++index] ?? '')) continue
    if (option.startsWith('--tail=') && validCount(option.slice(7))) continue
    if (option === '--previous' || option === '--timestamps') continue
    throw new Error('日志参数支持 --tail=行数、-c 容器名、--previous 和 --timestamps。')
  }
  return ['logs', pod, ...args].join(' ')
}

export function parseCommand(input: string): Command {
  if (input.length > 1024 || /[^\x20-\x7e]/.test(input)) throw new Error('请输入单行 ASCII 命令，长度不超过 1024 个字符。')
  const tokens = input.trim().split(/ +/)
  if (tokens[0] === 'kubectl') tokens.shift()
  const verb = tokens.shift()
  if (verb === 'get' || verb === 'describe') return { command: query(verb, tokens) }
  if (verb === 'logs') return { command: logs(tokens) }
  if (verb === 'rollout' || verb === 'scale') {
    const action = verb === 'scale' ? 'scale' : tokens.shift()
    const [type, name, extra] = (tokens.shift() ?? '').split('/')
    if (resource(type) !== 'deployments' || !name || !validName(name) || extra !== undefined) {
      throw new Error('请用 deployment/名称 指定部署。')
    }
    const target = `deployment/${name}`
    if (action === 'status' && tokens.length === 1 && tokens[0] === '--watch=false') {
      return { command: `rollout status ${target} --watch=false` }
    }
    if (action === 'restart' && !tokens.length) {
      return { command: `rollout restart ${target}`, change: { action, name } }
    }
    if (verb === 'scale') {
      const replicas = /^--replicas=(\d+)$/.exec(tokens[0])?.[1]
      if (!replicas || !validCount(replicas) || tokens.length !== 1) throw new Error('请用 --replicas=非负整数 指定目标副本数。')
      return { command: `scale ${target} --replicas=${replicas}`, change: { action: 'scale', name, replicas } }
    }
    throw new Error('仅支持 rollout status deployment/名称 --watch=false 或 rollout restart deployment/名称。')
  }
  throw new Error('仅支持 get、describe、logs、rollout 和 scale，可省略 kubectl 前缀。')
}
