import { useMemo, useState, type ReactNode } from 'react'
import { DownloadOutlined, EyeOutlined, FileExcelOutlined, RightOutlined } from '@ant-design/icons'
import { useToast } from './ToastProvider'
import type { Employee, PayRun } from '../types/payroll'
import { calculatedPayrollProgress, monthlyProgressWithRun, progressEmployeeName as displayName, type ProgressEmployee, type ProgressStatus, type RegularPayrollProgress as Progress } from '../utils/regularPayrollProgress'
import { downloadXlsx } from '../utils/xlsx'
import PayrollProgressPreview, { type ProgressAttendanceEditor, type ProgressWorkbook } from './PayrollProgressPreview'
import './RegularPayrollProgress.css'

const statuses = [
  { key: 'completed', label: 'Payroll calculated' },
  { key: 'ready', label: 'Attendance ready' },
  { key: 'attendancePending', label: 'Attendance pending' },
  { key: 'otherPending', label: 'Needs review' },
  { key: 'processing', label: 'Payroll in progress' },
] as const
type Status = typeof statuses[number]
type WorkbookRequest =
  | { key: 'attendancePending'; rows: Employee[] }
  | { key: Exclude<ProgressStatus, 'attendancePending'>; label: string; rows: ProgressEmployee[]; runId?: number }
const registerLabel = 'Full payroll register and month-to-month comparison'
const formatCount = (n: number) => n.toLocaleString('en-IN')
const shareLabel = (share: number) => share > 0 && share < 0.1 ? '<0.1%' : share < 100 && share > 99.9 ? '>99.9%' : `${Number(share.toFixed(1))}%`

