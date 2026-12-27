import { useState } from 'react'
import { isObject, type Json } from './config'

export function responseData(output: unknown) {
  if (!isObject(output)) return output
  if (output.structuredContent != null) return output.structuredContent
  if (Array.isArray(output.content) && output.content.length === 1 && typeof output.content[0]?.text === 'string') {
    try { return JSON.parse(output.content[0].text) } catch { return output }
  }
  return output
}

export function tableRows(data: unknown): Json[] {
  if (isObject(data)) {
    const list = Object.values(data).find(value => Array.isArray(value) && value.some(isObject))
    if (!list) return [data]
    data = list
  }
  const values = Array.isArray(data) ? data : [data]
  return values.slice(0, 5000).map(item => isObject(item) ? item : { value: item })
}
export function ResultTable({ value }: { value: unknown }) {
  const [page, select] = useState(0)
  const rows = tableRows(value)
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].slice(0, 48)
  return <>
    <div className="row mb-2"><small className="grow">第 {page + 1} 页 · 最多预览 5000 行、48 列</small>
      <button disabled={!page} onClick={() => select(page - 1)}>上一页</button>
      <button disabled={(page + 1) * 50 >= rows.length} onClick={() => select(page + 1)}>下一页</button>
    </div>
    <table><thead><tr>{columns.map(key => <th key={key}>{key}</th>)}</tr></thead>
      <tbody>{rows.slice(page * 50, page * 50 + 50).map((row, index) => <tr key={index}>{columns.map(key =>
        <td key={key}>{Object.hasOwn(row, key) ? (typeof row[key] === 'string' ? row[key] : JSON.stringify(row[key])).slice(0, 1000) : ''}</td>
      )}</tr>)}</tbody>
    </table>
  </>
}
