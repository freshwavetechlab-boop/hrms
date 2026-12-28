import { postJson } from './apiClient'

export type BulkEmployeeDeleteRow = {
  employeeId: number
  employeeCode: string
  employeeName: string
  links: string[]
  canDelete: boolean
  groups?: { key: string; label: string; count: number }[]
}

export type BulkEmployeeDeletePreview = {
  employees: BulkEmployeeDeleteRow[]
  eligibleEmployeeIds: number[]
  reviewToken: string
  unlinkReviewToken?: string
  unlinkableLoginLinks?: number
  unlinkableAttendanceMappings?: number
  cleanupKeys?: string[]
  canReviewLinks?: boolean
}

export type EmployeeCleanupPreview = {
  reviewToken: string
  removable: number
  children?: { key: string; label: string; count: number }[]
  steps?: { label: string; action: 'delete' | 'unlink' | 'archive'; count: number }[]
  action?: 'delete' | 'unlink' | 'archive' | 'bulk'
  reason?: string
  rows: { employeeId: number; employeeCode: string; count: number; removable: number; firstPeriod: string; lastPeriod: string; protection: string }[]
}

export const allEmployeeLinks = 'all-links'

export function employeeLinkAction(key: string) {
  if (['logins', 'attendance-policy', 'reporting', 'manager-users', 'offers'].includes(key)
    || key.startsWith('payrun_step_logs.')) return 'Unlink'
  if (key === 'profile-documents' || key.startsWith('entity_attachments.')) return 'Archive'
  return 'Delete'
}

export function canApplyLinkPlan(plan: EmployeeCleanupPreview | undefined, all: boolean) {
  if (!plan?.reviewToken || !plan.removable || plan.children?.length) return false
  if (!all) return plan.action !== 'bulk'
  return plan.action === 'bulk' && !!plan.steps?.length
    && plan.steps.reduce((sum, step) => sum + step.count, 0) === plan.removable
    && plan.rows.reduce((sum, row) => sum + row.removable, 0) === plan.removable
}

export function blockingRecordGroups(rows: BulkEmployeeDeleteRow[]) {
  const groups = new Map<string, { key: string; label: string; count: number; employeeIds: number[] }>()
  for (const row of rows) {
    for (const { key, label, count } of row.groups ?? []) {
      const group = groups.get(key) ?? { key, label, count: 0, employeeIds: [] }
      group.count += count
      group.employeeIds.push(row.employeeId)
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}

export type BulkEmployeeDeleteResult = {
  deletedEmployeeIds: number[]
  blockedEmployees: BulkEmployeeDeleteRow[]
}

const path = '/api/employees/bulk-delete'

export function previewEmployeeCleanup(clientId: number, employeeIds: number[], group: string, signal: AbortSignal, children?: string[]) {
  const body = { clientId, employeeIds, group, ...(children && { path: children }) }
  return postJson<typeof body, EmployeeCleanupPreview | null>(`${path}/cleanup/preview`, body, null,
    { signal, loader: false, toast: false, timeoutMs: 120000 })
}

export function applyEmployeeCleanup(clientId: number, reviewToken: string) {
  const body = { clientId, reviewToken, permanent: true }
  return postJson<typeof body, { deleted: number } | null>(`${path}/cleanup`, body, null,
    { loader: false, toast: false, timeoutMs: 120000 })
}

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
