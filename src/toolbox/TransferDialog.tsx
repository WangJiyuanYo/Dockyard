import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Modal } from '../ui'
import { recognize, textTools, type Target, type Transfer } from './recognize'
import { getTool } from './registry'

function title(target: Target) {
  switch (target.id) {
    case 'timestamp': return `时间戳转换 · ${target.unit === 'ms' ? '毫秒' : '秒'}`
    case 'url': return `URL ${target.decode ? '解码' : '编码'} · ${target.alternate ? '完整 URL' : '单个参数'}`
    case 'base64': return `${target.alternate ? 'Base64URL' : 'Base64'} ${target.decode ? '解码' : '编码'}`
    case 'yaml': return 'JSON 转 YAML'
    default: return getTool(target.id).name
  }
}

export function TransferDialog({ initial, open, close }: {
  initial: string; open: (transfer: Transfer) => void; close: () => void
}) {
  const [text, setText] = useState(initial)
  const suggestions = recognize(text)
  function option(target: Target) {
    const Icon = getTool(target.id).icon
    return <button key={target.id} data-tool={target.id}
      onClick={() => open({ ...target, text })}>
      <Icon size={16} />{title(target)}<ArrowUpRight size={14} />
    </button>
  }
  return <Modal title={initial ? '传递结果' : '智能识别'} close={close}>
    <div className="tb-transfer">
      <textarea autoFocus aria-label="待识别文本" spellCheck={false} autoComplete="off"
        placeholder="在此粘贴文本（Ctrl + V）或直接输入" rows={5}
        value={text} onChange={event => setText(event.target.value)} />
      <div className="tb-hint" role="status">
        {!text.trim() ? '支持 JSON、时间戳、URL 编码、Base64 等' :
          suggestions.length ? '推荐工具 · 在新标签中打开' : '未识别出特定格式，可按普通文本处理'}
      </div>
      {!!suggestions.length && <div className="tb-recommend">{suggestions.map(option)}</div>}
      {!!text && <div className="tb-text-tools">{textTools.map(option)}</div>}
      <small>仅在本机处理，不上传、不保存。原标签保持不变。</small>
    </div>
  </Modal>
}
