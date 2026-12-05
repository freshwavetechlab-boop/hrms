export const attendanceCycleDayOptions = Array.from({ length: 31 }, (_, index) => ({ label: String(index + 1), value: index + 1 }))
export const attendanceCycleEndOptions = [...attendanceCycleDayOptions.slice(0, 30), { value: 31, label: 'Last day of month' }]
export const suggestedAttendanceCycleEnd = (startDay: number) => startDay === 1 ? 31 : startDay - 1

export function currentAttendanceMonth() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

export function attendanceCycleIssue(startDay: number, endDay: number) {
  if (!Number.isInteger(startDay) || !Number.isInteger(endDay) || startDay < 1 || startDay > 31 || endDay < 1 || endDay > 31)
    return 'Select a cycle start and end day between 1 and 31.'
  if (startDay > 1 && endDay >= startDay) return 'Attendance cycle cannot exceed 31 days in any payroll month.'
  return ''
}

function dayInMonth(year: number, monthIndex: number, day: number) {
  const date = new Date(0)
  date.setUTCFullYear(year, monthIndex + 1, 0)
  date.setUTCDate(Math.min(Math.max(1, day), date.getUTCDate()))
  return date
}

export function attendanceCycleRange(month: string, startDay: number, endDay: number) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith('0000-') || attendanceCycleIssue(startDay, endDay)) return undefined
  const [year, monthNumber] = month.split('-').map(Number)
  const monthIndex = monthNumber - 1
  const start = dayInMonth(year, startDay > 1 ? monthIndex - 1 : monthIndex, startDay)
  const recurring = startDay > 1 && endDay === suggestedAttendanceCycleEnd(startDay)
  const end = dayInMonth(year, monthIndex, recurring ? startDay : endDay)
  if (recurring) end.setUTCDate(end.getUTCDate() - 1)
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10), days: (end.getTime() - start.getTime()) / 86400000 + 1 }
}

export function attendanceCyclePreview(month: string, startDay: number, endDay: number) {
  const range = attendanceCycleRange(month, startDay, endDay)
  if (!range) return { label: attendanceCycleIssue(startDay, endDay) || 'Select a payroll month', endLabel: '', days: 0 }
  const shortDate = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const endLabel = shortDate(range.end)
  return { label: `${shortDate(range.start)} - ${endLabel}`, endLabel, days: range.days }
}
