import { useMemo, useState } from 'react'
import { FileInput, RotateCcw } from 'lucide-react'
import { Editor } from './editor'
import { createJsonQuery } from './jsonPath'
import { ToolHeader } from './ui'
import { useField, useInput } from './workspace'

const sample = `{
  "items": [
    { "id": 9007199254740993, "user.name": "小林" },
    { "id": 9007199254740995, "user.name": "阿宁" }
  ]
}`
const examples = ['$.items[0].id', '$.items[*].id', '$.items[0]["user.name"]']

function prepare(input: string) {
  if (!input.trim()) return null
  try {
    return createJsonQuery(input)
  } catch (error) {
    return error instanceof Error ? error.message : '无法解析 JSON'
  }
}

function extract(query: ReturnType<typeof prepare>, path: string, compact: boolean) {
  if (!query || typeof query === 'string') return { value: '', error: query ?? '' }
  try {
    return { ...query(path, compact ? 0 : 2), error: '' }
  } catch (error) {
    return { value: '', error: error instanceof Error ? error.message : '无法提取结果' }
  }
}

export function JsonPathTool() {
  const [input, setInput] = useInput()
  const [path, setPath] = useField('$')
  const [compact, setCompact] = useState(false)
  const query = useMemo(() => prepare(input), [input])
  const result = useMemo(() => extract(query, path, compact), [query, path, compact])
  return <>
    <ToolHeader title="JSON 路径提取">
      {!query && <button className="outline" onClick={() => { setInput(sample); setPath(examples[1]) }}>
        <FileInput size={14} />载入示例
      </button>}
      <div className="tb-switch">
        <button aria-pressed={!compact} onClick={() => setCompact(false)}>格式化</button>
        <button aria-pressed={compact} onClick={() => setCompact(true)}>压缩</button>
      </div>
    </ToolHeader>
    <div className="tb-path">
      <div className="tb-path-line">
        <label>路径<input className="mono" data-testid="json-path-input" aria-label="JSON 路径" value={path}
          placeholder="例如 $.items[0].id" spellCheck={false} autoComplete="off"
          onChange={event => setPath(event.currentTarget.value)} /></label>
        <button className="outline" disabled={path === '$'} onClick={() => setPath('$')}><RotateCcw size={14} />根节点</button>
      </div>
      <div className="tb-path-examples">
        <span className="tb-hint">路径示例</span>
        {examples.map(example => <button key={example} className="mono" onClick={() => setPath(example)}>{example}</button>)}
      </div>
      <div className="tb-hint">下标从 0 开始。[*] 按顺序提取数组中匹配的项，跳过缺失字段。特殊键名用引号包裹，重复键取最后一项。</div>
    </div>
    <div className="tb-pair tb-path-pair">
      <Editor label="原始 JSON" isJson value={input} onChange={setInput} placeholder="粘贴 JSON 或载入示例，输入路径后自动提取" />
      <Editor label="提取结果" isJson value={result.value} error={result.error} placeholder={result.error ? '' : '提取的 JSON 会显示在这里'}>
        {'count' in result && <span className="tb-ok" role="status" data-testid="json-path-count">匹配 {result.count} 项</span>}
      </Editor>
    </div>
  </>
}
