import type { CSSProperties } from 'react'
import type { CalendarDayInfo } from '../types'
import { getCalendarDayInfo, type CalendarData } from '../utils/employeeCalendar'

type Props = CalendarData & {
  month: string
  onSelect: (day: CalendarDayInfo) => void
  presentation?: {
    className: string
    weekdays: string[]
    selectedDate?: string
    today: string
    label: (day: CalendarDayInfo) => string
    description: (day: CalendarDayInfo) => string
    badge?: (day: CalendarDayInfo) => string | undefined
    detail?: (day: CalendarDayInfo) => string | undefined
    tone?: (day: CalendarDayInfo) => string
  }
}

const englishWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function EmployeeCalendar({ month, requests, holidays, daily, onSelect, presentation }: Props) {
  const first = new Date(`${month}-01T00:00:00`)
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const cells = Array.from({ length: first.getDay() + days }, (_, index) => index < first.getDay() ? null : index - first.getDay() + 1)
  return <div className={`employee-calendar${presentation ? ` ${presentation.className}` : ''}`}>
    {(presentation?.weekdays ?? englishWeekdays).map(day => <div key={day}>{day}</div>)}
    {cells.map((day, index) => {
      const item = day ? getCalendarDayInfo(`${month}-${String(day).padStart(2, '0')}`, { requests, holidays, daily }) : null
      const pending = presentation && item?.leave && /^pending/i.test(item.leave.status)
      const description = presentation && item ? presentation.description(item) : undefined
      const badge = presentation && item ? presentation.badge?.(item) : undefined
      const detail = presentation && item ? presentation.detail?.(item) : undefined
      return <button type="button" className={`calendar-day ${item?.holiday ? 'holiday' : ''} ${item?.leave ? 'leave' : ''} ${item?.status.toLowerCase().replace(/\s+/g, '-') || ''}${pending ? ' leave-pending' : ''}`}
        key={index} onClick={() => item && onSelect(item)} disabled={!item} aria-hidden={presentation && !item ? true : undefined}
        aria-current={item && item.date === presentation?.today ? 'date' : undefined}
        aria-pressed={presentation && item ? item.date === presentation.selectedDate : undefined}
        aria-label={description} title={description} data-tone={presentation && item ? presentation.tone?.(item) : undefined}
        style={presentation && item ? { '--ph-day-index': index } as CSSProperties : undefined}>
        {item && <><b>{day}</b>{badge && <span className="ph-calendar-day-badge" aria-hidden="true">{badge}</span>}<small>{presentation ? presentation.label(item) : item.label}</small>{detail && <small>{detail}</small>}</>}
      </button>
    })}
  </div>
}
