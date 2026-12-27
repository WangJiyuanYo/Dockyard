export function base64(text: string, decode: boolean, urlSafe = false) {
  if (decode) {
    const source = text.replace(/\s/g, '')
    const normalized = urlSafe ? source.replace(/-/g, '+').replace(/_/g, '/') : source
    let bytes: string
    try {
      bytes = atob(normalized)
    } catch {
      throw new Error('Base64 格式有误，请检查字符、填充符和编码模式')
    }
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(Uint8Array.from(bytes, char => char.charCodeAt(0)))
    } catch {
      throw new Error('解码内容不是有效的 UTF-8 文本')
    }
  }
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  const encoded = btoa(binary)
  return urlSafe ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encoded
}

export function urlCodec(text: string, decode: boolean, whole = false) {
  try {
    if (whole) return decode ? decodeURI(text) : encodeURI(text)
    return decode ? decodeURIComponent(text) : encodeURIComponent(text)
  } catch {
    throw new Error('URL 转义序列有误，请检查 % 后的十六进制字符及 UTF-8 编码')
  }
}

export const algorithms = ['SHA-256', 'SHA-384', 'SHA-512', 'SHA-1'] as const

export async function digest(text: string, algorithm: typeof algorithms[number]) {
  const bytes = await crypto.subtle.digest(algorithm, new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}
