import { useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { json } from '@codemirror/lang-json'
import { Decoration, EditorView } from '@codemirror/view'
import { oneDark } from '@codemirror/theme-one-dark'
import { ArrowRightFromLine } from 'lucide-react'
import { WorkspaceContext } from './workspace'
import { Actions, Problem } from './ui'
import type { Match } from './matches'

type EditorProps = {
  label: string
  value: string
  onChange?: (value: string) => void
  placeholder?: string
  file?: string
  isJson?: boolean
  children?: ReactNode
  error?: string
  matches?: Match[]
}

export function Editor({ label, value, onChange, placeholder, file, isJson, children, error, matches }: EditorProps) {
  const { dark, visible, send } = useContext(WorkspaceContext)
  const view = useRef<EditorView | null>(null)
  const extensions = useMemo(() => [
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
    ...(isJson ? [json()] : []),
    ...(matches?.length ? [EditorView.decorations.compute(['doc'], state => {
      const mark = Decoration.mark({ class: 'tb-hit' })
      return Decoration.set(matches.flatMap(({ start, value: text }) => {
        const end = start + text.length
        return text && end <= state.doc.length ? [mark.range(start, end)] : []
      }))
    })] : []),
  ], [label, isJson, matches])
  const basicSetup = useMemo(() => ({
    autocompletion: false, highlightActiveLine: !!onChange, foldGutter: !!isJson,
  }), [isJson, onChange])
  useEffect(() => {
    if (visible) view.current?.requestMeasure()
  }, [visible])
  return <div className="tb-editor">
    <div className="tb-caption">
      <strong>{label}</strong>
      {children}
      <span className="tb-count">{value.length.toLocaleString()} 字符</span>
      {onChange && <button disabled={!value} onClick={() => onChange('')}>清空</button>}
      {!onChange && send && <button className="tb-send" aria-label="传递结果" aria-haspopup="dialog"
        disabled={!value || !!error} onClick={() => send(value)}><ArrowRightFromLine size={14} />传递</button>}
      <Actions label={label} text={value} file={file} />
    </div>
    <Problem message={error ?? ''} />
    <div className="tb-code">
      <CodeMirror value={value} onChange={onChange} readOnly={!onChange} placeholder={placeholder}
        onCreateEditor={editor => { view.current = editor }}
        extensions={extensions} height="100%" theme={dark ? oneDark : 'light'}
        basicSetup={basicSetup} />
    </div>
  </div>
}
