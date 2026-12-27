export const passwordAuth = 'password'

export type Server = {
  id: string
  name: string
  host: string
  port: number
  user: string
  auth: typeof passwordAuth | 'key' | 'inline'
  keyPath: string
  credentialId?: string
}
export type CredentialAccess = { projectId: string | null; environment: string; serverId: string; reuse?: string }
export type SavedSsh = { selected: string; servers: Server[] }
export type Draft = Omit<Server, 'port' | 'credentialId'> & { port: string }
export type JavaProcess = {
  pid: number; name: string; path: string; cwd: string; executable: string; ports: number[]
}
export type Container = {
  id: string; name: string; image: string; state: string; status: string; ports: string
  networks: string; project: string; service: string
}
export type Inventory = {
  java: JavaProcess[]; docker: Container[]; dockerVersion: string; warnings: string[]
}
export type InventorySnapshot = { data: Inventory; collectedAt: number }
export type SshStatus = { live: boolean; snapshot?: InventorySnapshot }

export function isAuth(value: string): value is Server['auth'] {
  return value === passwordAuth || value === 'key' || value === 'inline'
}

export const privateKeyHeader = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|PuTTY-User-Key-File-/i

export function validateInlineKey(content: string) {
  if (content.length > 128 * 1024 || new TextEncoder().encode(content).length > 128 * 1024) {
    throw new Error('私钥内容不能超过 128 KiB。')
  }
  const text = content.trim()
  if (!text) throw new Error('请粘贴 SSH 私钥。')
  if (/^(ssh-|ecdsa-|sk-|-----BEGIN .*PUBLIC KEY)/.test(text)) {
    throw new Error('这是公钥，请改用对应的私钥。')
  }
  const [header, ...lines] = text.split(/\r?\n/)
  const kind = /^-----BEGIN ((?:(?:OPENSSH|RSA|EC|ENCRYPTED) )?PRIVATE KEY)-----$/.exec(header)?.[1]
  if (!kind || lines.pop() !== `-----END ${kind}-----` || text.includes('\0')
    || lines.some(line => line.includes('-----')) || !lines.some(line => line.trim())) {
    throw new Error('请粘贴一份完整的 OpenSSH 或 PEM 私钥，包含 BEGIN 和 END 行。')
  }
}

export function draftFor(server?: Server): Draft {
  return server ? {
    id: server.id, name: server.name, host: server.host, port: String(server.port),
    user: server.user, auth: server.auth, keyPath: server.keyPath,
  } : {
    id: '', name: '', host: '', port: '22', user: '', auth: passwordAuth, keyPath: '',
  }
}

export function savedCredential(servers: Server[], draft: Draft) {
  const saved = servers.find(item => item.id === draft.id)
  if (saved && draft.host === saved.host && Number(draft.port) === saved.port && draft.user === saved.user
    && draft.auth === saved.auth && draft.keyPath === saved.keyPath) return saved.credentialId
}

export function endpoint({ host, port }: Pick<Server, 'host' | 'port'>) {
  return `${host.includes(':') ? `[${host}]` : host}:${port}`
}

export function destination(draft: Draft) {
  const host = draft.host.trim().replace(/^\[([^\]]+:[^\]]+)\]$/, '$1')
  if (!host || /[\s/\\@?#\[\]]/.test(host) || host.split(':').length === 2) {
    throw new Error('请填写主机名或 IP 地址，端口请单独填写。')
  }
  const port = Number(draft.port)
  if (!/^\d+$/.test(draft.port) || port < 1 || port > 65535) throw new Error('请输入 1 到 65535 之间的端口号。')
  return { host, port }
}

export function serverFor(draft: Draft): Server {
  const { host, port } = destination(draft)
  const { id, auth } = draft
  const user = draft.user.trim()
  const name = draft.name.trim() || `${user}@${endpoint({ host, port })}`
  const keyPath = auth === 'key' ? draft.keyPath.trim() : ''
  if (!user || /\s/.test(user)) throw new Error('请填写 SSH 登录用户名。')
  if (auth === 'key' && !keyPath) throw new Error('请选择本机私钥文件。')
  if ([name, host, user, keyPath].some(text => privateKeyHeader.test(text) || /[\r\n\0]/.test(text))) {
    throw new Error('此处不接受多行文本。要输入私钥正文，请在认证方式中选择「粘贴私钥」。')
  }
  if (keyPath && !/^(?:[a-z]:[\\/]|\/(?!\/)).+/i.test(keyPath)) {
    throw new Error('请通过浏览选择本机私钥文件，或填写完整的绝对路径。')
  }
  return { id, name, host, port, user, auth, keyPath }
}

export function restore(saved?: SavedSsh): SavedSsh {
  const servers: Server[] = []
  if (Array.isArray(saved?.servers)) {
    for (const item of saved.servers) {
      if (!item || typeof item.id !== 'string' || !item.id || servers.some(server => server.id === item.id)) continue
      if (!isAuth(item.auth)) continue
      try {
        const server = serverFor(draftFor(item))
        if (typeof item.credentialId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.credentialId)) {
          server.credentialId = item.credentialId
        }
        servers.push(server)
      } catch { continue }
    }
  }
  const selected = servers.find(item => item.id === saved?.selected) ?? servers[0]
  return { servers, selected: selected?.id ?? '' }
}

export function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
}
