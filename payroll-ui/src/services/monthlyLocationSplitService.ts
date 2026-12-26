import { getJsonResult, postJson } from './apiClient'
import type { SalarySplitPeriod } from '../types/payroll'
import type { MonthlySplitLine } from './payrollCalculationService'

export type SplitRow = { workLocationId: number; payableDays: number }
export type SplitContext = {
  version: string
  locations: { id: number; name: string; state: string }[]
  rows: SplitRow[]
}
export type SplitRequest = {
  clientId: number; employeeId: number; month: string; version: string
  payrollDays: number; allowBeforeJoiningDate: boolean; rows: SplitRow[]
}

const path = '/api/leave-attendance/attendance/manual-locations/monthly-split'
const options = { loader: false, toast: false }
export const saveSalarySplit = (request: {
  clientId: number; employeeId: number; month: string; revision: number; expectedPayable: number | null
  payrollDays: number; allowBeforeJoiningDate: boolean; rows: SalarySplitPeriod[]
}) => postJson('/api/leave-attendance/attendance/manual-locations/salary-split', request, null as { saved: boolean } | null, options)
export const getMonthlySplit = (clientId: number, employeeId: number, month: string, signal: AbortSignal) =>
  getJsonResult<SplitContext | null>(`${path}?clientId=${clientId}&employeeId=${employeeId}&month=${encodeURIComponent(month)}`, null, { ...options, signal, cache: 'no-store' })
export const previewMonthlySplit = (request: SplitRequest, signal: AbortSignal) =>
  postJson(`${path}/preview`, request, null as { monthlySplit: MonthlySplitLine[] } | null, { ...options, signal })
export const saveMonthlySplit = (request: SplitRequest) =>
  postJson(path, request, null as { saved: boolean } | null, options)
