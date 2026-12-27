import { secretAssignment, type HttpResponse } from './model'

const guidance: Record<number, string> = {
  204: '请求成功，服务端未返回正文。',
  304: '资源未修改，请检查缓存条件。',
  400: '请求格式有误，请检查参数和正文。',
  401: '身份验证失败，请检查当前环境、继承开关和凭证有效期。',
  403: '访问被拒绝，请确认账号权限和资源范围。',
  404: '未找到资源，请检查 Base URL 前缀和请求路径。',
  405: '请求方法不受支持，请核对接口允许的方法。',
  408: '服务端等待请求超时，请检查连接和请求体大小。',
  409: '资源状态冲突，请核对版本或重复提交情况。',
  413: '请求体超出服务端限制，请缩小正文。',
  415: '服务端不支持该内容类型，请核对 Content-Type。',
  422: '参数校验失败，请核对必填字段和数据类型。',
  429: '请求过于频繁，请查看 Retry-After 后再试。',
  500: '服务内部错误，请结合追踪 ID 排查服务日志。',
  502: '网关收到无效响应，请检查上游服务。',
  503: '服务暂不可用，请检查服务状态或稍后重试。',
  504: '网关等待上游服务超时，请检查上游耗时。',
}

function statusHint(status: number) {
  if (guidance[status]) return guidance[status]
  if (status >= 500) return '服务端错误，请检查服务日志。'
  if (status >= 400) return '请求被拒绝，请核对接口要求。'
  if (status >= 300) return '收到重定向响应，未自动跟随。'
  return '请求成功'
}

type Fields = Record<string, unknown>
const isObject = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value)
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const traceHeader = /^(?:x-)?(?:trace-?id|request-?id|correlation-?id|b3-traceid|traceparent)$/i

function safeField(value: unknown, id = false) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return
  const text = String(value).trim()
  if (!text || text.length > 180 || (id && !identifier.test(text))) return
  if (/[\p{Cc}\p{Cf}]|•••|https?:\/\/|\?[\w-]+=/iu.test(text) || secretAssignment(text)) return
  return text
}

function field(objects: Fields[], names: string[], id = false) {
  for (const object of objects) {
    for (const name of names) {
      const text = safeField(object[name], id)
      if (text) return text
    }
  }
}

export function diagnose(result: HttpResponse & { concealed: boolean }) {
  const hint = statusHint(result.status)
  const trace = result.headers.filter(([name]) => traceHeader.test(name)).map(([, value]) => safeField(value, true)).find(Boolean)
  if (result.concealed || result.lossy || result.size > 512 * 1024) return { hint, trace }
  let body: unknown
  try { body = JSON.parse(result.body) } catch { return { hint, trace } }
  if (!isObject(body)) return { hint, trace }
  const objects = [body, body.error, Array.isArray(body.errors) && body.errors[0]].filter(isObject)
  const traceId = trace ?? field(objects, ['traceId', 'traceID', 'trace_id', 'requestId', 'requestID', 'request_id', 'correlationId', 'correlation_id'], true)
  const failed = result.status >= 400 || body.success === false || body.ok === false || !!body.error
  if (!failed) return { hint, trace: traceId }
  const code = field(objects, ['code', 'errorCode', 'error_code', 'errCode', 'errcode'], true)
    ?? (body.error_description ? safeField(body.error, true) : undefined)
  const message = field(objects, ['message', 'msg', 'detail', 'error_description', 'errorMessage', 'error_message', 'errMsg', 'errmsg', 'error', 'title'])
  return { hint: result.status >= 400 ? hint : '响应正文报告错误，请核对业务结果。', code, message, trace: traceId }
}
