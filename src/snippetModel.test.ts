import { describe, expect, it } from 'vitest'
import { newProject, type Snippet } from './model'
import { filterSnippets, renderSnippet } from './snippetModel'

const project = newProject({ name: '开发坞', path: 'D:\\工作 区', git: null, scripts: [], stack: [] })
const example: Snippet = { id: 'one', name: '请求样例', group: 'API', body: 'GET /orders', favorite: false, dynamic: false }
const pinned = { ...example, id: 'two', name: '查询订单', group: 'SQL', body: 'select * from orders', favorite: true }

describe('项目片段', () => {
  it('兼容尚未保存片段的旧工作区', () => {
    expect(filterSnippets(project, '', false)).toEqual([])
  })
  it('组合搜索分组、名称和正文，收藏优先且不重排源数据', () => {
    const source = { ...project, snippets: [example, pinned] }
    expect(filterSnippets(source, 'orders', false)).toEqual([pinned, example])
    expect(filterSnippets(source, 'api 样例 GET', false)).toEqual([example])
    expect(filterSnippets(source, '', true)).toEqual([pinned])
    expect(source.snippets).toEqual([example, pinned])
  })
  it('原样模式不改动代码、空格或换行', () => {
    const body = '  ${project.name}\r\n${git.commit}  '
    expect(renderSnippet({ body, dynamic: false }, project)).toEqual({ text: body, warning: '' })
  })
  it('动态模式只替换白名单一次，绝不展开环境密钥或原型字段', () => {
    const body = '${project.name} ${project.path} ${env.name} ${git.branch} ${git.commit} ${work.task} ${work.next} ${env.KEY} ${constructor}'
    const source = { ...project, work: { ...project.work, task: '${project.name}', next: '$&' }, variables: { Local: { KEY: 'secret-value' } } }
    const git = { branch: 'main', commit: 'abc', changes: [], recent: [], remote: '' }
    expect(renderSnippet({ body, dynamic: true }, source, git)).toEqual({
      text: '开发坞 D:\\工作 区 Local main abc ${project.name} $& ${env.KEY} ${constructor}', warning: '',
    })
  })
  it('缺失上下文时保留标记并只警告一次', () => {
    const body = '${git.branch} / ${git.branch}'
    const result = renderSnippet({ body, dynamic: true }, project)
    expect(result.text).toBe(body)
    expect(result.warning.match(/git\.branch/g)).toHaveLength(1)
  })
  it('限制重复替换导致的输出膨胀', () => {
    const source = { ...project, work: { ...project.work, next: 'abc'.repeat(1000) } }
    const result = renderSnippet({ body: '${work.next}'.repeat(100), dynamic: true }, source)
    expect(result.warning).toContain('过长')
    expect(result.text).toBe('')
  })
})
