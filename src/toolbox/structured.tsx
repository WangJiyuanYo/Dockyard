import { useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { convertData, formatJson } from './data'
import { Editor } from './editor'
import { ToolHeader } from './ui'
import { useInput } from './workspace'
import { JsonTree } from '../JsonTree'

function preview(input: string, transform: () => string) {
  if (!input.trim()) return { value: '', error: '' }
  try {
    return { value: transform(), error: '' }
  } catch (error) {
    return { value: '', error: error instanceof Error ? error.message : String(error) }
  }
}

export function JsonTool() {
  const [input, setInput] = useInput()
  const [indent, setIndent] = useState(2)
  const [tree, toggle] = useState(false)
  const result = preview(input, () => formatJson(input, indent))
  return <>
    <ToolHeader title="JSON 格式化">
      {result.value && <span className="tb-ok">校验通过</span>}
      <div className="tb-switch">
        {[2, 4, 0].map(size => <button key={size} aria-pressed={!tree && size === indent} onClick={() => { setIndent(size); toggle(false) }}>
          {size ? `${size} 空格` : '压缩'}
        </button>)}
        <button aria-pressed={tree} onClick={() => toggle(true)}>树形</button>
      </div>
    </ToolHeader>
    <div className="tb-pair">
      <Editor label="原始 JSON" isJson value={input} onChange={setInput} placeholder="粘贴 JSON，自动校验并格式化" />
      {tree && result.value ? <div className="tb-editor"><div className="tb-caption">JSON 树 · 按解析结果显示</div>
        <div className="dy-scroll p-3"><JsonTree value={JSON.parse(result.value)} /></div></div> :
        <Editor label={indent ? '格式化结果' : '压缩结果'} isJson value={result.value} error={result.error} file="output.json" />}
    </div>
  </>
}

export function YamlTool() {
  const [input, setInput] = useInput()
  const [fromJson, setFromJson] = useState(true)
  const result = preview(input, () => convertData(input, fromJson))
  const source = fromJson ? 'JSON' : 'YAML'
  const target = fromJson ? 'YAML' : 'JSON'
  return <>
    <ToolHeader title={`${source} 转 ${target}`}>
      <button className="outline" onClick={() => {
        if (result.value) setInput(result.value)
        setFromJson(!fromJson)
      }}><ArrowLeftRight size={14} />交换方向</button>
    </ToolHeader>
    <div className="tb-pair">
      <Editor label={source} isJson={fromJson} value={input} onChange={setInput} placeholder={`输入 ${source} 内容`} />
      <Editor label={target} isJson={!fromJson} value={result.value} error={result.error} file={`output.${target.toLowerCase()}`} />
    </div>
  </>
}
