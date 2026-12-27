import type { SavedRequest } from './model'

const drafts = new Map<string, SavedRequest[]>()

export function draftsFor(projectId: string) {
  return drafts.get(projectId) ?? []
}

export function clearDrafts(projectId: string) {
  drafts.delete(projectId)
}

export function rememberDraft(projectId: string, draft: SavedRequest, previous?: SavedRequest) {
  drafts.set(projectId, [draft, ...draftsFor(projectId).filter(item => item !== previous)])
}

export function forgetDraft(projectId: string, draft: SavedRequest, removeTemplate = false) {
  const remaining = draftsFor(projectId).filter(item => removeTemplate ? item.id !== draft.id : item !== draft)
  if (remaining.length) drafts.set(projectId, remaining)
  else drafts.delete(projectId)
}
