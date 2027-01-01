import { describe, expect, it } from 'vitest'
import { capture, filePosition, gitDifferences, initial, newProject, parseVariables, pathKey, supportsProjectSidebar } from './model'
import { suggestions } from './suggestions'
import { responseData, tableRows } from './mcp/Structured'

const git = { branch: 'main', commit: 'abcdef0123456789', changes: [' M src/main.rs', '?? config'], recent: [], remote: '' }
const project = newProject({ name: '开发坞', path: 'D:\\codes\\Dockyard', stack: ['Rust'], git, scripts: [] })

it('设置和连接页面隐藏项目栏，工作台保留项目栏', () => {
  expect(supportsProjectSidebar('settings')).toBe(false)
  expect(supportsProjectSidebar('ssh')).toBe(false)
  expect(supportsProjectSidebar('kube')).toBe(false)
  expect(supportsProjectSidebar('home')).toBe(true)
})

describe('项目现场', () => {
  it('只返回可核对的构建命令与合法脚本名称', () => {
    const entries = suggestions('a', { path: 'D:\\code', name: 'app', stack: ['pnpm', 'Cargo'], scripts: ['test', 'x & exit', '--flag'], git })
    expect(entries.map(entry => entry.command)).toEqual(['pnpm run test', 'cargo build', 'cargo test', 'cargo run'])
  })
  it('MCP 表格优先采用结构化内容，兼容 JSON 文本', () => {
    expect(tableRows(responseData({ structuredContent: { rows: [{ count: 4 }] }, content: [] }))).toEqual([{ count: 4 }])
    expect(tableRows(responseData({ content: [{ text: '[1,2]' }] }))).toEqual([{ value: 1 }, { value: 2 }])
  })
  it('自动记录去重并保留手动命名和收藏', () => {
    const snapshots = capture(initial, project, git, '手动现场')
    expect(capture(initial, { ...project, snapshots }, git)).toBe(snapshots)
    let history = snapshots
    for (let index = 0; index < 60; index++) {
      history = capture(initial, { ...project, snapshots: history, work: { ...project.work, task: `任务 ${index}` } }, git)
      if (!index) history[0].favorite = true
    }
    expect(history).toHaveLength(42)
    expect(history.at(-1)?.name).toBe('手动现场')
    expect(history.at(-2)?.favorite).toBe(true)
  })
  it('报告分支、提交及文件变化，忽略文件顺序', () => {
    expect(gitDifferences(git, { ...git, changes: [...git.changes].reverse() })).toEqual([])
    expect(gitDifferences(git, { ...git, branch: 'test', commit: '00000000', changes: [] })).toHaveLength(3)
    expect(gitDifferences(null, git)).toHaveLength(1)
  })
  it('Windows 路径保留盘符和行号', () => {
    expect(pathKey('D:\\CODES\\Dockyard\\')).toBe(pathKey('d:/codes/Dockyard'))
    expect(filePosition('D:\\app\\src\\main.rs:42')).toEqual({ target: 'D:\\app\\src\\main.rs', line: 42 })
    expect(filePosition('src/main.rs')).toEqual({ target: 'src/main.rs' })
  })
  it('环境变量保留值内的等号并拒绝无效名称', () => {
    expect(parseVariables('A=one=two\nPORT=8080')).toEqual({ A: 'one=two', PORT: '8080' })
    expect(() => parseVariables('bad-key=1')).toThrow()
  })
})
