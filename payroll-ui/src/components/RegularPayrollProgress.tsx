import { useMemo, useState, type CSSProperties } from 'react'
import { Input, Modal } from 'antd'
import { DownloadOutlined, FileExcelOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons'
import { useToast } from './ToastProvider'
import type { Employee, PayRun } from '../types/payroll'
import { calculatedPayrollProgress, progressEmployeeName as displayName, type ProgressEmployee, type ProgressStatus, type RegularPayrollProgress as Progress } from '../utils/regularPayrollProgress'
import './RegularPayrollProgress.css'

const statuses = [
  { key: 'completed', label: 'Payroll calculated' },
  { key: 'ready', label: 'Attendance ready' },
  { key: 'attendancePending', label: 'Attendance pending' },
  { key: 'otherPending', label: 'Needs review' },
] as const
type Status = ProgressStatus
const percent = (count: number, total: number) => `${total > 0 ? count / total * 100 : 0}%`
const registerLabel = 'Full payroll register and month-to-month comparison'

export default function RegularPayrollProgress({ progress: roster, savedRun, scopeLabel, loading, unavailable, selectedCount, onDownloadPending, onDownload, onOpenRegister }: {
  progress: Progress | null; savedRun?: PayRun; scopeLabel: string; loading: boolean; unavailable: boolean; selectedCount: number
  onDownloadPending?: (employees: Employee[]) => boolean
  onDownload?: (status: Exclude<Status, 'attendancePending'>, label: string, employees: ProgressEmployee[], runId?: number) => void
  onOpenRegister: () => void
}) {
  const notify = useToast()
  const [showRoster, setShowRoster] = useState(false)
  const saved = useMemo(() => savedRun && calculatedPayrollProgress(savedRun), [savedRun])
  const run = showRoster ? undefined : savedRun
  const progress = run ? saved : roster
  const download = ({ key, label }: typeof statuses[number]) => {
    if (!progress?.[key].length) return
    try {
      if (key !== 'attendancePending') onDownload?.(key, label, progress[key], run?.id)
      else if (!run && roster && onDownloadPending?.(roster.attendancePending))
        notify('Some employees require separate attendance entry. See the Review separately sheet for details.', 'info')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not download payroll data.', 'error')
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

  const header = <div className="regular-progress-heading">
    <h3>Monthly progress</h3>
    {savedRun && <button type="button" className="regular-progress-switch" onClick={() => { setOpenStatus(null); setShowRoster(!showRoster) }}>
      {run ? 'View monthly roster' : `View run #${savedRun.id}`}
    </button>}
    <span>{run ? `Run #${run.id} · ${progress ? `${progress.completed.length}/${progress.total} calculated` : 'Saved employees'}` : scopeLabel}</span>
  </div>
  if (!progress) return <div className="regular-payroll-progress">
    {header}
    {!run && loading && <div className="regular-payroll-progress-summary" aria-hidden="true">
      <span className="regular-payroll-progress-placeholder-ring" />
      <div className="regular-payroll-progress-placeholder-legend"><span /><span /><span /><span /></div>
    </div>}
    <p role="status">{run ? 'Saved employee details unavailable. Refresh payroll to retry.' : loading ? 'Checking payroll and attendance…' : unavailable ? 'Progress could not be loaded.' : 'Select a payroll policy to see progress.'}</p>
  </div>

  const remaining = progress.total - progress.completed.length
  const readyPreview = progress.ready.slice(0, 2)

  return <section className="regular-payroll-progress" aria-label="Monthly payroll progress">
    {header}
    {progress.total > 0 ? <>
      <div className="regular-payroll-progress-summary">
        <div className="regular-payroll-progress-ring" role="img" aria-label={`${progress.completed.length} of ${progress.total} ${run ? 'saved' : 'active'} employees calculated. ${progress.ready.length} of ${remaining} remaining employees have attendance ready.`}
          style={{ '--payroll-completed-share': percent(progress.completed.length, progress.total) } as CSSProperties}>
          <div className="regular-payroll-progress-inner" style={{ '--payroll-ready-share': percent(progress.ready.length, remaining) } as CSSProperties}>
            <div className="regular-payroll-progress-total"><strong>{progress.total}</strong><span>{run ? 'In this run' : 'Active employees'}</span></div>
          </div>
        </div>
        <div className="regular-payroll-progress-legend">
          {statuses.map(item => <div key={item.key} className="regular-payroll-status">
            <button type="button" data-status={item.key} disabled={!progress[item.key].length}
              onClick={() => showEmployees(item.key)} aria-label={`${progress[item.key].length} ${item.label.toLowerCase()} employees`}>
              <span className="regular-payroll-progress-dot" aria-hidden="true" />
              <span>{item.label}</span><strong>{progress[item.key].length}</strong>
            </button>
            <button type="button" className="progress-download"
              disabled={!progress[item.key].length || !(item.key === 'attendancePending' ? onDownloadPending : onDownload)}
              onClick={() => download(item)}
              aria-label={`Download ${item.label.toLowerCase()} Excel`} title={`Download ${item.label} Excel`}>
              <DownloadOutlined aria-hidden />
            </button>
          </div>)}
        </div>
      </div>
      {savedRun && saved?.total ? <button type="button" className="regular-register-badge" onClick={onOpenRegister}
        title={registerLabel} aria-label={`${registerLabel} · Run #${savedRun.id}`}>
        <FileExcelOutlined aria-hidden /> <span>Register &amp; monthly comparison · #{savedRun.id}</span><RightOutlined aria-hidden />
      </button> : null}
      {readyPreview.length > 0 && <div className="regular-payroll-progress-ready">
        <span>{selectedCount} selected for this run</span>
        <div>{readyPreview.map(employee => <button type="button" key={employee.id} onClick={() => showEmployees('ready')} title={`${employee.employeeCode} · ${displayName(employee)}`}>
          {displayName(employee)}
        </button>)}{progress.ready.length > readyPreview.length && <button type="button" onClick={() => showEmployees('ready')} aria-label="View all attendance-ready employees">
          +{progress.ready.length - readyPreview.length} <RightOutlined aria-hidden="true" />
        </button>}</div>
      </div>}
    </> : <p>{run ? 'No included employees in this run.' : 'No active employees in this policy and location.'}</p>}

    <Modal title={status?.label} open={!!status} onCancel={() => setOpenStatus(null)} footer={null} destroyOnClose width={460}>
      {status && <div className="regular-payroll-progress-roster">
        <Input aria-label="Search employees" prefix={<SearchOutlined />} placeholder="Search employee name or code" value={search} onChange={event => setSearch(event.target.value)} allowClear />
        <p role="status">{filtered.length} of {progress[status.key].length} employees</p>
        {filtered.length ? <ul aria-label={`${status.label} employees`}>{filtered.map(employee => <li key={'employeeId' in employee ? employee.employeeId : employee.id}>
          <strong>{displayName(employee)}</strong><span>{employee.employeeCode}</span>
        </li>)}</ul> : <p>No matching employees.</p>}
      </div>}
    </Modal>
  </section>
}
