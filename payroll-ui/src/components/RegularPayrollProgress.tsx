import { useMemo, useState, type CSSProperties } from 'react'
import { Input, Modal } from 'antd'
import { DownloadOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons'
import { useToast } from './ToastProvider'
import type { Employee } from '../types/payroll'
import type { regularPayrollProgress } from '../utils/regularPayrollProgress'
import './RegularPayrollProgress.css'

const statuses = [
  { key: 'completed', label: 'Payroll calculated' },
  { key: 'ready', label: 'Attendance ready' },
  { key: 'attendancePending', label: 'Attendance pending' },
  { key: 'otherPending', label: 'Needs review' },
] as const
type Status = typeof statuses[number]['key']
type Progress = ReturnType<typeof regularPayrollProgress>

const displayName = (employee: Employee) => `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || employee.employeeCode
const percent = (count: number, total: number) => `${total > 0 ? count / total * 100 : 0}%`

export default function RegularPayrollProgress({ progress, loading, unavailable, selectedCount, onDownloadPending }: {
  progress: Progress | null; loading: boolean; unavailable: boolean; selectedCount: number
  onDownloadPending?: (employees: Employee[]) => boolean
}) {
  const notify = useToast()
  const downloadPending = () => {
    if (!progress?.attendancePending.length || !onDownloadPending) return
    try {
      if (onDownloadPending(progress.attendancePending))
        notify('Some employees require separate attendance entry. See the Review separately sheet for details.', 'info')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not download pending attendance.', 'error')
    }
  }
  const [openStatus, setOpenStatus] = useState<Status | null>(null)
  const [search, setSearch] = useState('')
  const status = statuses.find(item => item.key === openStatus)
  const filtered = useMemo(() => {
    if (!progress || !openStatus) return []
    const query = search.trim().toLocaleLowerCase()
    return progress[openStatus].filter(employee => `${displayName(employee)} ${employee.employeeCode}`.toLocaleLowerCase().includes(query))
  }, [openStatus, progress, search])
  const showEmployees = (key: Status) => { setSearch(''); setOpenStatus(key) }

  if (!progress) return <div className="regular-payroll-progress">
    <h3>Monthly progress</h3>
    {loading && <div className="regular-payroll-progress-summary" aria-hidden="true">
      <span className="regular-payroll-progress-placeholder-ring" />
      <div className="regular-payroll-progress-placeholder-legend"><span /><span /><span /><span /></div>
    </div>}
    <p role="status">{loading ? 'Checking payroll and attendance…' : unavailable ? 'Progress could not be loaded.' : 'Select a payroll policy to see progress.'}</p>
  </div>

  const remaining = progress.total - progress.completed.length
  const readyPreview = progress.ready.slice(0, 2)

  return <section className="regular-payroll-progress" aria-label="Monthly payroll progress">
    <h3>Monthly progress</h3>
    {progress.total > 0 ? <>
      <div className="regular-payroll-progress-summary">
        <div className="regular-payroll-progress-ring" role="img" aria-label={`${progress.completed.length} of ${progress.total} active employees calculated. ${progress.ready.length} of ${remaining} remaining employees have attendance ready.`}
          style={{ '--payroll-completed-share': percent(progress.completed.length, progress.total) } as CSSProperties}>
          <div className="regular-payroll-progress-inner" style={{ '--payroll-ready-share': percent(progress.ready.length, remaining) } as CSSProperties}>
            <div className="regular-payroll-progress-total"><strong>{progress.total}</strong><span>Active employees</span></div>
          </div>
        </div>
        <div className="regular-payroll-progress-legend">
          {statuses.map(item => <div key={item.key} className="regular-payroll-status">
            <button type="button" data-status={item.key} disabled={!progress[item.key].length}
              onClick={() => showEmployees(item.key)} aria-label={`${progress[item.key].length} ${item.label.toLowerCase()} employees`}>
              <span className="regular-payroll-progress-dot" aria-hidden="true" />
              <span>{item.label}</span><strong>{progress[item.key].length}</strong>
            </button>
            {item.key === 'attendancePending' && <button type="button" className="pending-attendance-download"
              disabled={!onDownloadPending || !progress.attendancePending.length} onClick={downloadPending}
              aria-label="Download pending attendance Excel" title="Download pending attendance Excel">
              <DownloadOutlined aria-hidden />
            </button>}
          </div>)}
        </div>
      </div>
      {readyPreview.length > 0 && <div className="regular-payroll-progress-ready">
        <span>{selectedCount} selected for this run</span>
        <div>{readyPreview.map(employee => <button type="button" key={employee.id} onClick={() => showEmployees('ready')} title={`${employee.employeeCode} · ${displayName(employee)}`}>
          {displayName(employee)}
        </button>)}{progress.ready.length > readyPreview.length && <button type="button" onClick={() => showEmployees('ready')} aria-label="View all attendance-ready employees">
          +{progress.ready.length - readyPreview.length} <RightOutlined aria-hidden="true" />
        </button>}</div>
      </div>}
    </> : <p>No active employees in this policy and location.</p>}

    <Modal title={status?.label} open={!!status} onCancel={() => setOpenStatus(null)} footer={null} destroyOnClose width={460}>
      {status && <div className="regular-payroll-progress-roster">
        <Input aria-label="Search employees" prefix={<SearchOutlined />} placeholder="Search employee name or code" value={search} onChange={event => setSearch(event.target.value)} allowClear />
        <p role="status">{filtered.length} of {progress[status.key].length} employees</p>
        {filtered.length ? <ul aria-label={`${status.label} employees`}>{filtered.map(employee => <li key={employee.id}>
          <strong>{displayName(employee)}</strong><span>{employee.employeeCode}</span>
        </li>)}</ul> : <p>No matching employees.</p>}
      </div>}
    </Modal>
  </section>
}
