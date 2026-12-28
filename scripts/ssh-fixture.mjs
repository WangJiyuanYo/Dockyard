import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'

const { Server, utils } = ssh2
const user = 'dockyard-qa'
const inventory = `DOCKYARD_INVENTORY_V1
J\t3648\torders-api.jar\t/srv/orders/orders-api.jar\t/srv/orders\t/opt/jdk-17/bin/java\t8080,8443
J\t3892\tcn.example.reports.Worker\t\t/srv/reports\t/opt/jdk-21/bin/java\t9081
J\t5100\tcache-sync.jar\t/opt/apps/cache/cache-sync.jar\t/opt/apps/cache\t/usr/bin/java\t
V\t"27.5.1"
D\t["e500c7e01e62","orders-db","postgres:16","running","Up 4 hours (healthy)","127.0.0.1:5432->5432/tcp","orders_default","orders","db"]
D\t["b843e942d118","orders-cache","redis:7.4","running","Up 4 hours","0.0.0.0:6379->6379/tcp","orders_default","orders","cache"]
D\t["2f336855ab33","gateway","nginx:1.27","exited","Exited (0) 12 minutes ago","","bridge","",""]
END
`

function hostKey() {
  const key = utils.generateKeyPairSync('ed25519')
  const bytes = utils.parseKey(key.public).getPublicSSH()
  const hash = createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '')
  return { key: key.private, fingerprint: `SHA256:${hash}` }
}

export async function withSshFixture(run, javaName = 'orders-api.jar') {
  const marker = randomUUID()
  const directory = join(tmpdir(), `dockyard-qa-ssh-${marker}`)
  const keyPath = join(directory, 'id_test')
  const script = (await readFile(new URL('../src-tauri/src/ssh/inventory/collect.sh', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
  const phrase = randomUUID()
  const identity = utils.generateKeyPairSync('ed25519', { cipher: 'aes256-ctr', passphrase: phrase })
  let publicKey = utils.parseKey(identity.public)
  const clients = new Set()
  const problems = []
  const state = {
    user, marker, keyPath, phrase, credential: randomUUID(), host: '127.0.0.1', port: 0,
    fingerprint: '', attempts: 0, signed: 0, reads: 0, mode: 'ok', rotate, useRsa,
  }
  async function useRsa() {
    const pair = utils.generateKeyPairSync('rsa', { bits: 2048 })
    publicKey = utils.parseKey(pair.public)
    await unlink(keyPath)
    await writeFile(keyPath, pair.private, { flag: 'wx', mode: 0o600 })
    state.keyHash = createHash('sha256').update(pair.private).digest('hex')
  }
  function authenticate(auth) {
    state.attempts++
    if (auth.username !== user) return auth.reject()
    if (auth.method === 'password' && auth.password === state.credential) return auth.accept()
    if (auth.method === 'publickey' && auth.key.data.equals(publicKey.getPublicSSH())) {
      if (!auth.signature) return auth.accept()
      if (publicKey.verify(auth.blob, auth.signature, auth.hashAlgo) === true) {
        state.signed++
        return auth.accept()
      }
    }
    auth.reject(['password', 'publickey'])
  }
  function execute(accept, reject, info) {
    if (info.command !== 'sh -s') {
      problems.push('Unexpected exec command')
      return reject()
    }
    const stream = accept()
    let input = ''
    stream.setEncoding('utf8')
    stream.on('error', () => {})
    stream.on('data', chunk => {
      input += chunk
      if (input.length > script.length + 32) stream.close()
    })
    stream.once('end', () => {
      if (input !== script) {
        problems.push('Unexpected script')
        stream.exit(1)
        return stream.end()
      }
      state.reads++
      if (state.mode === 'hold') return
      stream.stderr.write(`ignored diagnostics ${marker}`)
      const data = state.mode === 'partial' ? inventory.slice(0, -4)
        : state.mode === 'warning' ? `DOCKYARD_INVENTORY_V1\nW\tdocker_permission\nEND\n`
          : inventory.replaceAll('orders-api.jar', javaName).replace('3648', String(3647 + state.reads))
      stream.write(data)
      stream.exit(0)
      stream.end()
    })
  }
  function serve(client) {
    clients.add(client)
    client.on('error', () => {})
    client.on('close', () => clients.delete(client))
    client.on('authentication', authenticate)
    client.on('ready', () => client.on('session', accept => accept().once('exec', execute)))
  }
  let server
  async function stop() {
    for (const client of clients) client.end()
    if (server?.address()) {
      const closed = once(server, 'close')
      server.close()
      await Promise.race([closed, sleep(3000, null, { ref: false }).then(() => { throw new Error('SSH fixture is still busy') })])
    }
  }
  async function rotate() {
    await stop()
    const { key, fingerprint } = hostKey()
    state.fingerprint = fingerprint
    server = new Server({ hostKeys: [key] }, serve)
    server.listen(state.port, state.host)
    await once(server, 'listening')
    state.port = server.address().port
  }
  await mkdir(directory)
  try {
    await writeFile(keyPath, identity.private, { flag: 'wx', mode: 0o600 })
    state.keyHash = createHash('sha256').update(identity.private).digest('hex')
    await rotate()
    await run(state)
    assert.deepEqual(problems, [])
  } finally {
    try { await stop() } finally {
      await unlink(keyPath)
      await rmdir(directory)
    }
  }
}
