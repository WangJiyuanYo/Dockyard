import { useContext, useEffect, useState } from 'react'
import { algorithms, base64, digest, urlCodec } from './encoding'
import { Editor } from './editor'
import { Actions, Problem, ToolHeader } from './ui'
import { useInput, WorkspaceContext } from './workspace'

function Codec({ url }: { url: boolean }) {
  const { transfer } = useContext(WorkspaceContext)
  const mode = transfer?.id === 'url' || transfer?.id === 'base64' ? transfer : undefined
  const [input, setInput] = useInput()
  const [decode, setDecode] = useState(mode?.decode ?? false)
  const [alternate, setAlternate] = useState(mode?.alternate ?? false)
  const name = url ? 'URL' : 'Base64'
  let output = ''
  let error = ''
  try {
    output = (url ? urlCodec : base64)(input, decode, alternate)
  } catch (reason) {
    error = reason instanceof Error ? reason.message : String(reason)
  }
  return <>
    <ToolHeader title={`${name} 编解码`}>
      <select aria-label="编码模式" value={Number(alternate)} onChange={event => setAlternate(event.target.value === '1')}>
        <option value="0">{url ? '单个参数' : '标准 Base64'}</option>
        <option value="1">{url ? '完整 URL' : 'Base64URL'}</option>
      </select>
      <div className="tb-switch">
        <button aria-pressed={!decode} onClick={() => setDecode(false)}>编码</button>
        <button aria-pressed={decode} onClick={() => setDecode(true)}>解码</button>
      </div>
    </ToolHeader>
    <div className="tb-pair">
      <Editor label={decode ? '待解码内容' : '原文'} value={input} onChange={setInput}
        placeholder={decode ? `输入 ${name} 编码内容` : '输入 UTF-8 文本'} />
      <Editor label={decode ? '解码结果' : '编码结果'} value={output} error={error} file={url ? 'url.txt' : 'base64.txt'}>
        <button disabled={!output} onClick={() => { setInput(output); setDecode(!decode) }}>反向转换</button>
      </Editor>
    </div>
  </>
}

export function Base64Tool() {
  return <Codec url={false} />
}

export function UrlTool() {
  return <Codec url />
}

export function HashTool() {
  const [input, setInput] = useInput()
  const [upper, setUpper] = useState(false)
  const [results, setResults] = useState<string[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setError('')
    setResults([])
    const timer = setTimeout(() => {
      Promise.all(algorithms.map(algorithm => digest(input, algorithm)))
        .then(values => { if (current) setResults(values) })
        .catch(() => { if (current) setError('无法使用当前环境的 Web Crypto 摘要接口') })
    }, 140)
    return () => { current = false; clearTimeout(timer) }
  }, [input])
  const values = results.map(value => upper ? value.toUpperCase() : value)
  return <>
    <ToolHeader title="哈希摘要">
      <label><input type="checkbox" checked={upper} onChange={event => setUpper(event.target.checked)} />大写输出</label>
    </ToolHeader>
    <div className="tb-pair">
      <Editor label="原文" value={input} onChange={setInput} placeholder="输入文本，按 UTF-8 计算摘要" />
      <div className="tb-editor">
        <div className="tb-caption">
          <strong>{input ? '摘要结果' : '空字符串的摘要'}</strong>
          <Actions label="全部摘要" file="hash.txt" text={values.map((value, index) => `${algorithms[index]}  ${value}`).join('\n')} />
        </div>
        <Problem message={error} />
        <div className="tb-values">
          {algorithms.map((algorithm, index) => <div key={algorithm}>
            <div className="tb-caption">
              <strong>{algorithm}</strong>
              {algorithm === 'SHA-1' && <span>仅供兼容</span>}
              <Actions label={algorithm} text={values[index] ?? ''} />
            </div>
            <code>{values[index]}</code>
          </div>)}
        </div>
      </div>
    </div>
  </>
}
