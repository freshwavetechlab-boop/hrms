import type { CalendarDayInfo, DailyAttendance, Holiday, LeaveRequest } from '../types'

export type CalendarData = {
  requests: Pick<LeaveRequest, 'leaveType' | 'fromDate' | 'toDate' | 'status'>[]
  holidays: Holiday[]
  daily: DailyAttendance[]
}

export function getCalendarDayInfo(date: string, { requests, holidays, daily }: CalendarData): CalendarDayInfo {
  const leave = requests.find(item => item.fromDate.slice(0, 10) <= date && item.toDate.slice(0, 10) >= date)
  const holiday = holidays.find(item => item.startDate.slice(0, 10) <= date && item.endDate.slice(0, 10) >= date)
  const row = daily.find(item => item.attendanceDate.slice(0, 10) === date)
  const status = row?.status || 'Not marked'
  const label = holiday ? `Holiday: ${holiday.name}` : leave ? `${leave.leaveType}: ${leave.status}` : status
  return { date, status, label, canApply: !holiday && !leave && ['not marked', 'absent', 'half day'].includes(status.toLowerCase()), leave: leave && { leaveType: leave.leaveType, status: leave.status }, holiday: holiday && { name: holiday.name } }
}
