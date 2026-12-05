import type { AttendanceSettings } from '../types/payroll'

export function validateAttendanceRules(form: AttendanceSettings) {
  const errors: string[] = []
  if (form.minimumHoursForHalfDay <= 0 || form.minimumHoursForFullDay <= 0 || form.maximumHoursAllowedForFullDay <= 0) errors.push('Workday duration hours must be greater than zero.')
  if (form.minimumHoursForHalfDay > form.minimumHoursForFullDay) errors.push('Half-day minimum hours cannot exceed full-day minimum hours.')
  if (form.minimumHoursForFullDay > form.maximumHoursAllowedForFullDay) errors.push('Full-day minimum hours cannot exceed maximum full-day hours.')
  if (form.maximumHoursAllowedForFullDay > 24) errors.push('Maximum hours cannot exceed 24.')
  if (form.regularizationWindow === 'Limited by past days' && form.pastDaysAllowed < 0) errors.push('Past days allowed cannot be negative.')
  if (form.restrictRegularizationRequestsPerMonth && form.maxRegularizationRequestsPerMonth <= 0) errors.push('Max regularization requests per month must be greater than zero.')
  return errors
}
