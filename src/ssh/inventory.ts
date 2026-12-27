import type { Inventory } from './model'

export const pageSize = 40
export type Kind = 'java' | 'docker'

export function filterInventory(data: Inventory, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/)
  if (!words[0]) return data
  function matches(fields: (string | number)[]) {
    const text = fields.join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  }
  return {
    java: data.java.filter(item => matches([item.pid, item.name, item.path, item.cwd, item.executable, ...item.ports])),
    docker: data.docker.filter(item => matches([
      item.id, item.name, item.image, item.state, item.status, item.ports, item.networks, item.project, item.service,
    ])),
  }
}

export function statistics(rows: Pick<Inventory, Kind>) {
  const ports = new Set(rows.java.flatMap(item => item.ports))
  const running = rows.docker.filter(item => item.state.toLowerCase() === 'running').length
  const services = new Set(rows.docker.filter(item => item.service).map(item => `${item.project}/${item.service}`))
  return { ports: ports.size, running, services: services.size }
}

export function exportInventory(data: Inventory, query: string, kind: Kind, checkedAt: number) {
  const rows = filterInventory(data, query)
  const { ports, running, services } = statistics(rows)
  return JSON.stringify({
    checkedAt: new Date(checkedAt).toISOString(),
    filtered: !!query.trim(),
    warnings: data.warnings,
    ...(kind === 'java'
      ? { processCount: rows.java.length, distinctPortCount: ports, java: rows.java }
      : { dockerVersion: data.dockerVersion, containerCount: rows.docker.length, running, composeServices: services, docker: rows.docker }),
  }, null, 2)
}
