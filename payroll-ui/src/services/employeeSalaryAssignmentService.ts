import type { Employee, Structure } from '../types/payroll'
import { normalizeEmployeeImportPreflight } from '../utils/employeeImportReview'
import { reviewedSalaryAssignment } from '../utils/employeeSalaryTemplate'
import { buildXlsxBlob } from '../utils/xlsx'
import { preflightEmployeeImport } from './settingsService'

export async function prepareEmployeeSalaryAssignment(clientId: number, selected: Employee[], template: Pick<Structure, 'id' | 'name'>, removeTestPayroll: boolean) {
  if (!selected.length || selected.some(employee => employee.clientId !== clientId || !employee.isActive))
    throw new Error('Review the active employee selection for this client.')

  const templateId = String(template.id)
  const headers = ['Employee ID', 'Employee Code', 'Salary Template Id', 'Assign Salary Template Only', 'Assign Payroll Template Policy']
  const rows = selected.map(employee => [String(employee.id), employee.employeeCode, templateId, 'TRUE', 'TRUE'])
  if (removeTestPayroll) {
    headers.push('Remove Superseded Test Payroll')
    rows.forEach(row => row.push('TRUE'))
  }
  const blob = buildXlsxBlob([{ name: 'Employees', rows: [headers, ...rows] }])
  const file = new File([blob], `${template.name} assignment.xlsx`, { type: blob.type })
  const result = await preflightEmployeeImport(clientId, file, 'update', false, removeTestPayroll)
  if (!result.ok) throw new Error(result.error || 'Could not verify the selected salary assignments.')
  if (!result.data.supportsEmployeeSalaryTemplatePolicy) throw new Error('Update the API to enable employee salary template policies.')
  if (removeTestPayroll && !result.data.supportsTestPayrollRemoval) throw new Error('Update the API to review paid and unpaid test payroll removal.')

  const review = normalizeEmployeeImportPreflight(result.data)
  const { ready, alreadyAssigned, blocked, decisions } = reviewedSalaryAssignment(review, selected, templateId, removeTestPayroll)
  const updateIds = new Set(decisions.filter(decision => decision.action === 'update').map(decision => decision.employeeId))
  const testPayslips = review.rows.flatMap(row => updateIds.has(row.matchedEmployeeId ?? 0)
    ? (row.testPayslips ?? []).map(slip => ({ ...slip, employee: [row.matchedEmployeeCode, row.matchedEmployeeName].filter(Boolean).join(' · ') })) : [])
  return { file, reviewToken: review.reviewToken, decisions, ready, alreadyAssigned, blocked, testPayslips }
}
