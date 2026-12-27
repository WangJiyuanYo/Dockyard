import {
  Binary, Braces, Clock3, FileDiff, FileJson, Fingerprint, Hash, Link2, Regex,
  type LucideIcon,
} from 'lucide-react'

const entries = [
  { id: 'json', name: 'JSON 格式化', icon: Braces, keywords: 'json 格式化 校验 压缩 美化 format validate minify', load: () => import('./structured').then(module => module.JsonTool) },
  { id: 'json-diff', name: 'JSON 对比', icon: FileDiff, keywords: 'json diff 差异 比较 对比 结构', load: () => import('./compare').then(module => module.JsonDiffTool) },
  { id: 'yaml', name: 'JSON ↔ YAML', icon: FileJson, keywords: 'yaml yml json 转换 互转 配置 convert', load: () => import('./structured').then(module => module.YamlTool) },
  { id: 'base64', name: 'Base64 编解码', icon: Binary, keywords: 'base64 编码 解码 utf8 encode decode', load: () => import('./codecs').then(module => module.Base64Tool) },
  { id: 'url', name: 'URL 编解码', icon: Link2, keywords: 'url uri percent 编码 解码 转义 encode decode', load: () => import('./codecs').then(module => module.UrlTool) },
  { id: 'timestamp', name: '时间戳转换', icon: Clock3, keywords: 'timestamp unix epoch 日期 毫秒 秒 时间 时区 date time', load: () => import('./generators').then(module => module.TimeTool) },
  { id: 'uuid', name: 'UUID 生成', icon: Fingerprint, keywords: 'uuid guid v4 随机 批量 标识符 生成器', load: () => import('./generators').then(module => module.UuidTool) },
  { id: 'hash', name: '哈希摘要', icon: Hash, keywords: 'hash sha1 sha256 sha384 sha512 哈希 散列 摘要 校验', load: () => import('./codecs').then(module => module.HashTool) },
  { id: 'regex', name: '正则测试', icon: Regex, keywords: 'regex regexp 正则表达式 匹配 捕获组 测试', load: () => import('./regex').then(module => module.RegexTool) },
  { id: 'diff', name: '文本对比', icon: FileDiff, keywords: 'diff 文本 差异 比较 对比 compare', load: () => import('./compare').then(module => module.DiffTool) },
] as const

export type ToolId = typeof entries[number]['id']
export type Tool = { id: string; name: string; icon: LucideIcon; keywords: string }
export const tools: Tool[] = entries.map(({ id, name, icon, keywords }) => ({ id, name, icon, keywords }))

export function getTool(id: string) {
  return entries.find(entry => entry.id === id) ?? entries[0]
}

export function searchTools(query: string, favorites: readonly string[]) {
  const terms = query.toLowerCase().trim().split(/\s+/)
  return tools.filter(({ id, name, keywords }) => {
    const text = `${id} ${name} ${keywords}`.toLowerCase()
    return terms.every(term => text.includes(term))
  }).sort((left, right) => Number(favorites.includes(right.id)) - Number(favorites.includes(left.id)))
}
