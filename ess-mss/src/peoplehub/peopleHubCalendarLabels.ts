import type { CalendarDayInfo } from '../types'

const hindiStatuses: Record<string, string> = {
  present: 'उपस्थित',
  absent: 'अनुपस्थित',
  'half day': 'आधा दिन',
  halfday: 'आधा दिन',
  'not marked': 'दर्ज नहीं',
  notmarked: 'दर्ज नहीं',
  'week off': 'साप्ताहिक अवकाश',
  'weekly off': 'साप्ताहिक अवकाश',
  weeklyoff: 'साप्ताहिक अवकाश',
  holiday: 'छुट्टी',
  leave: 'अवकाश',
  approved: 'स्वीकृत',
  pending: 'लंबित',
  'pending approval': 'स्वीकृति लंबित',
  'on duty': 'ड्यूटी पर',
  late: 'देर से',
}

export function attendanceStatusLabel(status: string, language: 'en' | 'hi') {
  return language === 'hi' ? hindiStatuses[status.trim().toLowerCase()] ?? status : status
}

export function calendarDayLabel(day: CalendarDayInfo, language: 'en' | 'hi') {
  if (language === 'en') return day.label
  if (day.holiday) return `छुट्टी · ${day.holiday.name}`
  if (day.leave) return `${day.leave.leaveType} · ${attendanceStatusLabel(day.leave.status, language)}`
  return attendanceStatusLabel(day.status, language)
}
