import type { AttendanceGroup } from '../types/payroll'

/** The saved policy sentinel is a wildcard, never an employee department/designation. */
export const attendancePolicyFilters = (values: string[]) => {
  const trimmed = values.map(value => value.trim()).filter(Boolean)
  if (trimmed.some(value => value.toLowerCase() === 'all')) return []
  return [...new Set(trimmed)].sort((a, b) => a.localeCompare(b))
}
export const matchesAttendancePolicyValue = (values: string[], value?: string | null) => {
  const filters = attendancePolicyFilters(values)
  return !filters.length || filters.some(filter => filter.toLowerCase() === (value || '').trim().toLowerCase())
}
export function soleClientAttendancePolicy(groups: AttendanceGroup[], activeEmployeeCount?: number) {
  const [group, ...others] = groups.filter(item => item.isActive)
  if (!group || others.length || !activeEmployeeCount || group.employeeIds.length !== activeEmployeeCount || group.workLocationId > 0) return undefined
  return attendancePolicyFilters([group.department]).length || attendancePolicyFilters([group.designation]).length ? undefined : group
}
