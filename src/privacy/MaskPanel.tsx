import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Copy, Eraser, FileKey2, ScanText, ShieldAlert, TextSelect } from 'lucide-react'
import { copy } from '../bridge'
import { documentVisible, onVisibilityChange } from '../visibility'
import { copied, errorText, forget, request, type Preview, type Scope } from './model'
import './privacy.css'

export default function MaskPanel({ scope, initial, close }: { scope: Scope; initial?: Preview; close?: () => void }) {
  const [source, edit] = useState('')
  const [preview, setPreview] = useState<Preview | undefined>(initial)
  const [reply, setReply] = useState('')
  const [restoring, restore] = useState(false)
  const [detect, auto] = useState(true)
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const generation = useRef(0)
  const resultBox = useRef<HTMLTextAreaElement>(null)
  const [hasSelection, markSelection] = useState(false)
  const session = preview?.session
  const reset = () => {
    generation.current++
    markSelection(false)
    edit('')
    setPreview(undefined)
    setReply('')
    restore(false)
    report('')
    wait(false)
    close?.()
  }
  useEffect(() => {
    const stop = onVisibilityChange(() => {
      if (!documentVisible() && document.documentElement.hasAttribute('data-tray')) reset()
    })
    return () => { stop(); generation.current++ }
  }, [])
  useEffect(() => {
    if (session === undefined) return
    const timer = setTimeout(() => {
      reset()
      report('预览和脱敏映射已到期，请重新粘贴原文')
    }, 900000)
    return () => { clearTimeout(timer); if (session !== initial?.session) forget(session) }
  }, [session])
  async function mask(selected?: string) {
    if (busy || (!selected && !source.trim())) return
    const token = ++generation.current
    report('')
    wait(true)
    try {
      const result = await request<Preview>(scope, 'mask', {
        text: selected && preview ? preview.text.replace(/\r\n?/g, '\n') : source,
        detect, selected, session,
      })
      if (token !== generation.current) { forget(result.session); return }
      edit('')
      markSelection(false)
      if (resultBox.current) resultBox.current.setSelectionRange(0, 0)
      setPreview(result)
    } catch (error) { if (token === generation.current) report(errorText(error)) }
    finally { if (token === generation.current) wait(false) }
  }
  function hideSelection() {
    const box = resultBox.current
    const selected = box?.value.slice(box.selectionStart, box.selectionEnd)
    if (selected) void mask(selected)
  }
  async function restoreReply() {
    if (!preview?.session || busy || !reply.trim()) return
    const token = generation.current
    wait(true)
    report('')
    try {
      if (await request<boolean>(scope, 'restore', { session: preview.session, text: reply }) && token === generation.current) {
        setReply('')
        copied()
      }
    } catch (error) { if (token === generation.current) report(errorText(error)) }
    finally { if (token === generation.current) wait(false) }
  }
  function shortcut(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.ctrlKey && event.key === 'Enter' && !event.nativeEvent.isComposing && !event.repeat) {
      event.preventDefault()
      if (restoring) void restoreReply()
      else if (preview) hideSelection()
      else void mask()
    }
  }
  return <section className="pv-mask stack" aria-label="本地文本脱敏">
    <div className="row">
      <strong className="grow">{restoring ? '还原外部回复' : preview ? '脱敏预览' : '待处理文本'}</strong>
      {preview && !restoring && <small className={preview.hits ? 'accent' : ''}>
        {preview.hits ? `${preview.hits} 处已替换 · ${preview.distinct} 个不同值` : '未匹配到敏感值'}
      </small>}
      <button disabled={busy || (!source && !preview)} onClick={reset} title="清除本次原文、预览和映射"><Eraser size={14} />清空</button>
    </div>
    {!preview ? <>
      <textarea className="mono" autoFocus spellCheck={false} autoComplete="off" aria-label="待脱敏文本"
        value={source} disabled={busy} onChange={event => { edit(event.target.value); report('') }} onKeyDown={shortcut}
        placeholder="粘贴配置、报错日志或准备发给 AI 的内容。原文仅在本机处理，最多 256 KiB。" />
      <div className="row flex-wrap">
        <label className="row grow"><input type="checkbox" checked={detect} disabled={busy} onChange={event => auto(event.target.checked)} />同时识别常见凭据格式</label>
        <button className="primary" disabled={busy || !source.trim()} title="Ctrl + Enter" onClick={() => void mask()}><ScanText size={15} />{busy ? '处理中…' : '脱敏预览'}</button>
      </div>
      <small>匹配全局和当前项目环境的已存值。{detect ? '额外识别密码字段、令牌、私钥和常见数据库连接串。' : '已关闭内置格式识别。'}</small>
    </> : restoring ? <>
      <textarea className="mono" autoFocus spellCheck={false} autoComplete="off" aria-label="带占位符的回复" disabled={busy} value={reply}
        onChange={event => { setReply(event.target.value); report('') }} onKeyDown={shortcut}
        placeholder="粘贴外部回复。只会还原本次生成的完整占位符，确认后直接复制到剪贴板。" />
      <div className="row flex-wrap">
        <button disabled={busy} onClick={() => { restore(false); report('') }}><ArrowLeft size={15} />返回预览</button>
        <button className="primary ml-auto" disabled={busy || !reply.trim()} onClick={() => void restoreReply()}><FileKey2 size={15} />还原并复制</button>
      </div>
      <small>仅还原文本，不执行其中的指令。请检查生成的内容是否会把凭据发送到其他地址。</small>
    </> : <>
      <textarea readOnly spellCheck={false} aria-label="脱敏预览文本" ref={resultBox} data-testid="private-preview" className="mono pv-preview"
        value={preview.text} onKeyDown={shortcut} onSelect={event => markSelection(event.currentTarget.selectionStart !== event.currentTarget.selectionEnd)} />
      <div className="row pv-warning"><ShieldAlert size={15} />分享前请复核。选中遗漏的文字，可一次隐藏所有相同内容。</div>
      <div className="row flex-wrap">
        <button className="outline" disabled={busy || !hasSelection} title="选中后按 Ctrl + Enter" onMouseDown={event => event.preventDefault()}
          onClick={hideSelection}><TextSelect size={15} />脱敏选中内容</button>
        <span className="grow" />
        {preview.session && <button className="outline" disabled={busy} onClick={() => { restore(true); markSelection(false); report('') }}><FileKey2 size={15} />还原回复</button>}
        <button className="primary" disabled={busy || !preview.hits} onClick={() => void copy(preview.text)}><Copy size={15} />复制脱敏结果</button>
      </div>
      <small>{preview.session ? '映射仅在本机内存保留 15 分钟，离开或清空即失效。复制脱敏结果使用普通剪贴板。' :
        '尚未替换任何内容，已禁用复制。可选择文字手动脱敏。'}</small>
    </>}
    {error && <div role="alert" className="danger">{error}</div>}
  </section>
}
