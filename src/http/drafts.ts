import type { SavedRequest } from './model'

const drafts = new Map<string, SavedRequest[]>()

export function newRequest(id: string, url = ''): SavedRequest {
  return { id, name: '', method: 'GET', url, query: [], headers: [], body: '', bodyType: 'none', timeoutMs: 15_000 }
}

export function draftsFor(projectId: string) {
  return drafts.get(projectId) ?? []
}

export function clearDrafts(projectId: string) {
  drafts.delete(projectId)
}

export function rememberDraft(projectId: string, draft: SavedRequest, previous?: SavedRequest) {
  drafts.set(projectId, projectId ? [draft, ...draftsFor(projectId).filter(item => item !== previous)] : [draft])
}

export function forgetDraft(projectId: string, draft: SavedRequest, removeTemplate = false) {
  const remaining = draftsFor(projectId).filter(item => removeTemplate ? item.id !== draft.id : item !== draft)
  if (remaining.length) drafts.set(projectId, remaining)
  else drafts.delete(projectId)
}
