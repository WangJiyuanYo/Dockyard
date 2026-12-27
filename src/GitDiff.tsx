import { invoke } from '@tauri-apps/api/core'
import { CodeXml, Columns2, Rows3 } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from './model'
import { launch } from './store'
import { compareLines } from './toolbox/lines'
import { Modal } from './ui'
import { useDocumentVisible } from './visibility'
import './GitDiff.css'

type Preview = { kind: 'text'; before: string; after: string } | { kind: 'binary' | 'empty' } | { kind: 'error'; message: string }
type Line = NonNullable<ReturnType<typeof compareLines>>['rows'][number]
const groups = ['unstaged', 'staged'] as const
type Group = typeof groups[number]
const labels = { staged: '已暂存', unstaged: '未暂存' }

function filesFor(changes: string[], group: Group) {
  return changes.flatMap(change => {
    const code = change[group === 'staged' ? 0 : 1]
    if (!code || code === ' ' || (group === 'staged' && code === '?')) return []
    return [{ file: change.slice(3), code: code === '?' ? 'U' : code }]
  })
}

function paired(rows: Line[]) {
  const pairs: [Line?, Line?][] = []
  let available = 0
  for (const row of rows) {
    if (row.sign === '-') {
      pairs.push([row])
      available++
    } else if (row.sign === '+') {
      if (available) {
        pairs[pairs.length - available][1] = row
        available--
      } else pairs.push([undefined, row])
    } else {
      available = 0
      pairs.push([row, row])
    }
  }
  return pairs
}

function Cell({ line, side }: { line?: Line; side?: 'left' | 'right' }) {
  if (!line) return <div className="gd-gap" />
  const kind = line.sign === '+' ? 'add' : line.sign === '-' ? 'delete' : 'context'
  return <div className="gd-cell" data-line={kind}>
    {side !== 'right' && <span>{line.oldLine}</span>}
    {side !== 'left' && <span>{line.newLine}</span>}
    <b>{line.sign}</b><code>{line.value}{line.eof && <small> 末尾无换行</small>}</code>
  </div>
}

function compare(preview?: Preview) {
  if (!preview) return '正在读取差异…'
  if (preview.kind === 'error') return preview.message
  if (preview.kind === 'binary') return '二进制文件或非 UTF-8 文本，无法预览'
  if (preview.kind !== 'text') return '空文件或没有文本差异'
  const { before, after } = preview
  if ([before, after].some(text => text.split('\n', 5001).length > 5000)) return '文件行数过多，无法预览'
  const diff = compareLines(before, after, false)
  if (!diff) return '差异计算超时，请在 IDE 中查看'
  return diff.added || diff.removed ? diff : '没有文本差异，可能仅换行格式不同'
}

const Content = memo(function Content({ path, file, group, changes, split }: {
  path: string; file: string; group: Group; changes: string[]; split: boolean
}) {
  const [preview, setPreview] = useState<Preview>()
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let active = true
    setPreview(undefined)
    invoke<Preview>('git_diff', { path, file, staged: group === 'staged' })
      .then(value => { if (active) setPreview(value) })
      .catch(error => { if (active) setPreview({ kind: 'error', message: String(error) }) })
    return () => { active = false }
  }, [path, file, group, changes])
  const diff = useMemo(() => compare(preview), [preview])
  useEffect(() => {
    const area = container.current
    const first = area?.querySelector<HTMLElement>('[data-line]:not([data-line=context])')
    if (area && first) area.scrollTop = Math.max(0, first.offsetTop - 80)
  }, [diff, split])
  if (typeof diff === 'string') return <div className="dy-empty grow" role="status" data-testid="git-diff-status">{diff}</div>
  return <>
    <div className="gd-caption row mono">
      <span className="grow">{group === 'staged' ? 'HEAD → 暂存区' : '暂存区 → 工作区'}</span>
      <strong className="accent">+{diff.added}</strong><strong className="danger">−{diff.removed}</strong>
    </div>
    <div ref={container} className="gd-scroll grow" tabIndex={0} data-testid="git-diff-content">
      {split ? paired(diff.rows).map(([left, right], index) => <div className="gd-pair" key={index}>
        <Cell line={left} side="left" /><Cell line={right} side="right" />
      </div>) : diff.rows.map((line, index) => <Cell key={index} line={line} />)}
    </div>
  </>
})

export function GitDiff({ project, changes }: { project: Project; changes: string[] }) {
  const visible = useDocumentVisible()
  const [selection, select] = useState<{ file: string; group: Group }>()
  const [split, setSplit] = useState(true)
  const files = useMemo(() => ({
    staged: filesFor(changes, 'staged'), unstaged: filesFor(changes, 'unstaged'),
  }), [changes])
  const open = (file: string) => void launch(project.ide, file, undefined, project)
  const group = selection?.group ?? 'unstaged'
  const file = selection?.file ?? ''
  const available = files[group].some(item => item.file === file)
  return <>
    {groups.map(stage => files[stage].length > 0 && <div key={stage} data-group={stage}>
      <div className="gd-group">{labels[stage]} · {files[stage].length}</div>
      {files[stage].map(item => <div className="gd-file row" key={item.file}>
        <button className="grow" title={item.file} data-testid="git-diff-open" data-path={item.file}
          onClick={() => select({ group: stage, file: item.file })}>
          <span className="mono dy-code" data-code={item.code} title={item.code === 'U' ? '未跟踪' : undefined}>{item.code}</span>
          <span className="truncate mono">{item.file}</span>
        </button>
        <button className="icon" title="在 IDE 中打开" aria-label={`在 IDE 中打开 ${item.file}`} data-testid="git-file-ide"
          onClick={() => open(item.file)}><CodeXml /></button>
      </div>)}
    </div>)}
    {selection && <Modal title="Git 差异 · 只读" close={() => select(undefined)}>
      <div className="gd-preview stack" data-testid="git-diff">
        <div className="row">
          <select className="grow mono" aria-label="切换文件" value={file} onChange={event => select({ group, file: event.target.value })}>
            {!available && <option value={file}>{file}</option>}
            {files[group].map(item => <option key={item.file} value={item.file}>{item.file}</option>)}
          </select>
          <button data-testid="git-diff-ide" onClick={() => open(file)}><CodeXml size={15} />在 IDE 中打开</button>
        </div>
        <div className="row">
          {groups.map(stage => <button key={stage} data-testid={`git-diff-${stage}`} aria-pressed={group === stage}
            disabled={!files[stage].length} onClick={() => select({ group: stage,
              file: files[stage].some(item => item.file === file) ? file : files[stage][0].file })}>{labels[stage]} ({files[stage].length})</button>)}
          <button className="ml-auto" data-testid="git-diff-split" aria-pressed={split} onClick={() => setSplit(true)}><Columns2 size={14} />并排</button>
          <button data-testid="git-diff-inline" aria-pressed={!split} onClick={() => setSplit(false)}><Rows3 size={14} />行内</button>
        </div>
        {available ? visible && <Content key={`${group}/${file}`} path={project.path} file={file} group={group} changes={changes} split={split} />
          : <div className="dy-empty grow" role="status">此文件已不在当前变更列表中</div>}
      </div>
    </Modal>}
  </>
}
