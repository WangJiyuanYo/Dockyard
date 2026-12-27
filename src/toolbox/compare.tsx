import { useMemo, useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Editor } from './editor'
import { compareLines } from './lines'
import { Actions, Problem, ToolHeader } from './ui'
import { useField } from './workspace'
import { normalizedJson } from './data'

export function JsonDiffTool() {
  return <DiffTool json />
}

export function DiffTool({ json = false }: { json?: boolean }) {
  const [before, setBefore] = useField('')
  const [after, setAfter] = useField('')
  const [trim, setTrim] = useState(false)
  const [onlyChanges, setOnlyChanges] = useState(false)
  const comparison = useMemo(() => {
    try {
      return { result: json ? compareLines(normalizedJson(before), normalizedJson(after), false) : compareLines(before, after, trim) }
    } catch (error) { return { error: String(error) } }
  }, [before, after, trim, json])
  const { result } = comparison
  const rows = result?.rows ?? []
  const shown = onlyChanges ? rows.filter(row => row.sign !== ' ') : rows
  const report = rows.map(row => `${row.sign} ${row.value}${row.eof ? '\n\\ No newline at end of file' : ''}`).join('\n')
  return <>
    <ToolHeader title={json ? 'JSON 对比' : '文本对比'}>
      {json ? <small>忽略对象键顺序，保留数组顺序</small> : <label><input type="checkbox" checked={trim} onChange={event => setTrim(event.target.checked)} />忽略行首尾空白</label>}
      <button className="outline" onClick={() => { setBefore(after); setAfter(before) }}><ArrowLeftRight size={14} />交换</button>
    </ToolHeader>
    <div className="tb-pair tb-versions">
      <Editor isJson={json} label={json ? '原始 JSON' : '原始文本'} value={before} onChange={setBefore} placeholder="粘贴修改前的内容" />
      <Editor isJson={json} label={json ? '新 JSON' : '新文本'} value={after} onChange={setAfter} placeholder="粘贴修改后的内容" />
    </div>
    <div className="tb-editor tb-diff">
      <div className="tb-caption">
        <strong>行差异</strong>
        {result && <><span className="tb-ok">+{result.added}</span><span className="tb-minus">−{result.removed}</span></>}
        <label><input type="checkbox" checked={onlyChanges} onChange={event => setOnlyChanges(event.target.checked)} />仅看差异</label>
        <Actions label="对比结果" text={report} file="comparison.txt" />
      </div>
      {!result ? <Problem message={comparison.error || '差异计算超时，请分段对比'} /> : !result.added && !result.removed
        ? <div className="tb-empty">{before || after ? '两份文本在当前条件下一致' : '输入文本后自动对比'}</div>
        : <div className="tb-lines">
          {shown.slice(0, 5000).map((row, index) => <div key={index} data-sign={row.sign}>
            <span>{row.oldLine}</span><span>{row.newLine}</span><span>{row.sign}</span>
            <code>{row.value}{row.eof && <small>末尾无换行</small>}</code>
          </div>)}
          {shown.length > 5000 && <div className="tb-empty">仅预览前 5,000 行，可导出完整对比结果</div>}
        </div>}
    </div>
  </>
}
