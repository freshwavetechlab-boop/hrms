import type { ComponentProps } from 'react'
import { EmployeeCalendar } from '../components/EmployeeCalendar'
import type { CalendarDayInfo } from '../types'
import { attendanceTimeRange, isPolicyTimedPresent } from '../shared/attendanceShift'
import { usePeopleHub } from './PeopleHubLanguage'
import { calendarDayLabel } from './peopleHubCalendarLabels'
import './PeopleHubCalendar.css'

const weekdays = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
}

const icons: Record<string, string> = { present: '✓', pending: '⏳', leave: '🌴', absent: '!', holiday: '🎉', half: '◐', off: '·', duty: '📍' }

function dayTone(day: CalendarDayInfo, today: string) {
  if (day.holiday) return 'holiday'
  if (day.leave) return /^pending/i.test(day.leave.status) ? 'pending' : 'leave'
  switch (day.status.toLowerCase().replace(/[^a-z]+/g, '')) {
    case 'present': return 'present'
    case 'absent': return 'absent'
    case 'halfday': return 'half'
    case 'holiday': return 'holiday'
    case 'weeklyoff':
    case 'weekoff': return 'off'
    case 'pending':
    case 'pendingapproval': return 'pending'
    case 'onduty': return 'duty'
    case 'leave': return 'leave'
    case 'notmarked': return day.date > today ? 'future' : 'unmarked'
    default: return 'other'
  }
}

type Props = Omit<ComponentProps<typeof EmployeeCalendar>, 'presentation'> & { today: string; selectedDate?: string; overview?: boolean }

export function PeopleHubCalendar({ today, selectedDate, overview = false, ...calendar }: Props) {
  const { language, t } = usePeopleHub()
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN'
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full' })
  const numberFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const attendanceByDate = new Map(calendar.daily.map(row => [row.attendanceDate.slice(0, 10), row]))
  const tone = (day: CalendarDayInfo) => dayTone(day, today)
  const badge = (day: CalendarDayInfo) => {
    const hours = attendanceByDate.get(day.date)?.totalHours
    if (tone(day) === 'present' && typeof hours === 'number' && Number.isFinite(hours) && hours > 0) {
      return `${numberFormat.format(hours)} ${t('h', 'घं')}`
    }
    return icons[tone(day)]
  }
  const timings = (day: CalendarDayInfo) => {
    const record = attendanceByDate.get(day.date)
    return attendanceTimeRange(record?.checkInTime, record?.checkOutTime)
  }
  return <div className={`ph-calendar${overview ? ' ph-calendar-overview' : ''}`}>
    <div className="ph-calendar-legend" aria-label={t('Attendance status key', 'उपस्थिति रंग संकेत')}>
      <span data-tone="present">{t('Present', 'उपस्थित')}</span>
      <span data-tone="leave">{t('Leave', 'अवकाश')}</span>
      <span data-tone="absent">{t('Absent', 'अनुपस्थित')}</span>
      <span data-tone="holiday">{t('Holiday', 'छुट्टी')}</span>
      <span data-tone="pending">{t('Pending', 'लंबित')}</span>
    </div>
    <EmployeeCalendar {...calendar} key={calendar.month} presentation={{
      className: 'ph-calendar-grid', weekdays: weekdays[language], today, selectedDate,
      tone, badge,
      label: day => ['unmarked', 'future'].includes(tone(day)) ? '' : calendarDayLabel(day, language),
      detail: overview ? undefined : timings,
      description: day => {
        const status = `${dateFormat.format(new Date(`${day.date}T12:00:00`))} · ${calendarDayLabel(day, language)}`
        const times = overview ? '' : timings(day)
        const label = isPolicyTimedPresent(attendanceByDate.get(day.date)?.remarks) ? t('Policy In/Out', 'नीति के अनुसार प्रवेश / प्रस्थान') : t('In/Out', 'प्रवेश / प्रस्थान')
        return times ? `${status} · ${label} ${times}` : status
      },
    }} />
  </div>
}
