import { useEffect, useState } from 'react'
import type { DailyAttendance, EmployeeDailyAttendance, EmployeeMonthlyAttendance, Holiday, LeaveRequest, User, View } from '../types'
import { getDailyAttendanceGridResult, getMonthlyAttendanceResult } from '../services/mssAttendanceService'
import { getCalendarDayInfo } from '../utils/employeeCalendar'
import { PeopleHubCalendar } from './PeopleHubCalendar'
import { attendanceStatusLabel, calendarDayLabel } from './peopleHubCalendarLabels'
import { usePeopleHub } from './PeopleHubLanguage'
import { ClassicPageActions } from '../components/ClassicPageActions'
import { isPolicyTimedPresent } from '../shared/attendanceShift'

const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
export function PeopleHubAttendanceCalendar({ month, rows, calendar, busy, requestAllowed, onRegularize }: {
  month: string; rows: DailyAttendance[]; calendar: { holidays: Holiday[]; requests: LeaveRequest[] }; busy: boolean; requestAllowed: boolean; onRegularize: (date: string) => void
}) {
  const { language, t } = usePeopleHub()
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN'
  const today = indiaDate.format(new Date())
  const [selectedDate, setSelectedDate] = useState<string>()
  const selected = selectedDate?.startsWith(month) ? selectedDate : today.startsWith(month) ? today : `${month}-01`
  const selectedRow = rows.find(row => row.attendanceDate.slice(0, 10) === selected)
  const todayRow = rows.find(row => row.attendanceDate.slice(0, 10) === today)
  const calendarRequests = calendar.requests.filter(request => /^(approved|pending|pending approval)$/i.test(request.status))
  const calendarData = { daily: rows, holidays: calendar.holidays, requests: calendarRequests }
  const selection = getCalendarDayInfo(selected, calendarData)
  const headline = new Date(`${month}-01T12:00:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' })
  return <section className="peoplehub-calendar-layout" aria-label={t('Attendance calendar', 'उपस्थिति कैलेंडर')}>
    <div className="peoplehub-calendar-frame">
      <div className="peoplehub-card peoplehub-panel peoplehub-full-calendar">
        <header><h3>📅 {headline}</h3></header>
        <PeopleHubCalendar month={month} {...calendarData} today={today} selectedDate={selected} onSelect={day => setSelectedDate(day.date)} />
      </div>
      <div className="peoplehub-calendar-side">
        <div className="peoplehub-card peoplehub-panel peoplehub-day-detail">
          <h3>📌 {t('Day details', 'दिन का विवरण')}</h3>
          <div aria-live="polite">
            <div className="ph-calendar-selection" key={selected}>
              <p>{new Date(`${selected}T12:00:00`).toLocaleDateString(locale, { dateStyle: 'long' })}</p>
              <strong>{busy && !selectedRow ? t('Loading…', 'लोड हो रहा है…') : calendarDayLabel(selection, language)}</strong>
              {selectedRow && <><p>{t('In', 'प्रवेश')} {selectedRow.checkInTime?.slice(0, 5) || '—'} · {t('Out', 'प्रस्थान')} {selectedRow.checkOutTime?.slice(0, 5) || '—'}</p>{selectedRow.remarks && <p>{selectedRow.remarks}</p>}</>}
            </div>
          </div>
          {requestAllowed && !busy && selection.canApply && selected <= today && <button className="peoplehub-button peoplehub-button--coral" type="button" onClick={() => onRegularize(selected)}>🛠️ {t('Regularize', 'उपस्थिति सुधारें')}</button>}
        </div>
        {today.startsWith(month) && <div className="peoplehub-card peoplehub-panel"><div className="peoplehub-today-log">
          <h3>🟢 {isPolicyTimedPresent(todayRow?.remarks) ? t('Policy timings', 'नीति के समय') : t('Today’s punches', 'आज की पंचिंग')}</h3>
          <span>{t('In', 'प्रवेश')} {todayRow?.checkInTime?.slice(0, 5) || '—'}</span><span>{t('Out', 'प्रस्थान')} {todayRow?.checkOutTime?.slice(0, 5) || '—'}</span>
        </div></div>}
      </div>
    </div>
  </section>
}

export function PeopleHubRequestsTabs({ view, permittedViews, onNavigate, onRegularize }: {
  view: View; permittedViews: ReadonlySet<View>; onNavigate: (view: View) => void; onRegularize: (kind: 'MissPunch' | 'OD') => void
}) {
  const { t } = usePeopleHub()
  return <nav className="peoplehub-request-tabs" aria-label={t('Request types', 'आवेदन के प्रकार')}>
    <button type="button" aria-current={view === 'Leave' ? 'page' : undefined} onClick={() => onNavigate('Leave')}>🌴 {t('Leave', 'अवकाश')}</button>
    <button type="button" onClick={() => onRegularize('MissPunch')}>🛠️ {t('Regularize', 'उपस्थिति सुधारें')}</button>
    <button type="button" onClick={() => onRegularize('OD')}>📍 {t('On duty', 'ड्यूटी पर')}</button>
    {permittedViews.has('Travel') && <button type="button" aria-current={view === 'Travel' ? 'page' : undefined} onClick={() => onNavigate('Travel')}>✈️ {t('Travel', 'यात्रा')}</button>}
    {permittedViews.has('Expense') && <button type="button" aria-current={view === 'Expense' ? 'page' : undefined} onClick={() => onNavigate('Expense')}>💳 {t('Expenses', 'खर्चे')}</button>}
  </nav>
}

type TeamData = { day: string; employees: EmployeeMonthlyAttendance[]; todayRows: EmployeeDailyAttendance[] }

export function PeopleHubTeam({ user, canReview, onReview }: { user: User; canReview: boolean; onReview: () => void }) {
  const { enabled, language, t } = usePeopleHub()
  const [state, setState] = useState<TeamData | 'error' | null>(null)
  const [refresh, setRefresh] = useState(0)
  const clientId = user.clientId
  useEffect(() => {
    if (!canReview || !clientId) return
    let active = true
    const day = indiaDate.format(new Date())
    const month = day.slice(0, 7)
    void Promise.all([getMonthlyAttendanceResult(clientId, month), getDailyAttendanceGridResult(clientId, month)]).then(([people, punches]) => {
      if (active) setState(people.ok && punches.ok ? { day, employees: people.data, todayRows: punches.data.filter(row => row.attendanceDate.slice(0, 10) === day) } : 'error')
    }).catch(() => { if (active) setState('error') })
    return () => { active = false }
  }, [clientId, canReview, refresh])

  const todayByEmployee = new Map(typeof state === 'object' && state ? state.todayRows.map(row => [row.employeeId, row]) : [])
  const reviewAction = canReview && <button className={enabled ? 'peoplehub-button' : 'ess-frevo-action'} type="button" onClick={onReview}>{t('Attendance review', 'उपस्थिति की समीक्षा')} →</button>
  return <section className={enabled ? 'peoplehub-panel peoplehub-team' : 'ess-classic-team peoplehub-team'}>
    {enabled ? <header><h3>👥 {t('My team today', 'आज मेरी टीम')}</h3>{reviewAction}</header> : <ClassicPageActions>{reviewAction}</ClassicPageActions>}
    {!canReview || !clientId ? <p>{t('Team attendance is available to accounts with Attendance Review access for their client.', 'टीम की उपस्थिति देखने के लिए अपने क्लाइंट की उपस्थिति समीक्षा की अनुमति चाहिए।')}</p>
      : state === 'error' ? <div role="alert" className="peoplehub-card peoplehub-panel"><p>{t('Team attendance could not be loaded.', 'टीम की उपस्थिति लोड नहीं हुई।')}</p><button className="peoplehub-button" type="button" onClick={() => { setState(null); setRefresh(value => value + 1) }}>{t('Retry', 'फिर कोशिश करें')}</button></div>
        : !state ? <p role="status">{t('Loading team attendance…', 'टीम की उपस्थिति लोड हो रही है…')}</p>
          : state.employees.length === 0 ? <p>{t('No employees found in your attendance scope.', 'आपके उपस्थिति दायरे में कोई कर्मचारी नहीं मिला।')}</p>
            : <div className="peoplehub-team-grid">{state.employees.map(employee => {
              const row = todayByEmployee.get(employee.employeeId)
              const status = row?.status || 'No attendance recorded'
              return <article className="peoplehub-card peoplehub-team-person" key={employee.employeeId}>
                <span aria-hidden="true">👤</span><h4>{employee.employeeName}</h4><small>{employee.employeeCode}</small>
                <b data-status={status.toLowerCase()}>{row?.status ? attendanceStatusLabel(status, language) : t('No attendance recorded', 'उपस्थिति दर्ज नहीं हुई')}</b>
                {(row?.checkInTime || row?.checkOutTime) && <small>{t('In', 'प्रवेश')} {row.checkInTime?.slice(0, 5) || '—'} · {t('Out', 'प्रस्थान')} {row.checkOutTime?.slice(0, 5) || '—'}</small>}
              </article>
            })}</div>}
  </section>
}
