import type { Client, Employee, PayRun, PayRunDiagnostics, PayrollAdjustment, RunEmployee } from '../types/payroll'
import { deleteJson, getBlob, getJson, getJsonResult, postEmpty, postJson, putJson, type ApiOptions, type ApiResult } from './apiClient'
import { payrollAdjustmentPayload } from '../utils/payrollAdjustmentIdentity'
import { clientDirectoryScopeVersion, filterActiveClientOptions } from './clientRequestScope'

type ClientDirectoryOptions = { loader?: boolean; forceRefresh?: boolean; timeoutMs?: number }
type ClientDirectoryCacheEntry = { expires: number; pending: Promise<ApiResult<EmployeeDirectoryClient[]>> }
const normalizeClientDirectoryRows = (rows: EmployeeDirectoryClient[]) => rows.map(client => ({ ...client, id: Number(client.id) })).filter(client => client.isActive && Number.isSafeInteger(client.id) && client.id > 0)
const clientDirectoryCache = new Map<string, ClientDirectoryCacheEntry>()
let clientDirectoryCacheScope = -1
export const clearClientDirectoryCache = () => { clientDirectoryCache.clear() }
async function clientDirectoryResult(path: string, options: ClientDirectoryOptions = {}) {
  const scope = clientDirectoryScopeVersion()
  if (scope !== clientDirectoryCacheScope) { clearClientDirectoryCache(); clientDirectoryCacheScope = scope }
  const cached = clientDirectoryCache.get(path)
  if (!options.forceRefresh && cached && cached.expires > Date.now()) return cached.pending
  const timeoutMs = options.timeoutMs ?? 15000
  const unavailable = (error: string): ApiResult<EmployeeDirectoryClient[]> => ({ ok: false, status: 0, data: [], error })
  const entry: ClientDirectoryCacheEntry = { expires: Date.now() + timeoutMs, pending: Promise.resolve(unavailable('Clients are loading.')) }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // Bound the whole lookup, including session preparation before fetch starts.
  const deadline = new Promise<ApiResult<EmployeeDirectoryClient[]>>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(unavailable('Client list timed out. Retry loading clients.')) }, timeoutMs) })
  const read = getJsonResult<EmployeeDirectoryClient[]>(path, [], { toast: false, loader: options.loader, timeoutMs, signal: controller.signal })
  entry.pending = Promise.race([read, deadline]).then(result => {
    if (scope !== clientDirectoryScopeVersion()) return unavailable('Client access changed. Reload the current client list.')
    if (!result.ok) return result
    if (!Array.isArray(result.data)) return unavailable('Unable to read clients. Retry loading clients.')
    entry.expires = Date.now() + 60_000
    return { ...result, data: normalizeClientDirectoryRows(result.data) }
  }).catch(() => unavailable('Clients could not be loaded. Retry loading clients.')).then(result => {
    if (!result.ok && clientDirectoryCache.get(path) === entry) clientDirectoryCache.delete(path)
    return result
  }).finally(() => { if (timer !== undefined) clearTimeout(timer) })
  clientDirectoryCache.set(path, entry)
  return entry.pending
}
async function clientDirectoryRows(path: string, options: ClientDirectoryOptions = {}) {
  const result = await clientDirectoryResult(path, options)
  return result.ok ? result.data : null
}
export const getClients = async (lookup = false, includeAssigned = false, options: ClientDirectoryOptions = {}) => filterActiveClientOptions(await clientDirectoryRows(`/api/clients${lookup ? '?lookup=true' : ''}`, options) || [], includeAssigned)
export const getClientsResult = async (lookup = false, includeAssigned = false, options: ClientDirectoryOptions = {}) => {
  const result = await clientDirectoryResult(`/api/clients${lookup ? '?lookup=true' : ''}`, options)
  if (!result.ok) return result
  if (!Array.isArray(result.data)) return { ...result, ok: false, data: [], error: 'Unable to read clients. Try loading settings again.' }
  return { ...result, data: filterActiveClientOptions(normalizeClientDirectoryRows(result.data), includeAssigned) }
}
export const getEmployees = (options?: ApiOptions) => getJson<Employee[]>('/api/employees', [], options)
export async function getEmployeeDirectoryResult(clientId: number, signal: AbortSignal): Promise<ApiResult<Employee[]>> {
  if (!Number.isSafeInteger(clientId) || clientId <= 0) return { ok: false, status: 0, data: [], error: 'Select a client.' }
  return getJsonResult<Employee[]>(`/api/employees/directory?clientId=${clientId}`, [], { signal, loader: false, toast: false })
}
export type SettingsEmployeeReference = Pick<Employee, 'id' | 'clientId' | 'department' | 'designation' | 'workLocationId' | 'isActive'>
export const getSettingsEmployeeReferences = () => getJson<SettingsEmployeeReference[]>('/api/employees?lookup=true', [])
export const getSettingsEmployeeReferencesResult = () => getJsonResult<SettingsEmployeeReference[]>('/api/employees?lookup=true', [], { toast: false })
export type EmployeeDirectoryClient = Client & { activeEmployeeCount?: number }
export const getEmployeeDirectoryClients = async () => {
  const rows = await clientDirectoryRows('/api/employees/clients', { loader: false })
  // The count summary is optional: keep the existing picker usable while an
  // older API is running or if only the summary request is unavailable.
  if (!rows) return getClients(true, false, { loader: false })
  return filterActiveClientOptions(rows)
}
export const getPayrollEmployeeOptions = () => getJson<Employee[]>('/api/payroll/employee-options', [])
export const getPayrollEmployeeMonthlyGross = (clientId: number, signal: AbortSignal) =>
  getJsonResult<Record<number, number>>(`/api/payroll/employee-options/monthly-gross?clientId=${clientId}`, {}, { signal, loader: false, toast: false })
