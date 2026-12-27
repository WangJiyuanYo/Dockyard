import type { Git, Project, Snippet } from './model'

export const fields = [
  ['project.name', '项目'], ['project.path', '目录'], ['env.name', '环境'],
  ['git.branch', '分支'], ['git.commit', '提交'], ['work.task', '当前任务'], ['work.next', '下一步'],
] as const

export function renderSnippet(snippet: Pick<Snippet, 'body' | 'dynamic'>, project: Project, git?: Git | null) {
  const missing = new Set<string>()
  if (!snippet.dynamic) return { text: snippet.body, warning: '' }
  const values = new Map<string, string | undefined>([
    ['project.name', project.name], ['project.path', project.path], ['env.name', project.env],
    ['git.branch', git?.branch], ['git.commit', git?.commit], ['work.task', project.work.task], ['work.next', project.work.next],
  ])
  let size = 0
  const text = snippet.body.replace(/\$\{([\w.]+)\}/g, (token, key: string) => {
    if (!values.has(key)) return token
    const value = values.get(key)
    if (!value) missing.add(token)
    size += value?.length ?? 0
    return size > 131072 ? '' : value || token
  })
  if (size > 131072) return { text: '', warning: '替换后的内容过长，请减少重复变量。' }
  return { text, warning: missing.size ? `缺少 ${[...missing].join('、')}，请补全上下文或复制原文。` : '' }
}

export function filterSnippets(project: Project, query: string, favorites: boolean) {
  const keywords = query.trim().toLowerCase().split(/\s+/)
  return (project.snippets ?? []).filter(item => {
    if (favorites && !item.favorite) return false
    const source = [item.name, item.group, item.body].join(' ').toLowerCase()
    return keywords.every(word => source.includes(word))
  }).sort((left, right) => Number(right.favorite) - Number(left.favorite))
}
