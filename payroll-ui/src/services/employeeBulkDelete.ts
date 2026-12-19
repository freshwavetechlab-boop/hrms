import { postJson } from './apiClient'

export type BulkEmployeeDeleteRow = {
  employeeId: number
  employeeCode: string
  employeeName: string
  links: string[]
  canDelete: boolean
}

export type BulkEmployeeDeletePreview = {
  employees: BulkEmployeeDeleteRow[]
  eligibleEmployeeIds: number[]
  reviewToken: string
  unlinkReviewToken?: string
  unlinkableLoginLinks?: number
  unlinkableAttendanceMappings?: number
}

export type BulkEmployeeDeleteResult = {
  deletedEmployeeIds: number[]
  blockedEmployees: BulkEmployeeDeleteRow[]
}

const path = '/api/employees/bulk-delete'

export function previewBulkEmployeeDelete(clientId: number, employeeIds: number[], signal?: AbortSignal) {
  const body = { clientId, employeeIds }
  return postJson<typeof body, BulkEmployeeDeletePreview | null>(`${path}/preview`, body, null,
    { signal, loader: false, toast: false, timeoutMs: 120000 })
}

export function applyBulkEmployeeDelete(clientId: number, reviewToken: string) {
  const body = { clientId, reviewToken, permanent: true }
  return postJson<typeof body, BulkEmployeeDeleteResult | null>(path, body, null,
    { loader: false, toast: false, timeoutMs: 120000 })
}

export function unlinkBulkEmployeeDependencies(clientId: number, reviewToken: string, loginLinks: boolean, attendanceMappings: boolean) {
  const body = { clientId, reviewToken, loginLinks, attendanceMappings }
  return postJson<typeof body, { loginLinks: number; attendanceMappings: number } | null>(`${path}/unlink`, body, null,
    { loader: false, toast: false, timeoutMs: 120000 })
}
