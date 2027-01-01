import { emptyRunner, runHistory, type RunnerData } from './runner/model'
import { emptyMcp, mcpHistory, type McpData } from './mcp/model'
import type { HttpProfile, SavedRequest } from './http/model'
import type { SavedKube } from './kube/model'
import type { SavedSsh } from './ssh/model'
import type { ServicePlan } from './services/model'

export const environments = ['Local', 'Dev', 'Test', 'Staging', 'Production'] as const
export type Environment = typeof environments[number]
export const pageKeys = ['home', 'history', 'mcp', 'tools', 'resources', 'snippets', 'ports', 'http', 'services', 'kube', 'ssh', 'privacy'] as const
export type Page = typeof pageKeys[number] | 'settings'
export const supportsProjectSidebar = (page: Page) => page !== 'ssh' && page !== 'kube' && page !== 'settings'
const projectPages = ['history', 'resources', 'snippets', 'services'] as const
export type ProjectPage = typeof projectPages[number]
export const requiresProject = (page: Page): page is ProjectPage => projectPages.some(item => item === page)
export type Snippet = {
  id: string; name: string; group: string; body: string; dynamic: boolean; favorite: boolean
}
export type Git = { branch: string; commit: string; changes: string[]; recent: { hash: string; message: string }[]; remote: string }
export type Inspection = { path: string; name: string; stack: string[]; git: Git | null; scripts: string[] }
export type Resource = { id: string; name: string; target: string; group: string; favorite: boolean }
export type Work = { task: string; notes: string; next: string; files: string; links: string }
export type Snapshot = {
  id: string; time: number; name: string; favorite: boolean; auto: boolean
  work: Work; git: Git | null; runs: string[]; calls: string[]; env: Environment
}
export type Project = {
  id: string; name: string; path: string; group: string; tags: string[]; favorite: boolean
  visited: number; stack: string[]; env: Environment; variables: Partial<Record<Environment, Record<string, string>>>
  idea: string; ide: 'idea' | 'code'; description: string; work: Work; snapshots: Snapshot[]; resources: Resource[]; snippets?: Snippet[]
  requests?: SavedRequest[]; servicePlans?: ServicePlan[]
  httpProfiles?: Partial<Record<Environment, HttpProfile>>
  kube?: Partial<Record<Environment, SavedKube>>
  ssh?: Partial<Record<Environment, SavedSsh>>
}
export type Data = {
  version: 1; projects: Project[]; current: string; runner: RunnerData; mcp: McpData
  standaloneSsh?: SavedSsh
  updates?: { autoCheck?: boolean; direct?: boolean; lastCheckedAt?: number; skippedVersion?: string }
  theme: 'dark' | 'light' | 'system'; favorites: string[]; recent: string[]
  layout: { left: number; right: number; bottom: number; projects: boolean; actions: boolean }
  openIde: boolean; openTerminal: boolean; openLinks: boolean; idea: string
}
export const initial: Data = {
  version: 1, projects: [], current: '', runner: emptyRunner, mcp: emptyMcp, theme: 'dark',
  layout: { left: 222, right: 254, bottom: 340, projects: true, actions: true },
  favorites: [], recent: [], openIde: true, openTerminal: true, openLinks: false,
  idea: '',
}
export const uid = () => crypto.randomUUID()
export const pathKey = (value: string) => value.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase()
export const lines = (text: string) => text.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
export const formatDate = (time: number) => new Date(time).toLocaleString('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
export function filePosition(value: string) {
  const match = value.match(/:(\d+)$/)
  return match ? { target: value.slice(0, -match[0].length), line: Number(match[1]) } : { target: value }
}
export function newProject(info: Inspection): Project {
  return {
    id: uid(), name: info.name, path: info.path, stack: info.stack, group: '', tags: [], favorite: false,
    visited: 0, env: 'Local', variables: {}, idea: '', ide: info.stack.some(value => /java|gradle|maven|kotlin/i.test(value)) ? 'idea' : 'code',
    description: '', work: { task: '', notes: '', next: '', links: '', files: '' }, snapshots: [], resources: [],
  }
}
export function gitDifferences(previous: Git | null, current: Git | null) {
  if (!previous || !current) return previous === current ? [] : ['Git 仓库状态已变化']
  const messages: string[] = []
  if (previous.branch !== current.branch) messages.push(`分支 ${previous.branch} → ${current.branch}`)
  if (previous.commit !== current.commit) messages.push(`提交 ${previous.commit.slice(0, 8)} → ${current.commit.slice(0, 8)}`)
  if (JSON.stringify([...previous.changes].sort()) !== JSON.stringify([...current.changes].sort())) messages.push('未提交文件列表已变化')
  return messages
}
export function capture(data: Data, project: Project, git: Git | null, name?: string): Snapshot[] {
  const runs = runHistory(data.runner, project.id).slice(0, 5).map(run => `${run.name} · ${run.summary}`)
  const calls = mcpHistory(data.mcp, project.id)
  const entry: Snapshot = {
    id: uid(), time: Date.now(), name: name || project.work.task || '自动保存', favorite: false,
    work: project.work, auto: !name, git, runs, calls, env: project.env,
  }
  const [last] = project.snapshots
  if (!name && last && !gitDifferences(last.git, git).length && last.env === project.env &&
    JSON.stringify([last.work, last.runs, last.calls]) === JSON.stringify([project.work, runs, calls])) return project.snapshots
  let count = 0
  return [entry, ...project.snapshots].filter(item => item.favorite || !item.auto || ++count <= 40)
}
export function parseVariables(value: string) {
  return Object.fromEntries(lines(value).map((line, index) => {
    const split = line.indexOf('=')
    const key = line.slice(0, split).trim()
    if (split <= 0 || !/^[A-Za-z_]\w*$/.test(key)) throw new Error(`第 ${index + 1} 行应为 NAME=value`)
    return [key, line.slice(split + 1)]
  }))
}
