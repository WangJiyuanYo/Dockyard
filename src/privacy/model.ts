import { invoke } from '@tauri-apps/api/core'
import { FileLock2, KeyRound, Link2, UserRoundKey } from 'lucide-react'
import { desktop, notify } from '../bridge'
import { current, flush, get } from '../store'
import type { Environment, Project } from '../model'

export const types = {
  login: { title: '账号密码', field: '密码', icon: UserRoundKey, hint: '后台、数据库、测试账号' },
  key: { title: '密钥', field: '密钥', icon: KeyRound, hint: 'API Key、令牌、多行私钥' },
  connection: { title: '连接信息', field: '连接信息', icon: Link2, hint: 'JDBC、Redis、内网地址' },
  private: { title: '私密文本', field: '私密文本', icon: FileLock2, hint: '需要保密的其他内容' },
}
export type Kind = keyof typeof types
export const kinds = Object.keys(types) as Kind[]
export type Scope = { projectId: string | null; environment: Environment }
export type Entry = { id: string; global: boolean; name: string; kind: Kind; favorite: boolean; hasLink: boolean }
export type Summary = Entry | { status: 'unavailable' }
export type Field = 'user' | 'value' | 'link'
export type Change = Omit<Entry, 'id' | 'hasLink'> & { id?: string } & Partial<Record<Field, string>>
export type Preview = { text: string; hits: number; distinct: number; session: string | null }
export const scopeFor = (project?: Pick<Project, 'id' | 'env'>): Scope =>
  ({ projectId: project?.id ?? null, environment: project?.env ?? 'Local' })

export function splitSummaries(rows: Summary[]) {
  const items = rows.filter((row): row is Entry => !('status' in row))
  return { items, unavailable: rows.length - items.length }
}

export function filterEntries(items: Entry[], query: string, kind: Kind | '', favorites: boolean) {
  const term = query.trim().toLowerCase()
  return items.filter(item => (!favorites || item.favorite) && (!kind || item.kind === kind) &&
    `${item.name} ${types[item.kind].title} ${item.global ? '全局' : '当前项目'}`.toLowerCase().includes(term))
    .sort((left, right) => Number(right.favorite) - Number(left.favorite) || Number(left.global) - Number(right.global))
}

export function changes(entry: Entry | undefined, form: Change, clearLink: boolean): Change {
  const { id, global, name, kind, favorite, user, value, link } = form
  return {
    id, global, name: name.trim(), kind, favorite,
    ...(value ? { value } : {}),
    ...(kind === 'login' && user ? { user } : {}),
    ...(kind === 'login' && (link || (entry?.hasLink && clearLink)) ? { link: clearLink ? '' : link } : {}),
  }
}

export function fieldError(form: Change) {
  const encoder = new TextEncoder()
  for (const [field, label, limit] of [['user', '用户名', 1], ['link', '连接地址', 8], ['value', types[form.kind].field, 64]] as const) {
    const value = form[field]
    if (!value) continue
    if (value.includes('\0') || !value.trim()) return `请检查${label}，不能只包含空白或含有空字符`
    if (value.length > limit * 1024 || encoder.encode(value).length > limit * 1024) {
      return `${label}超过 ${limit} KiB，未保存。请缩短后重试`
    }
  }
}

const safeMessages = new Set([
  '请在 Windows 桌面端使用私密空间', '当前工作区保存失败，请重试', '项目或环境已切换',
  '项目或环境已切换，请在当前页面重试', '凭据不存在或不属于当前项目环境，请刷新',
  '凭据已更改，请重试并重新确认复制',
  '凭据库已达上限，请先清理不再使用的凭据', '请填写 1 到 80 个字符的显示名称',
  '剪贴板正忙，请稍后重试', '无法安全写入剪贴板', '内容已复制，但无法确认自动清除，请留意剪贴板',
  '无法启用剪贴板隐私保护', '无法启动剪贴板自动清除', '正在脱敏，请稍候',
  '请输入 256 KiB 以内的非空文本，不支持空字符', '脱敏匹配过多，请缩短文本或减少已保存的值',
  '请选择需要隐藏的文字，不要包含已有占位符', '未选中可替换的文字，请重新选择',
  '打开的脱敏预览过多，请先清空其他预览', '本次脱敏的内容过多，请分段处理',
  '脱敏映射已清除、已过期或不属于此环境，请重新脱敏', '包含非本次生成的占位符，未还原或复制',
  '待还原文本须为 1 MiB 以内的非空文本', '还原后的内容超过 1 MiB，请分段处理', '没有本次可还原的占位符',
])
export function errorText(error: unknown) {
  return typeof error === 'string' && safeMessages.has(error) ? error : '当前操作未完成，请检查本机安全存储后重试'
}

export async function request<Result>(scope: Scope, command: 'list' | 'save' | 'delete' | 'copy' | 'mask' | 'restore', data?: object) {
  if (!desktop) throw '请在 Windows 桌面端使用私密空间'
  if (!await flush()) throw '当前工作区保存失败，请重试'
  const active = scopeFor(current(get().data))
  if (active.projectId !== scope.projectId || active.environment !== scope.environment) throw '项目或环境已切换'
  return invoke<Result>(`private_${command}`, { scope, ...data })
}

export function forget(session?: string | null) {
  if (session) void invoke('private_forget', { session }).catch(() => notify('未能立即清除，映射将在到期时失效'))
}

export const copied = () => notify('已复制，30 秒后将尝试清除，若剪贴板已变更则保留新内容')