export const getPayRuns = () => getJson<PayRun[]>('/api/pay-runs', [])
export const getPayRun = (id: number, options?: ApiOptions) => getJson<PayRun | null>(`/api/pay-runs/${id}`, null, options)
export const getPayRunDiagnostics = (id: number, options?: ApiOptions) => getJson<PayRunDiagnostics | null>(`/api/pay-runs/${id}/diagnostics`, null, options)
export type PayrollBonusOption = { id: number; name: string }
export const getPayrollBonusOptions = (clientId: number) => getJson<PayrollBonusOption[]>(`/api/payroll/bonus-options?clientId=${clientId}`, [], { loader: false, toast: false })
export const createPayRun = async (body: { clientId: number; payPeriod: string; payDate: string; totalWorkingDays: number; runType?: string; runName?: string; reason?: string; attendanceGroupId?: number; attendanceGroupIds?: number[]; attendancePolicyBatchId?: string; attendanceGroupName?: string; excludedEmployeeIds?: number[]; includedEmployeeIds?: number[]; adjustmentIds?: number[]; bonusComponentId?: number }) => {
  let existingPayRunId: number | undefined
  const result = await postJson<typeof body, PayRun | null>('/api/pay-runs', body, null, {
    ...(body.runType === 'Regular' && { loader: false }),
    timeoutMs: 180000,
    handleConflict: body.runType !== 'Regular' ? undefined : payload => {
      const conflict = payload as { existingPayRunId?: number; status?: string } | null
      const id = conflict?.existingPayRunId
      if (conflict?.status !== 'Failed' || !id || !Number.isSafeInteger(id) || id <= 0) return false
      existingPayRunId = id
      return true
    },
  })
  return { ...result, existingPayRunId }
}
export type CreatePayRunRequest = Parameters<typeof createPayRun>[0] & { adjustmentSourceReviewAcknowledgement?: { expectedFingerprint: string; confirmed: true } }
export const createSelectedPayRunDraft = (body: CreatePayRunRequest) => postJson<CreatePayRunRequest, PayRun | null>('/api/pay-runs/selected-draft', body, null, { timeoutMs: 180000, toast: false })
export const retryPayRun = (id: number) => postEmpty<PayRun | null>(`/api/pay-runs/${id}/retry`, null, { timeoutMs: 180000, toast: false })
export const updatePayRunEmployee = (payRunId: number, employee: RunEmployee) => putJson(`/api/pay-runs/${payRunId}/employees/${employee.employeeId}`, { presentDays: employee.presentDays, oneTimeEarnings: employee.oneTimeEarnings, oneTimeDeductions: employee.oneTimeDeductions, manualTds: employee.manualTds, isSkipped: employee.isSkipped }, null, { timeoutMs: 180000, timeoutMessage: 'Draft update could not be confirmed. Refresh this run before retrying.' })
export const runPayRunAction = (id: number, path: string, options?: ApiOptions) => postEmpty<PayRun | null>(`/api/pay-runs/${id}/${path}`, null, { timeoutMs: 120000, ...options })
type PlannedPaymentDate = { plannedPaymentDate: string | null }
export const savePlannedPayRunDate = (id: number, plannedPaymentDate: string | null) =>
  putJson<PlannedPaymentDate, PlannedPaymentDate | null>(`/api/pay-runs/${id}/planned-payment-date`, { plannedPaymentDate }, null, { loader: false, toast: false })
export const recordPayRunPayments = (id: number, body: { employeeIds: number[]; paymentDate: string }) => postJson<typeof body, PayRun | null>(`/api/pay-runs/${id}/payments`, body, null)
export const deletePayRun = (id: number) => deleteJson(`/api/pay-runs/${id}`, null)
export const getPayRunRegister = (id: number, signal: AbortSignal) =>
  getBlob(`/api/pay-runs/${id}/export`, { signal, cache: 'no-store' })
export const getPayrollAdjustments = (query: { clientId?: number; payPeriod?: string; status?: string } = {}) => {
  const params = new URLSearchParams()
  if (query.clientId) params.set('clientId', String(query.clientId))
  if (query.payPeriod) params.set('payPeriod', query.payPeriod)
  if (query.status) params.set('status', query.status)
  return getJson<PayrollAdjustment[]>(`/api/payroll-adjustments${params.size ? `?${params}` : ''}`, [])
}
export const saveBulkPayrollAdjustments = (employeeIds: number[], adjustment: PayrollAdjustment) =>
  postJson<unknown, PayrollAdjustment[]>("/api/payroll-adjustments/bulk", { clientId: adjustment.clientId, employeeIds, adjustment: payrollAdjustmentPayload(adjustment) }, [])
export const savePayrollAdjustment = (body: PayrollAdjustment) => postJson<PayrollAdjustment, PayrollAdjustment | null>('/api/payroll-adjustments', payrollAdjustmentPayload(body), null)
export const cancelPayrollAdjustment = (id: number) => deleteJson(`/api/payroll-adjustments/${id}`, null)
