import { getJsonResult, postJson } from './apiClient'

export type AttendancePayrollScheduleInput = {
  clientId: number
  policyBatchIds: string[]
  months: number[]
  time: string
}

export type AttendancePayrollSchedule = AttendancePayrollScheduleInput & {
  jobId: number
  isActive: boolean
  nextRunAt?: string | null
}

export const attendanceSchedulePolicyKey = (group: { policyBatchId?: string; id: number }) =>
  group.policyBatchId?.trim() || `group:${group.id}`

const endpoint = '/api/scheduled-jobs/attendance-payroll'

export const fetchAttendancePayrollSchedule = (clientId: number, signal?: AbortSignal) =>
  getJsonResult<AttendancePayrollSchedule | null>(`${endpoint}?clientId=${clientId}`, null, { signal, loader: false, toast: false })

export const saveAttendancePayrollSchedule = (input: AttendancePayrollScheduleInput) =>
  postJson<AttendancePayrollScheduleInput, AttendancePayrollSchedule | null>(endpoint, input, null, { loader: false, toast: false })