export default function RegularPayrollProgress({ progress: roster, savedRun, periodLabel, scopeLabel, locationFiltered, loading, unavailable, includedIds, refreshing, getWorkbook, onOpenRegister, children, previewKey, onPreview, onOpenAttendance, onOpenEmployees, renderAttendanceEditor, onAttendanceEditorClose, employeeCtcLink }: {
  progress: Progress | null; savedRun?: PayRun; periodLabel: string; scopeLabel: string; loading: boolean; unavailable: boolean
  locationFiltered: boolean
  includedIds: readonly number[]; refreshing: boolean
  getWorkbook: (request: WorkbookRequest) => ProgressWorkbook
  onOpenRegister: () => void
  children: ReactNode
  previewKey?: ProgressStatus
  onPreview: (key?: ProgressStatus) => void
  onOpenAttendance: (employeeIds: number[]) => void
  onOpenEmployees?: (employeeIds: number[], upload?: boolean) => void
  renderAttendanceEditor?: (employeeIds: number[], ...args: Parameters<ProgressAttendanceEditor>) => ReactNode
  onAttendanceEditorClose: () => void
  employeeCtcLink?: (employee: Employee) => string
}) {
  const notify = useToast()
  // Keep the monthly card mounted across status changes. Only an explicit switch narrows it to one run.
  const [fullRunId, setFullRunId] = useState<number>()
  const openStatus = statuses.find(item => item.key === previewKey)
  const saved = useMemo(() => savedRun && calculatedPayrollProgress(savedRun), [savedRun])
  const run = fullRunId === savedRun?.id ? savedRun : undefined
  const monthly = useMemo(() => roster && saved ? monthlyProgressWithRun(roster, saved) : roster, [roster, saved])
  const progress = run ? saved : monthly
  const scope = run ? `Run #${run.id}` : scopeLabel
  const busy = !run && refreshing
  const pendingIds = progress?.attendancePending.map(employee => employee.id) ?? []
  const reviewRows = !run && !busy && previewKey === 'otherPending' ? roster?.otherPending ?? [] : []
  const reviewIds = reviewRows.map(row => row.id)
  const header = <div className="regular-progress-heading">
    <h3>Monthly progress</h3>
    {children}
    {run && <span className="regular-progress-scope">{scope}</span>}
    {savedRun && <button type="button" className="regular-progress-switch" onClick={() => { onPreview(); setFullRunId(run ? undefined : savedRun.id) }}>
      {run ? 'View monthly roster' : `View full run #${savedRun.id}`} <RightOutlined aria-hidden />
    </button>}
  </div>
  if (!progress) return <div className="regular-payroll-progress">
    {header}
    {!run && loading && <div className="regular-payroll-progress-summary" aria-hidden="true">
      <span className="regular-payroll-progress-placeholder-ring" />
      <div className="regular-payroll-progress-placeholder-legend"><span /><span /><span /><span /></div>
    </div>}
    <p role="status">{run ? 'Saved employee details unavailable. Refresh payroll to retry.' : loading ? 'Checking payroll and attendance…' : unavailable ? 'Progress could not be loaded.' : 'Select a payroll policy to see progress.'}</p>
  </div>

  const workbookFor = (item: Status): ProgressWorkbook | string => {
    if (busy) return 'Payroll is refreshing. Please wait.'
    if (!progress[item.key].length) return 'There are no employees in this status.'
    try {
      // Preserve the detailed salary export when every calculated row belongs to this one run.
      if (item.key === 'completed' && !run && savedRun && saved && !locationFiltered && saved.total === monthly?.completed.length) {
        const calculated = new Set(monthly.completed.map(row => row.id))
        if (saved.completed.every(row => calculated.has(row.employeeId)))
          return getWorkbook({ ...item, rows: saved.completed, runId: savedRun.id })
      }
      return item.key === 'attendancePending'
        ? getWorkbook({ key: item.key, rows: progress.attendancePending })
        : getWorkbook({ ...item, rows: progress[item.key], runId: run?.id })
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not prepare the payroll workbook.'
    }
  }
  const download = (book: ProgressWorkbook | string) => {
    if (typeof book === 'string') { notify(book, 'error'); return }
    try {
      downloadXlsx(book.fileName, book.sheets)
      if (book.sheets.length > 1) notify('Some employees require separate attendance entry. See the Review separately sheet for details.', 'info')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not download payroll data.', 'error')
    }
  }

  const { total } = progress
  const included = new Set(includedIds)
  const selected = progress.ready.filter(employee => included.has(employee.id))
  const readyPreview = selected.slice(0, 2)
  const segments = statuses.filter(item => {
    if (item.key === 'processing') return progress.processing.length > 0
    if (item.key === 'otherPending' && progress.processing.length) return progress.otherPending.length > 0
    return true
  }).map(item => {
    const count = progress[item.key].length
    return { item, count, share: total ? count / total * 100 : 0 }
  })
  // The ring and each track use the same total, including employees awaiting review.
  const stops: string[] = []
  let end = 0
  for (const { item, share } of segments) {
    const start = end
    end += share
    stops.push(`var(--${item.key}) ${start}% ${end}%`)
  }
  return <section className="regular-payroll-progress" aria-label="Monthly payroll progress">
    {header}
    {total > 0 ? <>
      <div className="regular-payroll-progress-summary">
        <div className="regular-payroll-progress-ring" style={{ background: `conic-gradient(${stops.join(', ')})` }}>
          <div className="regular-payroll-progress-total">
            <strong>{formatCount(total)}</strong><span>{run ? 'In this run' : locationFiltered ? 'At this location' : 'Active employees'}</span>
          </div>
        </div>
        <div className="regular-payroll-progress-legend">
          {segments.map(({ item, count, share }) => {
            const disabled = !count || busy
            const view = () => onPreview(item.key)
            return <div key={item.key} className="regular-payroll-status" data-status={item.key}>
              <div className="regular-progress-measure">
                <div><span>{item.label}</span><small>{shareLabel(share)}</small></div>
                <div className="regular-progress-track" role="progressbar" aria-label={item.label}
                  aria-valuemin={0} aria-valuemax={total} aria-valuenow={count} aria-valuetext={`${count} of ${total} employees`}>
                  <span style={{ width: `${share}%` }} />
                </div>
              </div>
              <button type="button" className="regular-progress-count" disabled={disabled} onClick={view}
                style={{ minWidth: `${Math.max(2, formatCount(total).length)}ch` }}
                aria-label={`${count} ${item.label.toLowerCase()} employees`}>{formatCount(count)}</button>
              <button type="button" className="progress-view" disabled={disabled} onClick={view}
                aria-label={`View ${item.label.toLowerCase()} employees`} title={`View ${item.label}`}>
                <EyeOutlined aria-hidden />
              </button>
              <button type="button" className="progress-download" disabled={disabled} onClick={() => download(workbookFor(item))}
                aria-label={`Download ${item.label.toLowerCase()} Excel`} title={`Download ${item.label} Excel`}>
                <DownloadOutlined aria-hidden />
              </button>
            </div>
          })}
        </div>
      </div>
      {savedRun && saved?.total ? <button type="button" className="regular-register-badge" onClick={onOpenRegister}
        title={registerLabel} aria-label={`${registerLabel} · Run #${savedRun.id}`}>
        <FileExcelOutlined aria-hidden /> <span>Register &amp; monthly comparison · #{savedRun.id}</span><RightOutlined aria-hidden />
      </button> : null}
      {progress.ready.length > 0 && <div className="regular-payroll-progress-ready">
        <button type="button" disabled={busy} onClick={() => onPreview('ready')}>
          {formatCount(selected.length)} selected for this run <RightOutlined aria-hidden />
        </button>
        {readyPreview.map(employee => <button type="button" key={employee.id} disabled={busy} onClick={() => onPreview('ready')}
          title={`${employee.employeeCode} · ${displayName(employee)}`}>{displayName(employee)}</button>)}
        {selected.length > readyPreview.length && <button type="button" disabled={busy} onClick={() => onPreview('ready')}
          aria-label="View all attendance-ready employees">+{formatCount(selected.length - readyPreview.length)}</button>}
      </div>}
    </> : <p>{run ? 'No included employees in this run.' : 'No active employees in this policy and location.'}</p>}

    {openStatus && <PayrollProgressPreview status={openStatus.label} period={periodLabel} scope={scope} locationPicker={run ? undefined : children}
      onOpenAttendance={openStatus.key === 'attendancePending' && !busy && pendingIds.length ? () => onOpenAttendance(pendingIds) : undefined}
      onOpenEmployees={reviewIds.length && onOpenEmployees ? () => onOpenEmployees(reviewIds) : undefined}
      onUploadEmployees={reviewIds.length && employeeCtcLink && onOpenEmployees ? () => onOpenEmployees(reviewIds, true) : undefined}
      attendanceEditor={openStatus.key === 'attendancePending' && renderAttendanceEditor && pendingIds.length
        ? (mode, onState, employeeId) => renderAttendanceEditor(employeeId ? [employeeId] : pendingIds, mode, onState) : undefined}
      rowAction={reviewRows.length ? rowIndex => {
        const employee = reviewRows[rowIndex]
        if (!employee) return
        if (!(employee.annualCtc > 0)) return employeeCtcLink ? { label: 'Edit CTC', href: employeeCtcLink(employee) } : undefined
        return { label: 'Attendance', open: () => onOpenAttendance([employee.id]) }
      } : openStatus.key === 'attendancePending' && !busy ? (_, code, employeeId) => {
        const matches = roster?.attendancePending.filter(row => employeeId ? row.id === employeeId : row.employeeCode === code)
        if (matches?.length !== 1) return
        const id = matches[0].id
        return renderAttendanceEditor && employeeId ? { label: 'Edit', employeeId: id }
          : { label: 'Attendance', open: () => onOpenAttendance([id]) }
      } : undefined}
      workbook={workbookFor(openStatus)} onDownload={download} onClose={refresh => {
        onPreview()
        if (refresh) onAttendanceEditorClose()
      }} />}
  </section>
}
