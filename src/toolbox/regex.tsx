import { useContext, useEffect, useState } from 'react'
import { Editor } from './editor'
import type { Report } from './matches'
import { Actions, Problem, ToolHeader } from './ui'
import { useField, WorkspaceContext } from './workspace'

const options = { g: '全部匹配', i: '忽略大小写', m: '多行模式', s: '点号匹配换行', u: 'Unicode 模式' }

export function RegexTool() {
  const [source, setSource] = useField('')
  const [text, setText] = useField('')
  const [flags, setFlags] = useState('g')
  const [report, setReport] = useState<Report>()
  const { visible } = useContext(WorkspaceContext)
  useEffect(() => {
    if (!visible) return
    setReport(undefined)
    if (!source) return
    let worker: Worker | undefined
    let timeout: ReturnType<typeof setTimeout>
    function finish(result: Report) {
      clearTimeout(timeout)
      worker?.terminate()
      setReport(result)
    }
    const start = setTimeout(() => {
      const failed = () => finish({ matches: [], truncated: false, error: '无法启动正则匹配线程' })
      try {
        worker = new Worker(new URL('./pattern.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = (event: MessageEvent<Report>) => finish(event.data)
        worker.onerror = failed
        timeout = setTimeout(() => finish({
          matches: [], truncated: false, error: '匹配超过 2 秒，已终止。请简化表达式或缩短文本。',
        }), 2000)
        worker.postMessage({ source, flags, text })
      } catch {
        failed()
      }
    }, 180)
    return () => { clearTimeout(start); clearTimeout(timeout); worker?.terminate() }
  }, [source, text, flags, visible])
  const matches = report?.matches ?? []
  return <>
    <ToolHeader title="正则测试"><span className="tb-hint">JavaScript · RegExp</span></ToolHeader>
    <div className="tb-options">
      <input className="tb-pattern mono" aria-label="正则表达式" value={source} placeholder="输入表达式，无需两侧的 /"
        onChange={event => setSource(event.target.value)} />
      <div className="tb-switch">
        {Object.entries(options).map(([flag, name]) => <button key={flag} title={name} aria-label={name}
          aria-pressed={flags.includes(flag)} onClick={() => setFlags(flags.includes(flag) ? flags.replace(flag, '') : flags + flag)}>
          {flag}
        </button>)}
      </div>
    </div>
    <div className="tb-pair">
      <Editor label="测试文本" value={text} onChange={setText} matches={report?.matches} placeholder="输入需要匹配的文本" />
      <div className="tb-editor">
        <div className="tb-caption">
          <strong>匹配结果</strong>
          {report && <span>{report.truncated ? '仅显示前 500 条' : `${matches.length} 条`}</span>}
          <Actions label="匹配结果" text={matches.length ? JSON.stringify(matches, null, 2) : ''} file="matches.json" />
        </div>
        <Problem message={report?.error ?? ''} />
        {!report?.error && !matches.length && <div className="tb-empty">
          {!source ? '输入正则表达式开始测试' : report ? '没有匹配项' : '正在匹配…'}
        </div>}
        <div className="tb-values">
          {matches.map(({ start, value, groups }, index) => <div key={index}>
            <div className="tb-caption"><strong>匹配 {index + 1}</strong>起点 {start} · 长度 {value.length}</div>
            <code>{value || '（零宽匹配）'}</code>
            {groups.map((group, number) => <code key={number}>${number + 1}　{group ?? '未匹配'}</code>)}
          </div>)}
        </div>
      </div>
    </div>
  </>
}
