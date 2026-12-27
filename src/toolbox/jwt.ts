import { formatJson } from './data'
import { base64 } from './encoding'

type Seconds = number | null | undefined
type JwtTimes = { exp: Seconds; nbf: Seconds; iat: Seconds }

export class JwtInputError extends Error {}

function readPart(segment: string, label: string) {
  let text: string
  try {
    text = base64(segment, true, true)
    if (base64(text, false, true) !== segment) throw new Error()
  } catch {
    throw new JwtInputError(`${label}解码失败，请检查无填充的 Base64URL 和 UTF-8 编码`)
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new JwtInputError(`${label}不是有效的 JSON`)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new JwtInputError(`${label}应为 JSON 对象`)
  }
  try {
    return { value: value as Record<string, unknown>, text: formatJson(text, 2) }
  } catch {
    throw new JwtInputError(`${label}嵌套过深，无法安全展开`)
  }
}

function seconds(payload: Record<string, unknown>, name: keyof JwtTimes): Seconds {
  if (!Object.hasOwn(payload, name)) return undefined
  const value = payload[name]
  return typeof value === 'number' && Math.abs(value) <= 8_640_000_000_000 ? value : null
}

export function decodeJwt(input: string) {
  const token = input.trim().replace(/^Bearer[ \t]+/i, '')
  if (token.length > 1024 * 1024) throw new JwtInputError('JWT 过长，请输入不超过 1,048,576 个字符的令牌')
  const parts = token.split('.', 6)
  if (parts.length === 5) throw new JwtInputError('不支持五段式加密令牌（JWE），请使用三段式 JWT')
  const [head, body, signature] = parts
  if (parts.length !== 3 || !head || !body) {
    throw new JwtInputError('请输入三段式 JWT，用英文句点分隔头部、载荷和签名')
  }
  if (parts.some(part => /[^A-Za-z0-9_-]/.test(part))) {
    throw new JwtInputError('JWT 分段仅允许无填充的 Base64URL 字符，请检查空格和特殊符号')
  }
  const header = readPart(head, '头部')
  const payload = readPart(body, '载荷')
  const times = {
    exp: seconds(payload.value, 'exp'),
    nbf: seconds(payload.value, 'nbf'),
    iat: seconds(payload.value, 'iat'),
  }
  return { header: header.text, payload: payload.text, times, emptySignature: !signature }
}

export function jwtStatus({ exp, nbf, iat }: JwtTimes, now: number) {
  if (exp != null && now >= exp) return { state: 'expired', text: '已过期' }
  if (nbf != null && now < nbf) return { state: 'early', text: '尚未生效' }
  if (exp === null || nbf === null || iat === null) return { state: 'invalid', text: '时间声明格式有误' }
  if (iat != null && now < iat) return { state: 'future', text: '签发时间晚于当前时间' }
  if (exp === undefined) return { state: 'missing', text: '未声明过期时间' }
  const remaining = Math.ceil(exp - now)
  const duration = remaining >= 86400 ? `${Math.floor(remaining / 86400)} 天` :
    remaining >= 3600 ? `${Math.floor(remaining / 3600)} 小时` :
    remaining >= 60 ? `${Math.floor(remaining / 60)} 分钟` : `${remaining} 秒`
  return { state: 'pending', text: `未过期 · 剩余 ${duration}` }
}
