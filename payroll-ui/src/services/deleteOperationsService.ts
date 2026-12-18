import { getJsonResult, postJson } from './apiClient'

export type TalentDeletionPreview = {
  clientId: number
  clientCode: string
  clientName: string
  version: string
  groups: { label: string; count: number }[]
  blockers: string[]
  fileCount: number
  pipelineCount: number
}

export type TalentDeletionResult = { clientId: number; deletedRows: number; filesRemoved: number; filesPending: number }

const talentPath = (id: number) => `/api/security/delete-operations/talent-acquisition/${id}`

export const reviewTalentDeletion = (clientId: number, signal: AbortSignal) =>
  getJsonResult<TalentDeletionPreview | null>(`${talentPath(clientId)}/preview`, null,
    { signal, toast: false, loader: false, cache: 'no-store', timeoutMs: 120000 })

export const confirmTalentDeletion = (preview: TalentDeletionPreview, typedCode: string) =>
  postJson<object, TalentDeletionResult | null>(talentPath(preview.clientId),
    { clientId: preview.clientId, clientCode: typedCode.trim(), version: preview.version }, null,
    { toast: false, loader: false, timeoutMs: 540000, timeoutMessage: 'Deletion has not been confirmed. Refresh the counts before trying again.' })
