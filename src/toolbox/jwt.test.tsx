import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { base64 } from './encoding'
import { decodeJwt, jwtStatus } from './jwt'
import { JwtDetails, JwtTool } from './JwtTool'
import { recognize } from './recognize'
import { WorkspaceContext } from './workspace'

const encode = (text: string) => base64(text, false, true)
const header = '{"alg":"example","typ":"JWT"}'
const token = (payload: string, head = header) => `${encode(head)}.${encode(payload)}.signatureOnlyForTest`

describe('本地查看 JWT', () => {
  it('解码带 Bearer 前缀的 UTF-8 内容，保留数字原文，不返回签名和原始令牌', () => {
    const input = token('{"sub":"开发坞 🚢","id":9007199254740993,"exp":123.5,"iat":-1,"nbf":0}')
    const data = decodeJwt(`  bEaReR   ${input}\n`)
    expect(JSON.parse(data.header)).toEqual(JSON.parse(header))
    expect(data.payload).toContain('"sub": "开发坞 🚢"')
    expect(data.payload).toContain('9007199254740993')
    expect(data.times).toEqual({ exp: 123.5, nbf: 0, iat: -1 })
    expect(JSON.stringify(data)).not.toContain('signatureOnlyForTest')
    expect(JSON.stringify(data)).not.toContain(input)
    expect(recognize(input)).toEqual([])
  })

  it('空签名只标记提示，签名内容不参与时间判断', () => {
    const input = token('{"exp":0}')
    expect(decodeJwt(input.slice(0, input.lastIndexOf('.') + 1)).emptySignature).toBe(true)
    expect(decodeJwt(input.replace('signatureOnlyForTest', 'x'))).toEqual(decodeJwt(input))
  })

  it('拒绝缺段、加密令牌、填充、非法字符、无效 UTF-8 和非对象', () => {
    const part = encode('{}')
    expect(() => decodeJwt('')).toThrow(/三段/)
    expect(() => decodeJwt(`${part}..x`)).toThrow(/三段/)
    expect(() => decodeJwt('a.b.c.d.e')).toThrow(/JWE/)
    expect(() => decodeJwt(`${part}=.${part}.x`)).toThrow(/Base64URL/)
    expect(() => decodeJwt(`${part}.${part}.a b`)).toThrow(/Base64URL/)
    expect(() => decodeJwt(`_w.${part}.x`)).toThrow(/头部.*UTF-8/)
    expect(() => decodeJwt(`${part}.A.x`)).toThrow(/载荷.*Base64URL/)
    expect(() => decodeJwt(token('{}', 'null'))).toThrow(/头部.*对象/)
    expect(() => decodeJwt(token('[]'))).toThrow(/载荷.*对象/)
    expect(() => decodeJwt('x'.repeat(1024 * 1024 + 1))).toThrow(/过长/)
  })

  it('语法错误不回显敏感片段或解析器原生消息', () => {
    const marker = 'private-payload-marker'
    expect(() => decodeJwt(token(marker))).toThrow(/^载荷不是有效的 JSON$/)
    expect(() => decodeJwt(token('{}', marker))).toThrow(/^头部不是有效的 JSON$/)
  })

  it('按秒判断生效和过期的临界点，支持小数和零值', () => {
    const { times } = decodeJwt(token('{"nbf":0,"iat":-2,"exp":1.5}'))
    expect(jwtStatus(times, -0.01).state).toBe('early')
    expect(jwtStatus(times, 0).state).toBe('pending')
    expect(jwtStatus(times, 1.499).text).toContain('剩余 1 秒')
    expect(jwtStatus(times, 1.5).text).toBe('已过期')
    expect(jwtStatus({ ...times, exp: 0 }, 0).state).toBe('expired')
  })

  it('区分时间缺失、非法值和未来签发，不把字符串或溢出值当作时间', () => {
    const { times } = decodeJwt(token('{"exp":"123","nbf":null,"iat":1e400}'))
    expect(times).toEqual({ exp: null, nbf: null, iat: null })
    expect(jwtStatus(times, 0).state).toBe('invalid')
    expect(jwtStatus(decodeJwt(token('{}')).times, 0).state).toBe('missing')
    expect(jwtStatus(decodeJwt(token('{"iat":1}')).times, 0).state).toBe('future')
    expect(decodeJwt(token('{"exp":8640000000001}')).times.exp).toBeNull()
  })

  it('输入框默认遮挡，明确未验签，不提供复制、导出或传递入口', () => {
    const panel = renderToStaticMarkup(<JwtTool />)
    expect(panel).toContain('type="password"')
    expect(panel).toContain('autoComplete="off"')
    expect(panel).toContain('仅解码，未验签')
    expect(panel).toContain('显示原文')
    expect(panel).toContain('清空 JWT')
    const input = token('{"exp":0,"nbf":-1,"iat":-2,"sub":"<script>"}')
    const details = renderToStaticMarkup(<JwtDetails data={decodeJwt(input)} />)
    expect(details).toContain('已过期')
    expect(details).toContain('1970-01-01T00:00:00.000Z')
    expect(details).toContain('1969-12-31T23:59:59.000Z')
    expect(details).toContain('1969-12-31T23:59:58.000Z')
    expect(details).toContain('&lt;script&gt;')
    expect(details).not.toContain(input)
    expect(panel + details).not.toMatch(/signatureOnlyForTest|复制|导出|传递|tb-send/)
  })

  it('切走标签时从页面移除解码内容和时钟', () => {
    const html = renderToStaticMarkup(
      <WorkspaceContext.Provider value={{ visible: false, dark: true, markDirty: () => {} }}>
        <JwtDetails data={decodeJwt(token('{"sub":"private","exp":9999999999}'))} />
      </WorkspaceContext.Provider>,
    )
    expect(html).toBe('')
  })
})
