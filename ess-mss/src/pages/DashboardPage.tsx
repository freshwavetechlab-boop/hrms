import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { AttendanceSummary, Birthday, CalendarDayInfo, DailyAttendance, Holiday, LeaveBalance, LeaveRequest, ProfileData, Task, User, View } from '../types'
import { essApi } from '../services/essApi'
import { showToast } from '../utils/ui'
import { EmployeeCalendar } from '../components/EmployeeCalendar'
import { Kpi } from '../components/Kpi'
import { canMarkAttendance } from '../utils/attendancePunch'
import { ArrowRightOutlined, CalendarOutlined, ClockCircleOutlined, FileTextOutlined, GiftOutlined, TeamOutlined, UserOutlined } from '@ant-design/icons'
import '../DashboardWorkspace.css'

export function DashboardPage({ user, manager, employeeSelf, setView }: { user: User; manager: boolean; employeeSelf: boolean; setView: (view: View) => void }) {
  const [profile, setProfile] = useState<ProfileData | null>(null), [balances, setBalances] = useState<LeaveBalance[]>([]), [requests, setRequests] = useState<LeaveRequest[]>([]), [tasks, setTasks] = useState<Task[]>([]), [month, setMonth] = useState(new Date().toISOString().slice(0, 7)), [attendance, setAttendance] = useState<AttendanceSummary | null>(null), [daily, setDaily] = useState<DailyAttendance[]>([]), [holidays, setHolidays] = useState<Holiday[]>([]), [birthdays, setBirthdays] = useState<Birthday[]>([]), [selectedDay, setSelectedDay] = useState<CalendarDayInfo | null>(null), [leaveCode, setLeaveCode] = useState(''), [reason, setReason] = useState('')
  const clientAttendanceOperator = user.permissions.some(permission => permission.toLowerCase() === 'mss.attendance.client.manage') && !employeeSelf
  useEffect(() => {
    if (!employeeSelf) {
      if (!clientAttendanceOperator) void essApi.tasks().then(setTasks)
      else setTasks([])
      setProfile(null); setBalances([]); setRequests([]); setAttendance(null); setDaily([]); setHolidays([]); setBirthdays([])
      return
    }
    void Promise.all([essApi.profile(), essApi.leaveBalances(), essApi.leaveRequests(), essApi.tasks(), essApi.birthdays()]).then(([person, leaveBalances, leaveRequests, pending, todayBirthdays]) => { setProfile(person); setBalances(leaveBalances); setRequests(leaveRequests); setTasks(pending); setBirthdays(todayBirthdays) })
  }, [clientAttendanceOperator, employeeSelf, user.email])
  useEffect(() => {
    if (!employeeSelf) return
    void Promise.all([essApi.attendance(month), essApi.dailyAttendance(month), essApi.holidays(month)]).then(([summary, dailyRows, clientHolidays]) => { setAttendance(summary); setDaily(dailyRows); setHolidays(clientHolidays) })
  }, [employeeSelf, month])
  useEffect(() => { setLeaveCode(current => current || balances[0]?.leaveCode || '') }, [balances])
  const totalLeave = balances.reduce((sum, row) => sum + Number(row.balance || 0), 0)
  const pendingLeave = requests.filter(request => request.status.toLowerCase().includes('pending')).length
  const openLeaveApply = () => {
    setView('Leave')
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('ess:leave:new')), 0)
  }
  const submitDayLeave = async (event: FormEvent) => { event.preventDefault(); if (!selectedDay) return; try { await essApi.createLeaveRequest({ leaveCode, fromDate: selectedDay.date, toDate: selectedDay.date, dayType: 'Full Day', reason }); showToast('Leave request submitted.', 'success'); setReason(''); setSelectedDay(null); setRequests(await essApi.leaveRequests()) } catch (e) { showToast(e instanceof Error ? e.message : 'Unable to submit leave request.', 'error') } }
  if (clientAttendanceOperator) return <div className="ess-home-workspace">
    <section className="dashboard-welcome">
      <div><span className="eyebrow">Client attendance</span><h3>Good day, {user.displayName.split(' ')[0]}.</h3><p>Review attendance for employees in your assigned client.</p></div>
      <button type="button" onClick={() => setView('Attendance Review')}><CalendarOutlined />Open attendance review</button>
    </section>
  </div>
  if (!employeeSelf) return <div className="ess-home-workspace">
    <section className="dashboard-welcome">
      <div><span className="eyebrow">Manager workspace</span><h3>Good day, {user.displayName.split(' ')[0]}.</h3><p>Review assigned approvals and open your team workspace.</p></div>
      <button type="button" onClick={() => setView('My Tasks')}><FileTextOutlined />Open tasks</button>
    </section>
    <div className="ess-home-manager-grid">
      <Kpi label="Pending approvals" value={String(tasks.length)} hint="Tasks assigned to you" />
      <section className="compact-card dashboard-actions">
        <h3><TeamOutlined />Team workspace</h3>
        <button type="button" onClick={() => setView('Team')}><TeamOutlined /><span>Team overview</span><ArrowRightOutlined className="home-action-arrow" /></button>
        <button type="button" onClick={() => setView('Approvals')}><FileTextOutlined /><span>Team approvals</span><ArrowRightOutlined className="home-action-arrow" /></button>
      </section>
    </div>
  </div>
  return <div className="ess-home-workspace">
    <section className="dashboard-welcome">
      <div><span className="eyebrow">Employee home</span><h3>Good day, {profile?.firstName || user.displayName.split(' ')[0]}.</h3><p>{profile?.designation || 'Your employee workspace'}{profile?.employeeCode ? ` · ${profile.employeeCode}` : ''}</p></div>
      <div className="ess-home-actions">{canMarkAttendance(user) && <button type="button" onClick={() => setView('Attendance')}><ClockCircleOutlined />Mark attendance</button>}<button className="ess-home-leave" type="button" onClick={openLeaveApply}><CalendarOutlined />Apply for leave</button></div>
    </section>
    <section className="kpi-grid">
      <Kpi label="Available leave" value={balances.length ? `${totalLeave}` : '-'} hint={balances.length ? 'Across your leave balances' : 'No leave balances uploaded'} />
      <Kpi label="Leave requests" value={`${pendingLeave}`} hint="Awaiting a decision" />
      <Kpi label="Pending tasks" value={`${tasks.length}`} hint={manager ? 'Approvals assigned to you' : 'Actions assigned to you'} />
    </section>
    <div className="ess-home-main-grid">
      <section className="attendance-home">
        <div><div><span className="eyebrow">Attendance & calendar</span><h3>{new Date(`${month}-01`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</h3></div><input aria-label="Calendar month" type="month" value={month} onChange={event => setMonth(event.target.value)} /></div>
        <section className="attendance-summary"><span>Present days <b>{attendance?.presentDays == null ? 'Not supplied' : attendance.presentDays}</b></span><span>Payable days <b>{attendance?.payableDays ?? '-'}</b></span><span>Working days <b>{attendance?.totalWorkingDays ?? '-'}</b></span></section>
        <EmployeeCalendar month={month} requests={requests} holidays={holidays} daily={daily} onSelect={setSelectedDay} />
      </section>
      <aside className="ess-home-side">
        <section className="compact-card dashboard-actions">
          <h3><CalendarOutlined />Quick actions</h3>
          <button type="button" onClick={openLeaveApply}><CalendarOutlined /><span>Apply leave</span><ArrowRightOutlined className="home-action-arrow" /></button>
          <button type="button" onClick={() => setView('Leave')}><ClockCircleOutlined /><span>Track leave requests</span><ArrowRightOutlined className="home-action-arrow" /></button>
          <button type="button" onClick={() => setView('My Tasks')}><FileTextOutlined /><span>Review my tasks</span>{tasks.length > 0 && <em>{tasks.length}</em>}<ArrowRightOutlined className="home-action-arrow" /></button>
          <button type="button" onClick={() => setView('My Profile')}><UserOutlined /><span>View my profile</span><ArrowRightOutlined className="home-action-arrow" /></button>
          <button type="button" onClick={() => setView('Pay')}><FileTextOutlined /><span>View payslips</span><ArrowRightOutlined className="home-action-arrow" /></button>
        </section>
        <section className="compact-card dashboard-requests"><h3><ClockCircleOutlined />Leave transactions</h3>{requests.slice(0, 4).map(request => <article key={request.id}><div><b>{request.leaveType}</b><span>{request.fromDate.slice(0, 10)} to {request.toDate.slice(0, 10)}</span></div><em>{request.status}</em></article>)}{!requests.length && <p>No leave requests yet. Your submitted requests will appear here.</p>}</section>
      </aside>
    </div>
    <section className="dashboard-grid">
      <section className="compact-card"><h3><CalendarOutlined />Upcoming holidays</h3>{holidays.length ? holidays.map(item => <p className="home-list" key={`${item.name}-${item.startDate}`}><b>{item.name}</b><span>{item.startDate.slice(0, 10)}</span></p>) : <p className="home-list">No holidays configured for this month.</p>}</section>
      <section className="compact-card"><h3><GiftOutlined />Today's birthdays</h3>{birthdays.length ? birthdays.map(item => <p className="home-list" key={item.name}><b>{item.name}</b><span>{item.department || 'Employee'}</span></p>) : <p className="home-list">No birthdays in your client today.</p>}</section>
    </section>
    {selectedDay && <div className="ess-modal-backdrop" onClick={() => setSelectedDay(null)}><form className="calendar-day-modal" onSubmit={submitDayLeave} onClick={event => event.stopPropagation()}><header><div><span className="eyebrow">Attendance day</span><h3>{new Date(`${selectedDay.date}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</h3></div><button type="button" aria-label="Close attendance day" onClick={() => setSelectedDay(null)}>x</button></header><p><b>Status:</b> {selectedDay.label}</p>{selectedDay.canApply ? <><label><span>Leave type</span><select value={leaveCode} onChange={e => setLeaveCode(e.target.value)}>{balances.map(row => <option value={row.leaveCode} key={row.leaveCode}>{row.leaveType} ({row.leaveCode}) / {row.balance}</option>)}</select></label><label><span>Reason</span><input required value={reason} onChange={e => setReason(e.target.value)} placeholder="Reason for leave" /></label><button type="submit">Apply leave for this day</button></> : null}</form></div>}
  </div>
}
