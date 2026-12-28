import { useEffect, useMemo, useRef, useState } from 'react'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { useNavigate } from 'react-router-dom'
import { Alert, Badge, Button, Drawer, Tag, Tooltip } from 'antd'
import { BellOutlined, ClockCircleOutlined, DollarOutlined, ExclamationCircleOutlined, EyeOutlined, LogoutOutlined, ReloadOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import DataTable, { type Column } from './DataTable'
import EmployeeResignationAction from './EmployeeResignationAction'
import { notifyEmployeeMasterSaved, onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { canReadPayrollInactivity, getPayrollInactivity, payrollInactivityMatchesScope, payrollInactivityScope } from '../services/payrollInactivityService'
import type { PayrollInactivityItem, PayrollInactivityKind, PayrollInactivityPage, PayrollInactivityReference } from '../services/payrollInactivityService'
import type { AuthUser } from '../types/payroll'
import { downloadXlsx } from '../utils/xlsx'
import './PayrollInactivityNotifications.css'

type Filter = PayrollInactivityKind | 'All'
const referenceLabels: Record<PayrollInactivityReference, string> = { Payroll: 'Payroll through', JoiningDate: 'Joining date', CreatedAt: 'Employee created', RehireDate: 'Rejoining date' }
const dateLabel = (value: string | null | undefined) => value ? new Date(value + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not available'
const monthLabel = (value: string | null) => value ? new Date(value + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : 'Never run'

const employeeRoute = (item: PayrollInactivityItem) => {
  const fallback = `/employees/master?clientId=${item.clientId}&employeeId=${item.employeeId}`
  try {
    const route = new URL(item.employeeRoute, window.location.origin)
    return route.origin === window.location.origin && route.pathname === '/employees/master'
      && Number(route.searchParams.get('clientId')) === item.clientId && Number(route.searchParams.get('employeeId')) === item.employeeId
      ? route.pathname + route.search : fallback
  } catch { return fallback }
}

const reasonLabel = (row: PayrollInactivityItem) => row.kind === 'PayrollGap' ? 'Payroll gap' : 'Never run'
const columns: Column<PayrollInactivityItem>[] = [
  { key: 'employeeName', label: 'Employee', width: 200, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <div className="payroll-inactivity-identity"><strong>{row.employeeName || row.employeeCode}</strong><span>{row.employeeCode}</span></div>, wrap: true },
  { key: 'clientName', label: 'Client / location', width: 205, value: row => [row.clientName, row.workLocation].filter(Boolean).join(' / '), render: row => <div className="payroll-inactivity-identity"><strong>{row.clientName}</strong><span>{row.workLocation || 'Location not supplied'}</span></div>, wrap: true },
  { key: 'kind', label: 'Reason', width: 182, value: reasonLabel, render: row => <div className="payroll-inactivity-reason"><Tag color={row.kind === 'PayrollGap' ? 'red' : 'gold'}>{reasonLabel(row)}</Tag><span>{row.kind === 'PayrollGap' ? `Last payroll: ${monthLabel(row.lastPayrollMonth)}` : 'No payroll recorded'}</span></div>, wrap: true },
  { key: 'referenceDate', label: 'Counted from', width: 165, render: row => <div className="payroll-inactivity-identity"><strong>{dateLabel(row.referenceDate)}</strong><span>{referenceLabels[row.referenceSource]}</span></div>, wrap: true },
  { key: 'daysWithoutPayroll', label: 'Days', width: 108, render: row => <span className={`payroll-inactivity-days is-${row.kind}`}><b>{row.daysWithoutPayroll}</b><small>days</small></span> },
]

function exportReminders(rows: PayrollInactivityItem[], asOfDate: string) {
  downloadXlsx(`Payroll-reminders-${asOfDate}.xlsx`, [{
    name: 'Payroll reminders', freezeRows: 1, styleHeaderRow: true, columnWidths: [20, 30, 36, 26, 18, 21, 22, 20, 24, 22],
    rows: [
      ['Employee code', 'Employee', 'Client', 'Work location', 'Reason', 'Last payroll month', 'Payroll through', 'Counted from', 'Reference', 'Days without payroll'],
      ...rows.map(row => [row.employeeCode, row.employeeName, row.clientName, row.workLocation, reasonLabel(row),
        row.lastPayrollMonth || '', row.lastPayrollThroughDate || '', row.referenceDate, referenceLabels[row.referenceSource], row.daysWithoutPayroll]),
    ],
  }])
}

export default function PayrollInactivityNotifications() {
  const session = useAuthSession()
  // The bell covers all permitted clients, independently of the active picker.
  const user = session?.originalUser ?? session?.user
  return user && canReadPayrollInactivity(user) ? <ReminderBell key={payrollInactivityScope(user)} user={user} /> : null
}

function ReminderBell({ user }: { user: AuthUser }) {
  const navigate = useNavigate()
  const canResign = user.permissions.some(permission => permission.toLowerCase() === 'employees.manage')
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Filter>('All')
  const [summary, setSummary] = useState<PayrollInactivityPage | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setResigning] = useState<PayrollInactivityItem | null>(null)
  const [revision, setRevision] = useState(0)
  const loadedRevision = useRef(-1)
  const refresh = () => setRevision(current => current + 1)
  const total = summary ? summary.payrollGapCount + summary.neverRunCount : 0
  const badgeError = error && !summary ? error : ''
  const rows = useMemo(() => {
    const items = summary?.items ?? []
    return kind === 'All' ? items : items.filter(row => row.kind === kind)
  }, [summary, kind])

  useEffect(() => {
    // A successful drawer read already supplied the current count. Closing it
    // drops the employee list without repeating the payroll scan.
    if (!open && loadedRevision.current === revision) {
      setSummary(current => current?.items.length ? { ...current, items: [] } : current)
      setLoading(false)
      return
    }
    const request = new AbortController()
    setLoading(true)
    setError('')
    const read = async () => {
      const response = await getPayrollInactivity(open ? { allRows: true } : { limit: 1 }, { signal: request.signal })
      if (request.signal.aborted) return
      if (!response.ok || !payrollInactivityMatchesScope(response.data, user))
        throw Error(response.error || 'Payroll reminders could not be loaded.')
      loadedRevision.current = revision
      setSummary(open ? response.data : { ...response.data, items: [] })
    }
    void read().catch(failure => {
      if (request.signal.aborted) return
      loadedRevision.current = -1
      setSummary(null)
      setError(failure instanceof Error ? failure.message : 'Payroll reminders could not be loaded.')
    }).finally(() => { if (!request.signal.aborted) setLoading(false) })
    return () => request.abort()
    // ReminderBell remounts when user, permissions or permitted clients change.
  }, [open, revision])

  useEffect(() => {
    let timer: number | undefined
    let pending = false
    const schedule = () => {
      pending = true
      window.clearTimeout(timer)
      if (document.visibilityState === 'hidden') return
      timer = window.setTimeout(() => { pending = false; refresh() }, 250)
    }
    const onVisible = () => { if (pending) schedule() }
    const stop = onEmployeeMasterSaved(0, schedule)
    window.addEventListener('frevo:regular-payroll-changed', schedule)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop()
      window.clearTimeout(timer)
      window.removeEventListener('frevo:regular-payroll-changed', schedule)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const openEmployee = (item: PayrollInactivityItem) => { setOpen(false); navigate(employeeRoute(item)) }
  return <>
    <Tooltip title={badgeError || `Payroll inactivity${summary ? ` · ${total} employees` : ''}`}>
      <Badge count={badgeError ? '!' : total} overflowCount={999} color={badgeError ? '#d59120' : '#e34d66'} offset={[-2, 2]}>
        <Button className="topbar-icon-btn payroll-inactivity-trigger" aria-label={`Payroll inactivity notifications${badgeError ? ' unavailable; open to retry' : summary ? ` (${total})` : ''}`}
          aria-haspopup="dialog" aria-expanded={open} onClick={() => { setKind('All'); setOpen(true) }}>
          <WorkspaceIcon icon="reminders"><BellOutlined /><DollarOutlined className="payroll-inactivity-currency" /></WorkspaceIcon>
        </Button>
      </Badge>
    </Tooltip>
    <Drawer className="payroll-inactivity-drawer" open={open} width="min(1160px,100vw)" onClose={() => { if (!selected) setOpen(false) }}
      closable={!selected} maskClosable={!selected} keyboard={!selected} destroyOnClose
      title={<div className="payroll-inactivity-heading"><span><BellOutlined /> Payroll reminders</span><strong>Employees to review</strong></div>}
      extra={<Button icon={<ReloadOutlined />} loading={loading} onClick={refresh} disabled={Boolean(selected)}>Refresh</Button>}>
      <div className="payroll-inactivity-summary" aria-label="Filter payroll reminders">
        <button className={`is-all${kind === 'All' ? ' is-selected' : ''}`} aria-pressed={kind === 'All'} onClick={() => setKind('All')}><span><BellOutlined /> All reminders</span><strong>{summary ? total : '—'}</strong><small>65+ days without payroll</small></button>
        <button className={`is-gap${kind === 'PayrollGap' ? ' is-selected' : ''}`} aria-pressed={kind === 'PayrollGap'} onClick={() => setKind('PayrollGap')}><span><ExclamationCircleOutlined /> Payroll gap</span><strong>{summary?.payrollGapCount ?? '—'}</strong><small>Previous payroll exists</small></button>
        <button className={`is-never${kind === 'NeverRun' ? ' is-selected' : ''}`} aria-pressed={kind === 'NeverRun'} onClick={() => setKind('NeverRun')}><span><ClockCircleOutlined /> Never run</span><strong>{summary?.neverRunCount ?? '—'}</strong><small>No payroll since joining / creation</small></button>
      </div>
      <p className="payroll-inactivity-context">{summary && <>As of {dateLabel(summary.asOfDate)} · </>}Active employees across your permitted clients. Counted from payroll coverage, joining or rejoining, or creation if the joining date is missing.</p>
      {error && <Alert showIcon type="warning" message={error} action={<Button size="small" disabled={loading} onClick={refresh}>Retry</Button>} />}
      <div className="payroll-inactivity-table">
        <DataTable<PayrollInactivityItem> key={kind} title={kind === 'All' ? 'All reminders' : kind === 'PayrollGap' ? 'Payroll gap' : 'Never run'}
          rows={rows} columns={columns} getRowId={row => row.employeeId} rowLabel="employees" fillHeight loading={loading}
          excelOnly exportDisabled={loading || !!error || !summary} onExcelExport={visible => { if (summary) exportReminders(visible, summary.asOfDate) }}
          emptyText={loading ? 'Loading payroll reminders...' : error ? 'Refresh to load payroll reminders.' : 'No matching employees'}
          rowClassName={row => row.kind === 'PayrollGap' ? 'payroll-inactivity-row-gap' : 'payroll-inactivity-row-never'} actionsWidth={canResign ? 206 : 130}
          actions={row => <><Button size="small" icon={<EyeOutlined />} onClick={() => openEmployee(row)}>View employee</Button>{canResign && <Button size="small" danger icon={<LogoutOutlined />} onClick={() => setResigning(row)}>Resign</Button>}</>} />
      </div>
    </Drawer>
    {selected && <EmployeeResignationAction key={selected.employeeId} hideTrigger open clientId={selected.clientId}
      employees={[{ id: selected.employeeId, employeeCode: selected.employeeCode, name: selected.employeeName }]}
      onOpenChange={value => { if (!value) setResigning(null) }} onSaved={() => {
        setResigning(null); notifyEmployeeMasterSaved(selected.clientId)
      }} />}
  </>
}
