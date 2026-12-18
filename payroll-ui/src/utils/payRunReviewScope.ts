import type { PayRun } from '../types/payroll'
import type { AttendancePayrollReturn } from './payrollAttendanceNavigation'

type ReviewRun = Pick<PayRun, 'clientId' | 'status' | 'runType' | 'runCode' | 'attendancePolicyBatchId'>
type ReviewScope = {
  clientId: number
  offCycle: boolean
  policyBatchId?: string
  regularRunCode: string
  legacyRegularRunCode: string
}

const reviewStatuses = new Set(['AwaitingProcessing', 'Draft', 'Queued', 'Processing', 'Failed', 'Pending Approval', 'Approved'])

export function matchesPayRunReviewScope(run: ReviewRun, scope: ReviewScope): boolean {
  if (run.clientId !== scope.clientId || !reviewStatuses.has(run.status)) return false
  if (scope.offCycle) return run.runType === 'Off Cycle'
  if (run.runType === 'Off Cycle') return false
  if (scope.policyBatchId?.startsWith('default:')) return run.attendancePolicyBatchId === scope.policyBatchId

  // Older regular drafts predate policy binding; replacing a policy must not hide them from review.
  if (!run.attendancePolicyBatchId && /^REGULAR(?:-E-[A-F0-9]{8})$/i.test(run.runCode)) return true

  return scope.policyBatchId
    ? (run.attendancePolicyBatchId
      ? run.attendancePolicyBatchId === scope.policyBatchId
      : [scope.regularRunCode, scope.legacyRegularRunCode].includes(run.runCode))
    : run.runCode === scope.regularRunCode
}

export function matchesAttendanceReturnDraft(run: PayRun, route: AttendancePayrollReturn, scope: ReviewScope): boolean {
  if (route.step !== 'run' || !route.employeeIds.length || run.status !== 'Draft' || run.clientId !== route.clientId || run.payPeriod !== route.period
    || !matchesPayRunReviewScope(run, scope)) return false
  return matchesPayRunEmployees(run, route.employeeIds)
}

// Failed calculations can have no saved rows, or only a partial set of results.
export function payRunEmployeeIds(run: PayRun): number[] {
  let savedIds: unknown = run.status !== 'Failed' && run.employees?.length ? run.employees.map(row => row.employeeId) : undefined
  if (!savedIds) {
    try {
      const request: unknown = JSON.parse(run.requestJson || '{}')
      if (request && typeof request === 'object') {
        if ('includedEmployeeIds' in request) savedIds = request.includedEmployeeIds
        else if ('IncludedEmployeeIds' in request) savedIds = request.IncludedEmployeeIds
      }
    } catch { return [] }
  }
  if (savedIds == null && run.status === 'Failed') savedIds = run.employees?.map(row => row.employeeId)
  return Array.isArray(savedIds) && savedIds.every(id => Number.isSafeInteger(id) && id > 0) && new Set(savedIds).size === savedIds.length ? savedIds : []
}

export function matchesPayRunEmployees(run: PayRun, employeeIds: number[]): boolean {
  const ids = new Set(payRunEmployeeIds(run))
  return ids.size > 0 && ids.size === employeeIds.length && employeeIds.every(id => ids.has(id))
}
