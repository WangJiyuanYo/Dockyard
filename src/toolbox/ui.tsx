import { useState, type ReactNode } from 'react'
import { AlertCircle, Copy, Download } from 'lucide-react'
import { copy, exportText, notify } from '../bridge'

export function ToolHeader({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="tb-heading"><h2>{title}</h2>{children}</header>
}

export function Problem({ message }: { message: string }) {
  if (!message) return null
  return <div className="tb-problem" role="alert"><AlertCircle size={15} /><span>{message}</span></div>
}

export function Actions({ text, file, label }: { text: string; file?: string; label: string }) {
  const [saving, setSaving] = useState(false)
  async function save() {
    if (!file) return
    setSaving(true)
    try {
      await exportText(file, text)
    } catch (error) {
      notify(`导出失败，${String(error)}`)
    } finally {
      setSaving(false)
    }
  }
  return <>
    <button aria-label={`复制${label}`} title={`复制${label}`} disabled={!text} onClick={() => copy(text)}><Copy size={14} /></button>
    {file && <button aria-label={`导出${label}`} title={`导出${label}`} disabled={!text || saving} onClick={save}><Download size={14} /></button>}
  </>
}
