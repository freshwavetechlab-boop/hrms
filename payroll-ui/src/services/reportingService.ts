import { getJson, getJsonResult, type ApiOptions } from './apiClient'
export type ReportResult = { title: string; columns: string[]; optionalColumns?: string[]; employeeColumns?: string[]; salaryComponentColumns?: string[]; billingIssues?: string[]; rows: Record<string, string | number | boolean | null>[] }
export type ReportFilters = { employmentType?: string; employeeCategory?: string; activeOnly?: boolean; month?: string; fromDate?: string; toDate?: string; payRunId?: number; employeeId?: number; componentCode?: string; employeeFields?: string[]; workLocationId?: number; billingRegionId?: number; billingState?: string }
const reportPath = (code: string, clientId: number, filters: ReportFilters = {}) => {
  const params = new URLSearchParams({ clientId: String(clientId) })
  if (filters.employmentType) params.set('employmentType', filters.employmentType)
  if (filters.employeeCategory) params.set('employeeCategory', filters.employeeCategory)
  if (filters.activeOnly) params.set('activeOnly', 'true')
  if (filters.month) params.set('month', filters.month)
  if (filters.fromDate) params.set('fromDate', filters.fromDate)
  if (filters.toDate) params.set('toDate', filters.toDate)
  if (filters.payRunId) params.set('payRunId', String(filters.payRunId))
  if (filters.employeeId) params.set('employeeId', String(filters.employeeId))
  if (filters.componentCode) params.set('componentCode', filters.componentCode)
  if (filters.workLocationId) params.set('workLocationId', String(filters.workLocationId))
  if (filters.billingState) params.set('billingState', filters.billingState)
  if (filters.billingRegionId) params.set('billingRegionId', String(filters.billingRegionId))
  for (const field of filters.employeeFields ?? []) params.append('employeeFields', field)
  return `/api/reports/${code}?${params}`
}
const emptyReport = (code: string): ReportResult => ({ title: code, columns: [], rows: [] })
export const runReport = (code: string, clientId: number, filters: ReportFilters = {}) => getJson<ReportResult>(reportPath(code, clientId, filters), emptyReport(code))
export const runReportResult = (code: string, clientId: number, filters: ReportFilters = {}, options: Pick<ApiOptions, 'signal' | 'loader'> = {}) => getJsonResult<ReportResult>(reportPath(code, clientId, filters), emptyReport(code), { toast: false, ...options })
