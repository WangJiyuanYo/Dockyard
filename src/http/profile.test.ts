import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { newProject } from '../model'
import { get, set } from '../store'
import { prepareProfile, type HttpProfile } from './model'
import { storeProfile } from './ProfilePanel'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))

const original: HttpProfile = {
  id: 'local-id', baseUrl: 'https://example.test/v1', hasToken: true,
  headers: [{ name: 'X-Tenant', enabled: true }],
}
const project = {
  ...newProject({ name: '示例', path: 'D:/demo', git: null, stack: [], scripts: [] }),
  httpProfiles: { Local: original },
}
const header = { name: 'X-Tenant', enabled: false, originalName: 'X-Tenant', value: '' }
const form = { baseUrl: 'https://EXAMPLE.test:443/v2/', headers: [header], token: '', forgetToken: false }

describe('HTTP 环境设置', () => {
  it('同源改路径或启停公共头时只引用旧 ID，替换和忘记令牌分别提交新值、空串', () => {
    expect(prepareProfile(project, form)).toEqual({
      projectId: project.id, environment: 'Local', previousId: original.id, baseUrl: form.baseUrl,
      headers: [{ name: header.name, enabled: false, value: null }], token: null,
    })
    expect(prepareProfile(project, { ...form, token: 'Bearer replacement' }).token).toBe('replacement')
    expect(prepareProfile(project, { ...form, forgetToken: true, token: 'discard' }).token).toBe('')
    expect(prepareProfile(project, { ...form, headers: [] }).headers).toEqual([])
  })

  it('新行、改名和不同环境均不能复用旧头值', () => {
    for (const row of [{ ...header, originalName: undefined }, { ...header, name: 'X-Other' }]) {
      expect(() => prepareProfile(project, { ...form, headers: [row] })).toThrow(/重新填写/)
    }
    expect(() => prepareProfile({ ...project, env: 'Dev' }, form)).toThrow(/重新填写/)
  })

  it.each(['http://example.test', 'https://example.test:444/v2', 'https://example.test.other/'])(
    '跨源保存不提交旧引用，要求重新填写或显式移除所有旧值 %#', baseUrl => {
      const changed = { ...form, baseUrl }
      expect(() => prepareProfile(project, changed)).toThrow(/跨源/)
      expect(() => prepareProfile(project, { ...changed, forgetToken: true })).toThrow(/跨源/)
      const headers = [{ ...header, value: 'new-value' }]
      expect(prepareProfile(project, { ...changed, headers, forgetToken: true })).toEqual({
        projectId: project.id, environment: 'Local', previousId: null, baseUrl, token: '',
        headers: [{ name: header.name, enabled: false, value: 'new-value' }],
      })
      expect(prepareProfile(project, { ...changed, headers, token: 'new-token' })).toMatchObject({
        previousId: null, token: 'new-token',
      })
    })

  it.each(['', '/v1', 'ftp://host', 'http://@host', 'https://user:pass@host', 'https://host/?',
    'https://host?a=b', 'https://host/#', 'https://host\\elsewhere', 'https://host/${env.KEY}', 'http://host/ x'])(
    '拒绝不安全的 Base URL %#', baseUrl => {
      expect(() => prepareProfile(project, { ...form, baseUrl })).toThrow(/Base URL/)
    })

  it('公共 Authorization 可独立使用，不能与现存或新填的 Token 共用', () => {
    const headers = [{ name: 'authorization', enabled: true, value: 'Basic demo' }]
    expect(() => prepareProfile(project, { ...form, headers })).toThrow(/reservedHeader/)
    expect(() => prepareProfile(project, { ...form, headers, token: 'new' })).toThrow(/reservedHeader/)
    expect(prepareProfile(project, { ...form, headers, forgetToken: true }).headers).toEqual(headers)
    for (const token of ['two words', 'Bearer ', 'a\nb', '前缀']) {
      expect(() => prepareProfile(project, { ...form, token })).toThrow(/Token/)
    }
  })

  it('停用行也检查非法字符、重复、保留头和令牌合计的行数及字节数', () => {
    for (const row of [{ name: 'Host' }, { name: 'invalid name' }, { value: 'x\ny' }]) {
      expect(() => prepareProfile(project, { ...form, headers: [{ ...header, ...row }] })).toThrow(/请求头/)
    }
    expect(() => prepareProfile(project, { ...form, headers: [header, { ...header, name: 'x-tenant' }] })).toThrow(/reservedHeader/)
    const rows = Array.from({ length: 96 }, (_, index) => ({ name: `X-${index}`, enabled: false, value: 'test' }))
    expect(() => prepareProfile(project, { ...form, headers: rows })).toThrow(/headerLimit/)
    expect(prepareProfile(project, { ...form, headers: rows, forgetToken: true }).headers).toHaveLength(96)
    const full = { ...form, headers: [], token: 'a'.repeat(65536 - 'Authorization: Bearer \r\n'.length) }
    expect(prepareProfile(project, full).token).toBe(full.token)
    expect(() => prepareProfile(project, { ...full, token: full.token + 'a' })).toThrow(/headerLimit/)
    expect(() => prepareProfile(project, { ...form, headers: [{ ...header, value: '测'.repeat(22000) }] })).toThrow(/headerLimit/)
  })

  it('立即持久化白名单元数据，保留并行变更，清除只影响指定环境', async () => {
    const previous = get()
    const dev = { ...original, id: 'dev-id' }
    const other = { ...project, id: 'other' }
    const latest = { ...project, env: 'Dev' as const, httpProfiles: { Local: original, Dev: dev } }
    const returned = { ...original, id: 'updated', token: 'not-for-state', headers: [{ ...header, value: 'private-value' }] }
    set({ data: { ...previous.data, projects: [latest, other], current: other.id }, ready: true })
    try {
      expect(await storeProfile(project, returned)).toBe(true)
      const [updated, unchanged] = get().data.projects
      expect(unchanged).toBe(other)
      expect(updated.httpProfiles?.Dev).toBe(dev)
      expect(updated.httpProfiles?.Local).toEqual({ ...original, id: 'updated', headers: [{ name: 'X-Tenant', enabled: false }] })
      expect(invoke).toHaveBeenCalledWith('save_state', { payload: JSON.stringify(get().data) })
      expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toMatch(/not-for-state|private-value|originalName/)
      await expect(storeProfile(project)).rejects.toThrow(/profileScope/)
      expect(await storeProfile({ ...updated, env: 'Local' })).toBe(true)
      expect(get().data.projects[0].httpProfiles).toEqual({ Dev: dev })
      expect(invoke).toHaveBeenCalledTimes(2)
    } finally {
      set(previous)
      vi.mocked(invoke).mockClear()
    }
  })
})
