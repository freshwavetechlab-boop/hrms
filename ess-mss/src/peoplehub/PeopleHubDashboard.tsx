import { useCallback, useEffect, useState } from 'react'
import { AttendancePunchCard } from '../components/AttendancePunchCard'
import { essApi } from '../services/essApi'
import type { AttendanceSummary, DailyAttendance, Holiday, LeaveBalance, LeaveRequest, Task, User, View } from '../types'
import { canMarkAttendance } from '../utils/attendancePunch'
import { getCalendarDayInfo } from '../utils/employeeCalendar'
import { BubbleBounce } from './BubbleBounce'
import { PeopleHubCalendar } from './PeopleHubCalendar'
import { calendarDayLabel } from './peopleHubCalendarLabels'
import { usePeopleHub } from './PeopleHubLanguage'
import './PeopleHubDashboard.css'

type Props = {
  user: User
  employeeSelf: boolean
  manager: boolean
  setView: (view: View) => void
  permittedViews: ReadonlySet<View>
  soundEnabled: boolean
  onProgress?: (progress: { streak: number }) => void
  openAttendanceDate?: (date?: string) => void
}
type MonthData = { summary: AttendanceSummary | null; daily: DailyAttendance[]; holidays: Holiday[] }
type DashboardData = { balances: LeaveBalance[]; requests: LeaveRequest[]; tasks: Task[] }

const emptyMonth: MonthData = { summary: null, daily: [], holidays: [] }
const emptyDashboard: DashboardData = { balances: [], requests: [], tasks: [] }
const indiaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

function attendanceProgress(daily: DailyAttendance[], holidays: Holiday[], today: string) {
  const month = today.slice(0, 7)
  const states = new Map(daily.map(row => [row.attendanceDate.slice(0, 10), row.status.toLowerCase().replace(/\W+/g, '')]))
  const day = new Date(`${today}T00:00:00`)
  if (!states.has(today) || states.get(today) === 'notmarked') day.setDate(day.getDate() - 1)
  let streak = 0
  for (let date = dateKey(day); date.startsWith(month); date = dateKey(day)) {
    const status = states.get(date)
    if (status === 'present') streak += 1
    else if (status !== 'weeklyoff' && status !== 'weekoff' && status !== 'holiday' && !holidays.some(holiday => holiday.startDate.slice(0, 10) <= date && holiday.endDate.slice(0, 10) >= date)) break
    day.setDate(day.getDate() - 1)
  }
  return { streak }
}

