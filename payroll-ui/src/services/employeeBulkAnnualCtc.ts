import { postJson } from './apiClient'

export type BulkAnnualCtcResult = { updated: number; unchanged: number }

export const setEmployeeAnnualCtc = (clientId: number, employeeIds: number[], annualCtc: string) =>
  postJson(`/api/employees/bulk-annual-ctc?clientId=${clientId}`, { employeeIds, annualCtc }, null as BulkAnnualCtcResult | null,
    { loader: false, toast: false, timeoutMs: 180000 })