export function PeopleHubDashboard({ user, employeeSelf, manager, setView, permittedViews, soundEnabled, onProgress, openAttendanceDate }: Props) {
  const { language, t } = usePeopleHub()
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN'
  const now = new Date()
  const today = indiaDate.format(now)
  const month = today.slice(0, 7)
  const monthLabel = now.toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })
  const firstName = user.displayName.trim().split(/\s+/, 1)[0]
  const [data, setData] = useState(emptyDashboard)
  const [attendance, setAttendance] = useState(emptyMonth)
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [dataError, setDataError] = useState(false)
  const [attendanceError, setAttendanceError] = useState(false)
  const [attendanceLoading, setAttendanceLoading] = useState(employeeSelf)
  const [selectedDate, setSelectedDate] = useState<string>()
  const canReviewAttendance = permittedViews.has('Attendance Review')
  const canOpenTasks = !employeeSelf && permittedViews.has('My Tasks')

  const getMonthData = useCallback(async () => {
    const [summary, daily, holidays] = await Promise.all([essApi.attendance(month), essApi.dailyAttendance(month), essApi.holidays(month)])
    return { summary, daily, holidays }
  }, [month])

  useEffect(() => {
    let active = true
    setLoading(true)
    setDataError(false)
    void Promise.all([
      employeeSelf ? essApi.leaveBalances() : [],
      employeeSelf ? essApi.leaveRequests() : [],
      canOpenTasks ? essApi.tasks() : [],
    ]).then(([balances, requests, tasks]) => {
      if (active) setData({ balances, requests, tasks })
    }).catch(() => { if (active) setDataError(true) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [canOpenTasks, employeeSelf, refresh, user.id, user.clientId, user.employeeId])

  useEffect(() => {
    if (!employeeSelf) return
    let active = true
    setAttendanceError(false)
    setAttendanceLoading(true)
    void getMonthData().then(result => { if (active) setAttendance(result) }).catch(() => { if (active) setAttendanceError(true) }).finally(() => { if (active) setAttendanceLoading(false) })
    return () => { active = false }
  }, [employeeSelf, getMonthData, refresh, user.id, user.clientId, user.employeeId])

  useEffect(() => {
    if (employeeSelf && !attendanceLoading && !attendanceError) onProgress?.(attendanceProgress(attendance.daily, attendance.holidays, today))
  }, [attendance.daily, attendance.holidays, attendanceError, attendanceLoading, employeeSelf, onProgress, today])

  async function loadAttendance() {
    try {
      setAttendance(await getMonthData())
      setAttendanceError(false)
    } catch (error) {
      setAttendanceError(true)
      throw error
    }
  }

  function openRequest(view: 'Leave' | 'Travel', action: string) {
    setView(view)
    window.setTimeout(() => window.dispatchEvent(new CustomEvent(action)), 0)
  }

  const errors = (dataError || attendanceError) && <div className="ph-dashboard-error" role="status"><span>{t('Some dashboard data could not load.', 'डैशबोर्ड की कुछ जानकारी लोड नहीं हुई।')}</span><button type="button" onClick={() => setRefresh(value => value + 1)}>{t('Retry', 'फिर कोशिश करें')}</button></div>
  const taskCount = loading || dataError ? '—' : data.tasks.length
  if (!employeeSelf) return <div className="ph-dashboard">
    {errors}
    <section className="ph-dashboard-card ph-welcome-card"><h2>{t('Hello', 'नमस्ते')}, {firstName}!</h2><div className="ph-quick-grid">
      {canOpenTasks && <button type="button" className="ph-quick-action ph-lavender" onClick={() => setView('My Tasks')}><span className="ph-quick-symbol" aria-hidden="true">🔔</span><span>{manager ? t('My approvals', 'मेरी स्वीकृतियाँ') : t('My tasks', 'मेरे कार्य')}</span><b>{taskCount}</b></button>}
      {canReviewAttendance && <button type="button" className="ph-quick-action ph-mint" onClick={() => setView('Attendance Review')}><span className="ph-quick-symbol" aria-hidden="true">📅</span><span>{t('Attendance review', 'उपस्थिति की समीक्षा')}</span></button>}
      {permittedViews.has('Support') && <button type="button" className="ph-quick-action ph-rose" onClick={() => setView('Support')}><span className="ph-quick-symbol" aria-hidden="true">💬</span><span>{t('Support', 'सहायता')}</span></button>}
    </div></section>
    <BubbleBounce soundEnabled={soundEnabled} />
  </div>

  const recordedHours = attendance.daily.map(day => day.totalHours).filter((hours): hours is number => typeof hours === 'number' && Number.isFinite(hours) && hours > 0)
  const averageMinutes = recordedHours.length ? Math.round(recordedHours.reduce((sum, hours) => sum + hours, 0) * 60 / recordedHours.length) : null
  const averageHours = averageMinutes === null ? '—' : `${Math.floor(averageMinutes / 60)}${t('h', ' घं')} ${String(averageMinutes % 60).padStart(2, '0')}${t('m', ' मि')}`
  const totalLeave = data.balances.length ? data.balances.reduce((sum, row) => sum + (Number(row.balance) || 0), 0) : '—'
  const canPunch = permittedViews.has('Attendance') && canMarkAttendance(user)
  const calendarRequests = data.requests.filter(request => /^(approved|pending|pending approval)$/i.test(request.status))
  const calendarData = { requests: calendarRequests, holidays: attendance.holidays, daily: attendance.daily }
  const selectedDay = selectedDate?.startsWith(month) ? getCalendarDayInfo(selectedDate, calendarData) : null
  const presentDays = attendance.summary?.presentDays ?? (attendance.daily.length ? attendance.daily.filter(day => day.status.toLowerCase() === 'present').length : '—')
  const lateMarks = attendance.daily.filter(day => ['late', 'latemark'].includes(day.status.toLowerCase().replace(/\W+/g, ''))).length
  return <div className="ph-dashboard">
    {errors}
    <div className={`ph-dashboard-overview${canPunch ? '' : ' ph-no-punch'}`}>
      {canPunch && <AttendancePunchCard user={user} onRecorded={loadAttendance} presentation="peoplehub" />}
      <section className="ph-metric-grid" aria-label={t('Attendance and leave totals', 'उपस्थिति और अवकाश का सारांश')}>
        <article className="ph-dashboard-card ph-metric"><span className="ph-metric-icon" aria-hidden="true">✅</span><b>{presentDays}</b><span>{t('Days present this month', 'इस महीने उपस्थिति के दिन')}</span></article>
        <article className="ph-dashboard-card ph-metric"><span className="ph-metric-icon" aria-hidden="true">⏱️</span><b>{averageHours}</b><span>{t('Average hours per day', 'औसत घंटे प्रति दिन')}</span></article>
        <article className="ph-dashboard-card ph-metric"><span className="ph-metric-icon" aria-hidden="true">🌴</span><b>{totalLeave}</b><span>{t('Leave balance', 'शेष अवकाश')}</span></article>
        <article className="ph-dashboard-card ph-metric"><span className="ph-metric-icon" aria-hidden="true">🐢</span><b>{lateMarks || '—'}</b><span>{t('Late marks', 'देर से उपस्थिति')}</span></article>
      </section>
    </div>
    <div className="ph-dashboard-detail">
      <section className="ph-dashboard-card ph-calendar-card">
        <header className="ph-section-head"><h2>📅 {monthLabel}</h2>{permittedViews.has('Attendance') && <button type="button" className="ph-text-action" onClick={() => setView('Attendance')}>{t('View attendance', 'उपस्थिति देखें')} →</button>}</header>
        {attendanceLoading && !attendance.daily.length ? <p className="ph-calendar-status" role="status">{t('Loading attendance…', 'उपस्थिति लोड हो रही है…')}</p> : attendanceError && !attendance.daily.length ? <p className="ph-calendar-status">{t('Attendance is unavailable.', 'उपस्थिति उपलब्ध नहीं है।')}</p> : <PeopleHubCalendar month={month} {...calendarData} today={today} selectedDate={selectedDay?.date} onSelect={day => setSelectedDate(day.date)} overview />}
        {selectedDay && <div className="ph-day-detail ph-calendar-selection" key={selectedDay.date}><span role="status"><b>{new Date(`${selectedDay.date}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short' })}</b> · {calendarDayLabel(selectedDay, language)}</span>{openAttendanceDate && selectedDay.canApply && selectedDay.date <= today && permittedViews.has('Attendance') && <button type="button" className="ph-text-action" onClick={() => openAttendanceDate(selectedDay.date)}>{t('Regularize this date', 'इस तारीख की उपस्थिति ठीक करें')} →</button>}</div>}
      </section>
      <section className="ph-dashboard-card ph-actions-card">
        <header className="ph-section-head"><h2>⚡ {t('Quick actions', 'ज़रूरी काम')}</h2></header>
        <div className="ph-quick-grid">
          {permittedViews.has('Leave') && <button type="button" className="ph-quick-action ph-lavender" onClick={() => openRequest('Leave', 'ess:leave:new')}><span className="ph-quick-symbol" aria-hidden="true">🌴</span><span>{t('Apply for leave', 'अवकाश का आवेदन')}</span></button>}
          {permittedViews.has('Attendance') && <button type="button" className="ph-quick-action ph-peach" onClick={() => openAttendanceDate ? openAttendanceDate() : setView('Attendance')}><span className="ph-quick-symbol" aria-hidden="true">🛠️</span><span>{t('Regularize', 'उपस्थिति सुधारें')}</span></button>}
          {permittedViews.has('Travel') && <button type="button" className="ph-quick-action ph-mint" onClick={() => openRequest('Travel', 'ess:travel:new')}><span className="ph-quick-symbol" aria-hidden="true">✈️</span><span>{t('Travel', 'यात्रा')}</span></button>}
          {permittedViews.has('Support') && <button type="button" className="ph-quick-action ph-rose" onClick={() => setView('Support')}><span className="ph-quick-symbol" aria-hidden="true">🙋</span><span>{t('HR support', 'HR सहायता')}</span></button>}
          {permittedViews.has('Pay') && <button type="button" className="ph-quick-action ph-sun" onClick={() => setView('Pay')}><span className="ph-quick-symbol" aria-hidden="true">💰</span><span>{t('Payslip', 'वेतन पर्ची')}</span></button>}
          {permittedViews.has('My Profile') && <button type="button" className="ph-quick-action ph-sky" onClick={() => setView('My Profile')}><span className="ph-quick-symbol" aria-hidden="true">👤</span><span>{t('My profile', 'मेरी प्रोफ़ाइल')}</span></button>}
        </div>
      </section>
    </div>
    <BubbleBounce soundEnabled={soundEnabled} />
  </div>
}
