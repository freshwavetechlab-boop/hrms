import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Checkbox, Drawer, Dropdown, Input, Modal, Space, Tag, Tooltip } from 'antd'
import { BranchesOutlined, CalendarOutlined, CloseOutlined, DownOutlined, EditOutlined, FileExcelOutlined, SaveOutlined, ToolOutlined } from '@ant-design/icons'
import MonthlyLocationSplitModal from './MonthlyLocationSplitModal'
import MonthlySalarySplitModal from './MonthlySalarySplitModal'
import { MonthlySplitSummary, type MonthlySplitLine } from './MonthlySplitSummary'
import DataTable from './DataTable'
import { AttendanceBulkWorkbookModal } from './EmployeeBulkWorkbookModal'
import { useAuthSession } from './AuthGate'
import AttendanceApprovalNotice from './AttendanceApprovalNotice'
import AttendancePayrollNavigation, { type AttendancePayrollNavigate } from './AttendancePayrollNavigation'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { getMonthlyAttendanceResult, saveMonthlyAttendance, saveMonthlyOvertime } from '../services/leaveAttendanceService'
import { formatPolicyTimings } from '../shared/attendanceShift'
import { simulateSavedEmployeeSalary } from '../services/payrollCalculationService'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import type { LocationAttendanceRow } from '../services/payrollLocationService'
import type { EmployeeMonthlyAttendance } from '../types/payroll'
import type { ToastType } from './ToastProvider'
import { parseImportPreviewSheets } from '../utils/importPreview'
import { hasCalculatedMonthlyPresent, monthlyAttendanceRemarks, prepareMonthlyAttendanceImport, resolveMonthlyAttendancePresent, type MonthlyAttendanceReviewedRow } from '../utils/monthlyAttendanceImport'
import { monthlyAttendanceCalendarDays } from '../utils/monthlyAttendanceWorkbook'
import { hasMonthlySplit, monthlyInputRules } from '../utils/monthlyAttendanceTemplate'
import { assignedClients, isSelectedClientUser } from '../utils/clientAccess'
import { downloadXlsx } from '../utils/xlsx'
import { getWorkLocationsResult } from '../services/settingsService'
import { useClientMetadata } from '../hooks/useClientMetadata'

type Props = { clientId: number; reviewMonth?: string; onReviewMonthChange?: (month: string) => void; clientControl?: ReactNode; headerControlsSlot?: string; embeddedAction?: 'edit' | 'upload';
  metadata: LocationAttendanceRow[]; navigationLocationId: number; onPayrollNavigate?: AttendancePayrollNavigate; onMessage: (message: string, type?: ToastType) => void; onOpenLocationGrid?: () => void; viewControls?: ReactNode; onViewStateChange?: (state: { dirty: boolean; busy: boolean }) => void }
type FillDayField = 'presentDays' | 'payableDays'
type DayField = FillDayField | 'payrollDaysOverride'
type ReviewDayField = FillDayField | 'lopDays'
type Inputs = Record<DayField, string>
type CellSaveState = { status: 'editing' | 'saving' | 'saved' | 'error'; field?: DayField; message?: string; presentNote?: string }
type CellSaveJob = { scope: string; generation: number; clientId: number; month: string; row: MonthlyAttendanceReviewedRow; version: number; field: DayField; allowBeforeJoiningDate: boolean }
type NetPayPreview = { status: 'loading' } | { status: 'ready'; amount: number; overtime: number; overtimeLabel: string; pfCappingStatus?: string | null; monthlySplit?: MonthlySplitLine[] | null } | { status: 'error'; message: string }
type FillReview = { scope: string; generation: number; field: FillDayField; value: number; matches: number; unchanged: number; skipped: [string, number][]; selectedIds: Set<number> }

const netPayFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })

const validDays = (text: string, limit: number) => {
  const value = Number(text)
  return text.trim() && Number.isFinite(value) && value >= 0 && value <= limit && Math.abs(value * 100 - Math.round(value * 100)) <= 0.000001 ? value : null
}

const presentLabels = { calculated: 'Auto-calculated', attendance: 'From dated attendance', saved: 'From saved Present' }
const categoryLabel = (row: EmployeeMonthlyAttendance) => row.skillCategory?.trim() || 'Unassigned'

export default function MonthlyAttendanceInputs(p: Props) {
  const session = useAuthSession()
  const clientName = useClientMetadata().get(p.clientId)?.name || `Client #${p.clientId}`
  const actor = session?.originalUser || session?.user
  const canPreviewNetPay = !!actor?.isActive && actor.id > 0 && !actor.mustChangePassword
    && actor.permissions.some(permission => ['payroll.run', 'settings.manage'].includes(permission.toLowerCase()))
    && (isSelectedClientUser(actor) ? assignedClients(actor).includes(p.clientId) : !actor.clientId || actor.clientId === p.clientId)
  const [month, setMonth] = useState(p.reviewMonth || new Date().toISOString().slice(0, 7))
  const calendarDays = monthlyAttendanceCalendarDays(month)
  const [rows, setRows] = useState<EmployeeMonthlyAttendance[]>([]), [edits, setEdits] = useState<Record<number, Inputs>>({})
  const [tool, setTool] = useState<'upload' | 'fill' | null>(null)
  const openedUpload = useRef(false)
  const [draft, setDraft] = useState<MonthlyAttendanceReviewedRow[] | null>(null)
  const [fillDays, setFillDays] = useState(''), [fillReview, setFillReview] = useState<FillReview | null>(null)
  const selectedDraft = fillReview ? draft?.filter(row => fillReview.selectedIds.has(row.employeeId)) : draft
  const selectedCount = selectedDraft?.length ?? 0
  const overtimeRows = selectedDraft?.filter(row => row.overtimeImport) ?? []
  const extraPayableRows = selectedDraft?.filter(row => row.payableDays > row.workingDays) ?? []
  const reducesOvertime = overtimeRows.some(({ overtimeImport: ot }) => ot && ot.expectedHours > ot.hours)
  const allReviewedSelected = !!draft?.length && selectedCount === draft.length
  const [matches, setMatches] = useState<{ source: EmployeeMonthlyAttendance[]; ids: number[] } | null>(null)
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [autoSaving, setAutoSaving] = useState(false), [cellSaves, setCellSaves] = useState<Record<number, CellSaveState>>({})
  const [netPay, setNetPay] = useState<Record<number, NetPayPreview>>({})
  const netPayRequests = useRef(new Map<number, AbortController>())
  const netPayAccess = useRef(canPreviewNetPay); netPayAccess.current = canPreviewNetPay
  const [allowBeforeJoiningDate, setAllowBeforeJoiningDate] = useState(false)
  const [overtimeEnabled, setOvertimeEnabled] = useState(false)
  const [splitVisibilityOverride, setSplitVisibilityOverride] = useState<boolean | null>(null)
  const showSplits = splitVisibilityOverride ?? rows.some(hasMonthlySplit)
  const [splitEmployee, setSplitEmployee] = useState<{ row: EmployeeMonthlyAttendance; payrollDays: number; scope: string; generation: number; salary?: boolean } | null>(null)
  const overtimeEnabledRef = useRef(false)
  const overtimeHours = useRef<Record<number, number>>({})
  const importedHours = useRef<Record<number, number>>({})
  const overtimePending = useRef(new Set<number>())
  const [overtimeEdits, setOvertimeEdits] = useState<Record<number, string>>({})
  const [overtimeErrors, setOvertimeErrors] = useState<Record<number, string>>({})
  const earlierJoining = useRef(false)
  const rowValues = useRef(rows), editValues = useRef(edits)
  rowValues.current = rows; editValues.current = edits
  const editVersions = useRef<Record<number, number>>({})
  const cellQueue = useRef(new Map<number, CellSaveJob>()), inFlight = useRef<CellSaveJob | null>(null), draining = useRef(false)
  const [revision, setRevision] = useState(0)
  const sequence = useRef(0), busy = useRef(false), importSequence = useRef(0)
  const scope = JSON.stringify([p.clientId, month, p.navigationLocationId, p.metadata.map(row => [row.employeeId, row.employeeTemplateId, row.rulesHash, row.lockedPayRunId, row.issue, row.nativePart])])
  const activeScope = useRef(scope); activeScope.current = scope
  const editScope = useRef(''); editScope.current = JSON.stringify(edits)
  const { metadata, locationName, payrollDaysForRow, readOnlyReason, dayReadOnlyReason, workbook } =
    useMemo(() => monthlyInputRules(month, p.metadata), [month, p.metadata])
  const policyDaysForRow = (row: EmployeeMonthlyAttendance) => row.policyPayrollDays ?? payrollDaysForRow(row)
  const presentLimit = (row: EmployeeMonthlyAttendance) => row.attendanceCycleDays ?? payrollDaysForRow(row)
  const dayLimitIssue = (row: EmployeeMonthlyAttendance) => {
    const payrollDays = payrollDaysForRow(row)
    if (payrollDays === undefined || readOnlyReason(row)) return ''
    return row.payrollDaysIssue || ((row.presentDays ?? 0) > (presentLimit(row) ?? payrollDays) || row.payableDays > (row.allowPayableAbovePayrollDays ? 999.99 : payrollDays)
      ? `Review saved Present and Payable days. This attendance cycle has ${payrollDays} payroll days.`
      : '')
  }
  const inputs = (row: EmployeeMonthlyAttendance): Inputs => {
    return { payrollDaysOverride: row.payrollDaysOverride == null ? '' : String(row.payrollDaysOverride),
      presentDays: row.presentDays == null ? '' : String(row.presentDays),
      payableDays: row.workingDays <= 0 && row.presentDays == null ? '' : String(row.payableDays) }
  }
  const withDayInput = (row: EmployeeMonthlyAttendance, previous: Inputs, field: DayField, value: string) => {
    const payableLimit = previous.payrollDaysOverride ? Number(previous.payrollDaysOverride) : payrollDaysForRow(row) ?? 0
    const copyPresentToPayable = field === 'presentDays' && Number(value) <= payableLimit
      && (!previous.payableDays || (!hasCalculatedMonthlyPresent(row.remarks) && previous.payableDays === previous.presentDays))
    return { ...previous, [field]: value, ...(copyPresentToPayable ? { payableDays: value } : {}) }
  }
  const receiveVisibleRows = useCallback((visible: EmployeeMonthlyAttendance[]) => {
    const ids = [...new Set(visible.map(row => row.employeeId))]
    setMatches(current => current?.source === rows && ids.length === current.ids.length && ids.every((id, index) => id === current.ids[index])
      ? current : { source: rows, ids })
  }, [rows])
  const matchingRows = useMemo(() => {
    if (matches?.source !== rows) return rows
    const ids = new Set(matches.ids)
    return rows.filter(row => ids.has(row.employeeId))
  }, [matches, rows])
  const updateEdits = (next: Record<number, Inputs>) => { editValues.current = next; editScope.current = JSON.stringify(next); setEdits(next) }
  const currentCellJob = (job: CellSaveJob | null) => !!job && job.scope === activeScope.current && job.generation === sequence.current
  const pendingCellSave = () => overtimePending.current.size > 0 || currentCellJob(inFlight.current) || [...cellQueue.current.values()].some(currentCellJob)
  const updateAutoSaving = () => setAutoSaving(pendingCellSave())
  const changes = rows.filter(row => edits[row.employeeId] && (Object.keys(edits[row.employeeId]) as DayField[]).some(field => edits[row.employeeId][field] !== inputs(row)[field]))

  const clearNetPay = useCallback(() => {
    netPayRequests.current.forEach(request => request.abort())
    netPayRequests.current.clear()
    setNetPay({})
  }, [])

  const previewNetPay = async (row: EmployeeMonthlyAttendance) => {
    const { employeeId, presentDays, payableDays } = row
    if (!netPayAccess.current || netPayRequests.current.has(employeeId)) return
    const controller = new AbortController()
    const payrollDays = payrollDaysForRow(row)
    netPayRequests.current.set(employeeId, controller)
    setNetPay(current => ({ ...current, [employeeId]: { status: 'loading' } }))
    try {
      const result = await simulateSavedEmployeeSalary(p.clientId, employeeId, month, controller.signal)
      if (controller.signal.aborted) return
      const data = result.data
      if (!result.ok || !data?.complete || data.net == null || !Number.isFinite(data.net)) {
        throw Error(result.error || data?.issues.find(issue => issue.severity === 'Error')?.message || 'Net pay could not be calculated.')
      }
      const inputValue = (name: string) => data.inputs.find(input => input.name === name)?.value
      const expectedOvertime = overtimeEnabledRef.current ? overtimeHours.current[employeeId] ?? 0 : 0
      if (data.mode !== 'Employee' || data.clientId !== p.clientId || data.employeeId !== employeeId || data.payPeriod !== month
        || inputValue('PAYROLL_DAYS') !== payrollDays || inputValue('PRESENT_DAYS') !== presentDays || inputValue('PAYABLE_DAYS') !== payableDays
        || (inputValue('OT_HOURS') ?? 0) !== expectedOvertime
        || expectedOvertime > 0 && inputValue('SHIFT_HOURS') !== row.overtimeShiftHours) {
        throw Error('Payroll read different attendance totals. Refresh attendance and preview again.')
      }
      const amount = data.net
      // Exclude one-time adjustments, even if they share the Extra Duty code.
      const hourLines = data.lines.filter(line => line.category === 'Earning' && /\bOT_HOURS\b/i.test(line.formula))
      const extraDuty = hourLines.find(line => line.code?.toUpperCase() === 'EXTRA_DUTY')
      const overtime = extraDuty?.earned ?? hourLines.reduce((sum, line) => sum + line.earned, 0)
      const overtimeLabel = extraDuty ? 'Extra Duty' : 'OT pay'
      setNetPay(current => ({ ...current, [employeeId]: { status: 'ready', amount, overtime, overtimeLabel, pfCappingStatus: data.pfCappingStatus, monthlySplit: data.monthlySplit } }))
    } catch (failure) {
      if (!controller.signal.aborted) setNetPay(current => ({ ...current, [employeeId]: { status: 'error', message: failure instanceof Error ? failure.message : 'Net pay could not be calculated.' } }))
    } finally {
      if (netPayRequests.current.get(employeeId) === controller) netPayRequests.current.delete(employeeId)
    }
  }

  const overtimeDirty = Object.keys(overtimeEdits).length > 0
  useEffect(() => {
    if (p.embeddedAction === 'upload' && !loading && rows.length && !openedUpload.current) {
      openedUpload.current = true
      setTool('upload')
    }
  }, [p.embeddedAction, loading, rows.length])
  useEffect(() => { p.onViewStateChange?.({ dirty: changes.length > 0 || !!draft || overtimeDirty, busy: saving || autoSaving || uploading || downloading }) }, [changes.length, draft, overtimeDirty, saving, autoSaving, uploading, downloading, p.onViewStateChange])
  useEffect(() => { if (p.reviewMonth) setMonth(p.reviewMonth) }, [p.reviewMonth])
  useEffect(() => { p.onReviewMonthChange?.(month) }, [month, p.onReviewMonthChange])
  useEffect(() => { if (!canPreviewNetPay) clearNetPay() }, [canPreviewNetPay])
  useEffect(() => onEmployeeMasterSaved(p.clientId, change => {
    if (change?.pfApplicabilityChanged || change?.earningProrationChanged || change?.birthdayAllowanceChanged || change?.salaryTemplateRevisionChanged) clearNetPay()
  }), [p.clientId, clearNetPay])
  useEffect(() => {
    const requested = scope, id = ++sequence.current
    activeScope.current = requested
    setTool(null)
    setSplitVisibilityOverride(null); setSplitEmployee(null)
    earlierJoining.current = false; setAllowBeforeJoiningDate(false)
    overtimeEnabledRef.current = false; setOvertimeEnabled(false)
    overtimeHours.current = {}; importedHours.current = {}; overtimePending.current.clear(); setOvertimeEdits({}); setOvertimeErrors({})
    cellQueue.current.clear(); editVersions.current = {}; rowValues.current = []; clearNetPay()
    setLoading(true); setRows([]); updateEdits({}); setCellSaves({}); setDraft(null); setFillReview(null); setFillDays(''); setError(''); setUploading(false); setDownloading(false); updateAutoSaving()
    void getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId, false, true).then(result => {
      if (activeScope.current !== requested || sequence.current !== id) return
      if (!result.ok) throw Error(result.error || 'Monthly attendance could not be loaded.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      const matching = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
      overtimeHours.current = Object.fromEntries(matching.filter(row => row.approvedOvertimeHours != null).map(row => [row.employeeId, row.approvedOvertimeHours!]))
      importedHours.current = Object.fromEntries(matching.filter(row => row.importedOvertimeHours != null).map(row => [row.employeeId, row.importedOvertimeHours!]))
      overtimeEnabledRef.current = result.data.some(row => row.month === month && row.overtimeEnabled === true)
      setOvertimeEnabled(overtimeEnabledRef.current)
      setRows(matching); setLoading(false)
    }).catch(e => { if (activeScope.current === requested && sequence.current === id) { setLoading(false); setError(e instanceof Error ? e.message : 'Monthly attendance could not be loaded.') } })
    return () => { sequence.current += 1; activeScope.current = 'inactive'; netPayRequests.current.forEach(request => request.abort()) }
  }, [scope, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { activeScope.current = 'unmounted'; cellQueue.current.clear() }, [])

  const validatedCellRow = (row: EmployeeMonthlyAttendance, values: Inputs, field: DayField): { row: MonthlyAttendanceReviewedRow } | { field: DayField; message: string } => {
    const reason = dayReadOnlyReason(row)
    if (reason) return { field, message: reason }
    const override = values.payrollDaysOverride.trim() === '' ? null : Number(values.payrollDaysOverride)
    const payrollDays = override ?? policyDaysForRow(row)
    const attendanceDays = presentLimit(row)
    if (override != null && (!Number.isInteger(override) || override < 1 || override > 31))
      return { field: 'payrollDaysOverride', message: 'Enter a whole number from 1 to 31.' }
    if (!payrollDays || !attendanceDays) return { field, message: 'Select a valid payroll month and salary basis.' }
    const reuseCalculation = field === 'payableDays' && hasCalculatedMonthlyPresent(row.remarks) && values.presentDays === inputs(row).presentDays
    const explicitPresent = !!values.presentDays.trim() && !reuseCalculation
    const enteredPresent = validDays(values.presentDays, attendanceDays)
    const presentMessage = `Enter Present days from 0 to ${attendanceDays}, with up to two decimals.`
    if (explicitPresent && enteredPresent == null) return { field: 'presentDays', message: presentMessage }
    const payableLimit = row.allowPayableAbovePayrollDays ? 999.99 : payrollDays
    const payableDays = validDays(values.payableDays, payableLimit)
    if (payableDays == null) return { field: 'payableDays', message: `Enter Payable days from 0 to ${payableLimit}, with up to two decimals.` }
    const keepCalculatedPresent = field === 'payrollDaysOverride' && values.presentDays === inputs(row).presentDays && hasCalculatedMonthlyPresent(row.remarks)
    const presentCalculation = payrollDays !== attendanceDays && row.presentCalculation
      ? { ...row.presentCalculation, actualPayableDays: null, unavailableReason: 'Enter verified Present days when payroll days differ from the attendance cycle.' }
      : row.presentCalculation
    const resolved: ReturnType<typeof resolveMonthlyAttendancePresent> = explicitPresent
      ? { presentDays: enteredPresent, ...(keepCalculatedPresent ? { autoPresentSource: 'calculated' as const } : {}) }
      : resolveMonthlyAttendancePresent({ ...row, presentDays: null, presentCalculation }, payrollDays, payableDays)
    if (resolved.presentDays == null) return { field: 'presentDays', message: resolved.presentError || presentMessage }
    return { row: { ...row, month, workingDays: payrollDays, payrollDaysOverride: override,
      usePolicyPayrollDays: override == null && (field === 'payrollDaysOverride' || row.payrollDaysOverride != null),
      ...resolved, payableDays, lopDays: Math.max(0, Math.round((payrollDays - payableDays) * 100) / 100),
      sourceType: 'Monthly', actualPresenceKnown: true, remarks: monthlyAttendanceRemarks(row.remarks || 'Monthly attendance.', resolved.autoPresentSource) } }
  }
  const attendanceUnchanged = (row: EmployeeMonthlyAttendance, next: EmployeeMonthlyAttendance) =>
    row.workingDays === next.workingDays && row.presentDays === next.presentDays && row.payableDays === next.payableDays
    && (row.payrollDaysOverride ?? null) === (next.payrollDaysOverride ?? null)
    && hasCalculatedMonthlyPresent(row.remarks) === hasCalculatedMonthlyPresent(next.remarks)

  const fillLimit = matchingRows.some(row => row.allowPayableAbovePayrollDays) ? 999.99 : 31
  const fillValue = validDays(fillDays, fillLimit)
  const matchingCount = matches?.source === rows ? matches.ids.length : 0
  const skippedCount = fillReview?.skipped.reduce((total, [, count]) => total + count, 0) ?? 0
  const fillDisabled = !matchingCount || loading || saving || autoSaving || uploading || downloading || !!changes.length || !!draft || overtimeDirty
  const canFill = !fillDisabled && fillValue !== null
  const reviewFill = (field: FillDayField) => {
    if (!canFill || !matches || fillValue == null || busy.current || pendingCellSave() || matches.source !== rows || rowValues.current !== rows || activeScope.current !== scope) return
    const currentByEmployee = new Map(rowValues.current.map(row => [row.employeeId, row]))
    const skipped = new Map<string, number>()
    const reviewed: MonthlyAttendanceReviewedRow[] = []
    let unchanged = 0
    for (const id of matches.ids) {
      const row = currentByEmployee.get(id)
      if (!row) continue
      const input = withDayInput(row, inputs(row), field, String(fillValue))
      const checked = validatedCellRow(row, input, field)
      let reason = ''
      if ('message' in checked) {
        reason = checked.message
      } else if (attendanceUnchanged(row, checked.row)) {
        unchanged++
      } else {
        const { eligibleDays, actualPresentDays, actualPayableDays } = row.presentCalculation ?? {}
        if (eligibleDays != null && Math.max(checked.row.presentDays ?? 0, Math.min(checked.row.workingDays, checked.row.payableDays)) > eligibleDays) {
          reason = 'Days exceed eligible employment days.'
        } else if (actualPayableDays != null && (checked.row.payableDays !== actualPayableDays || actualPresentDays != null && checked.row.presentDays !== actualPresentDays)) {
          reason = 'Use Date calendar for the published weekly-off rule.'
        } else {
          reviewed.push(checked.row)
        }
      }
      if (reason) skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
    }
    setError('')
    setTool(null)
    setFillReview({ scope, generation: sequence.current, field, value: fillValue, matches: matches.ids.length, unchanged, skipped: [...skipped],
      selectedIds: new Set(reviewed.map(row => row.employeeId)) })
    setDraft(reviewed)
  }
  const drainCellSaves = async () => {
    if (draining.current) return
    draining.current = true
    try {
      while (cellQueue.current.size) {
        const next = cellQueue.current.entries().next().value
        if (!next) break
        const [employeeId, job] = next
        cellQueue.current.delete(employeeId)
        if (!currentCellJob(job)) continue
        inFlight.current = job; updateAutoSaving()
        if (editVersions.current[employeeId] === job.version) setCellSaves(current => ({ ...current, [employeeId]: { status: 'saving', field: job.field } }))
        try {
          const result = await saveMonthlyAttendance(job.clientId, job.month, [job.row], { background: true, allowBeforeJoiningDate: job.allowBeforeJoiningDate })
          if (!currentCellJob(job)) continue
          if (!result.ok) throw Error(result.error || 'Save could not be confirmed. Leave this cell again to retry.')
          const saved = result.data.find(row => row.employeeId === employeeId && row.month === job.month && row.workLocationId === job.row.workLocationId)
          if (!saved || saved.workingDays !== job.row.workingDays || saved.presentDays !== job.row.presentDays || saved.payableDays !== job.row.payableDays
            || (saved.payrollDaysOverride ?? null) !== (job.row.payrollDaysOverride ?? null))
            throw Error('Save response did not confirm these days. Leave this cell again to retry, or refresh attendance.')
          if (saved.payableDays > saved.workingDays) refreshDirectPayableHours(saved)
          const updated = { ...saved, presentCalculation: job.row.presentCalculation, overtimeShiftHours: job.row.overtimeShiftHours }
          const nextRows = rowValues.current.map(row => row.employeeId === employeeId ? updated : row)
          rowValues.current = nextRows; setRows(nextRows)
          // A slower response must never replace text entered after this blur.
          if (editVersions.current[employeeId] === job.version) {
            const nextEdits = { ...editValues.current }; delete nextEdits[employeeId]; updateEdits(nextEdits)
            setCellSaves(current => ({ ...current, [employeeId]: { status: 'saved', field: job.field, presentNote: job.row.autoPresentExplanation } }))
            void previewNetPay(updated)
          }
        } catch (failure) {
          if (currentCellJob(job)) setCellSaves(current => ({ ...current, [employeeId]: { status: 'error', field: job.field,
            message: failure instanceof Error ? failure.message : 'Attendance could not be saved. Leave this cell again to retry.' } }))
        } finally { inFlight.current = null; if (activeScope.current !== 'unmounted') updateAutoSaving() }
      }
    } finally { draining.current = false; if (activeScope.current !== 'unmounted') updateAutoSaving() }
  }
  const saveCellOnBlur = (employeeId: number, field: DayField, cellScope: string, generation: number) => {
    if (activeScope.current !== cellScope || sequence.current !== generation || loading || busy.current || uploading || draft) return
    const row = rowValues.current.find(row => row.employeeId === employeeId), values = editValues.current[employeeId]
    if (!row || !values) return
    if (row.workingDays <= 0 && row.presentDays == null && !values.presentDays && !values.payableDays
      && values.payrollDaysOverride === inputs(row).payrollDaysOverride && inFlight.current?.row.employeeId !== employeeId) {
      const nextEdits = { ...editValues.current }; delete nextEdits[employeeId]; updateEdits(nextEdits)
      setCellSaves(current => { const next = { ...current }; delete next[employeeId]; return next })
      return
    }
    const checked = validatedCellRow(row, values, field)
    if ('message' in checked) { setCellSaves(current => ({ ...current, [employeeId]: { status: 'error', field: checked.field, message: checked.message } })); return }
    const version = editVersions.current[employeeId] || 0
    if (currentCellJob(inFlight.current) && inFlight.current?.row.employeeId === employeeId && inFlight.current.version === version) return
    if (!currentCellJob(inFlight.current) || inFlight.current?.row.employeeId !== employeeId) {
      if (attendanceUnchanged(row, checked.row)) {
        cellQueue.current.delete(employeeId)
        const nextEdits = { ...editValues.current }; delete nextEdits[employeeId]; updateEdits(nextEdits)
        setCellSaves(current => ({ ...current, [employeeId]: { status: 'saved', field } })); updateAutoSaving()
        void previewNetPay(row)
        return
      }
    }
    cellQueue.current.set(employeeId, { scope: cellScope, generation, clientId: p.clientId, month, row: checked.row, version, field, allowBeforeJoiningDate: earlierJoining.current })
    setCellSaves(current => ({ ...current, [employeeId]: { status: 'saving', field } })); updateAutoSaving()
    void drainCellSaves()
  }
  const refreshDirectPayableHours = (saved: EmployeeMonthlyAttendance) => {
    overtimeHours.current[saved.employeeId] = saved.approvedOvertimeHours ?? 0
    importedHours.current[saved.employeeId] = saved.importedOvertimeHours ?? 0
  }
  const closeReview = () => { setDraft(null); setFillReview(null) }
  const selectFillRows = (ids: number[]) => {
    if (busy.current) return
    setFillReview(current => current && { ...current, selectedIds: new Set(ids) })
  }
  const apply = async () => {
    if (!selectedDraft?.length || loading || selectedDraft.some(row => row.presentDays == null || row.presentError) || busy.current || pendingCellSave()) return
    const requested = activeScope.current, generation = sequence.current
    if (fillReview && (fillReview.scope !== requested || fillReview.generation !== generation)) return
    busy.current = true; setSaving(true); setError('')
    try {
      const result = await saveMonthlyAttendance(p.clientId, month, selectedDraft, { allowBeforeJoiningDate: earlierJoining.current })
      if (activeScope.current !== requested || sequence.current !== generation) return
      if (!result.ok) throw Error(result.error || 'Save could not be confirmed. Refresh before retrying.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      const calculations = new Map(rowValues.current.map(row => [row.employeeId, row]))
      const refreshed = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
        .map(row => ({ ...row, presentCalculation: calculations.get(row.employeeId)?.presentCalculation, overtimeShiftHours: calculations.get(row.employeeId)?.overtimeShiftHours }))
      const savedByEmployee = new Map(refreshed.map(row => [row.employeeId, row]))
      if (selectedDraft.some(row => {
        const saved = savedByEmployee.get(row.employeeId)
        return !saved || saved.workingDays !== row.workingDays || saved.presentDays !== row.presentDays || saved.payableDays !== row.payableDays
          || (row.overtimeImport && (!saved.overtimeEnabled || saved.approvedOvertimeHours !== row.overtimeImport.hours
            || saved.importedOvertimeHours !== row.overtimeImport.convertedHours))
      })) throw Error('Save response did not confirm every reviewed row. Refresh attendance before retrying.')
      for (const row of extraPayableRows) refreshDirectPayableHours(savedByEmployee.get(row.employeeId)!)
      if (overtimeRows.length) {
        overtimeEnabledRef.current = true
        setOvertimeEnabled(true)
        for (const { employeeId, overtimeImport } of overtimeRows) {
          overtimeHours.current[employeeId] = overtimeImport!.hours
          importedHours.current[employeeId] = overtimeImport!.convertedHours
        }
      }
      const applied = new Set(selectedDraft.map(row => row.employeeId))
      const nextRows = rowValues.current.map(row => applied.has(row.employeeId) ? savedByEmployee.get(row.employeeId) ?? row : row)
      rowValues.current = nextRows; setRows(nextRows); updateEdits({}); setCellSaves({}); closeReview()
      for (const id of applied) { netPayRequests.current.get(id)?.abort(); netPayRequests.current.delete(id) }
      setNetPay(current => Object.fromEntries(Object.entries(current).filter(([id]) => !applied.has(Number(id)))))
      p.onMessage(`${selectedDraft.length} employee monthly attendance rows saved.${overtimeRows.length ? ` OT saved for ${overtimeRows.length}.` : ''}`)
    } catch (e) { if (activeScope.current === requested && sequence.current === generation) setError(e instanceof Error ? e.message : 'Monthly attendance save could not be confirmed.') }
    finally { busy.current = false; if (activeScope.current !== 'unmounted') setSaving(false) }
  }
  const importFile = async (file: File) => {
    if (loading || busy.current || pendingCellSave() || uploading || changes.length || draft || overtimeDirty) return
    if (calendarDays === undefined) throw Error('Select a valid payroll month before uploading attendance.')
    const requested = activeScope.current, editVersion = editScope.current, id = ++importSequence.current
    setError('')
    setUploading(true)
    try {
      const sheets = await parseImportPreviewSheets(file), sheet = sheets.find(item => item.name === 'Attendance') || sheets[0]
      if (!sheet) throw Error('No attendance worksheet found.')
      const reviewed = prepareMonthlyAttendanceImport([sheet.headers, ...sheet.rows], matchingRows.map(row => ({ ...row,
        overtimeEnabled: overtimeEnabledRef.current, approvedOvertimeHours: overtimeHours.current[row.employeeId] ?? null,
        importedOvertimeHours: importedHours.current[row.employeeId] ?? null,
        payrollDays: payrollDaysForRow(row), workLocationName: locationName(row), readOnlyReason: dayReadOnlyReason(row) })), month, calendarDays)
      if (activeScope.current !== requested || editScope.current !== editVersion || importSequence.current !== id) return
      setTool(null)
      setDraft(reviewed)
    } finally { if (activeScope.current === requested && importSequence.current === id) setUploading(false) }
  }
  const downloadTemplate = async (includeExisting: boolean) => {
    if (downloading || loading || saving || pendingCellSave()) return
    const requested = activeScope.current
    setDownloading(true)
    try {
      const result = await getWorkLocationsResult()
      if (activeScope.current !== requested) return
      if (!result.ok) throw Error(result.error || 'Work locations could not be read for the attendance template.')
      const locations = new Map(result.data.filter(location => location.clientId === p.clientId).map(location => [location.id, location]))
      downloadXlsx(`monthly-attendance-${month}.xlsx`, workbook(matchingRows, locations, includeExisting))
    } finally { if (activeScope.current === requested) setDownloading(false) }
  }
  const dayCell = (row: EmployeeMonthlyAttendance, field: DayField) => {
    const cellScope = activeScope.current, generation = sequence.current, state = cellSaves[row.employeeId]
    const issue = state?.status === 'error' && state.field === field ? state.message : undefined
    const messageId = `monthly-days-${p.clientId}-${month}-${row.employeeId}-${field}`
    const divisor = field === 'payrollDaysOverride'
    const limit = divisor ? 31 : field === 'presentDays' ? presentLimit(row) : row.allowPayableAbovePayrollDays ? 999.99 : payrollDaysForRow(row)
    const savedValue = inputs(row)[field] || (divisor ? String(policyDaysForRow(row) ?? '') : '')
    return <div className="monthly-attendance-day-cell"><Input type="number" className="attendance-day-input" min={divisor ? 1 : 0} max={limit} step={divisor ? 1 : 0.01}
      placeholder={divisor ? String(policyDaysForRow(row) ?? '') : undefined}
      aria-label={`${row.employeeName} ${divisor ? 'Payroll days' : field}`} aria-invalid={!!issue} aria-describedby={issue ? messageId : undefined} status={issue ? 'error' : undefined}
      title={dayReadOnlyReason(row) || issue || (divisor ? 'Clear the field to use the policy divisor.' : undefined)} disabled={loading || saving || uploading || !!draft || !!dayReadOnlyReason(row)}
      value={edits[row.employeeId]?.[field] ?? savedValue} onChange={event => {
        if (activeScope.current !== cellScope || sequence.current !== generation || loading || busy.current || uploading || draft || dayReadOnlyReason(row)) return
        const value = event.target.value
        const previous = editValues.current[row.employeeId] || inputs(row)
        editVersions.current[row.employeeId] = (editVersions.current[row.employeeId] || 0) + 1
        cellQueue.current.delete(row.employeeId)
        netPayRequests.current.get(row.employeeId)?.abort()
        netPayRequests.current.delete(row.employeeId)
        setNetPay(current => {
          if (!current[row.employeeId]) return current
          const next = { ...current }; delete next[row.employeeId]; return next
        })
        updateEdits({ ...editValues.current, [row.employeeId]: withDayInput(row, previous, field, value) })
        setCellSaves(current => ({ ...current, [row.employeeId]: { status: 'editing', field } })); setError(''); updateAutoSaving()
      }} onFocus={event => { if (issue) event.currentTarget.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }}
      onBlur={() => saveCellOnBlur(row.employeeId, field, cellScope, generation)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} />
      {issue && <small id={messageId} role="alert">{issue}</small>}
      {field === 'payableDays' && hasMonthlySplit(row) && row.splitPayableDays && row.splitPayableDays.length > 1 &&
        <Tag color="green" className="monthly-split-days" title="Payable days by work location">{row.splitPayableDays.join(' + ')} = {row.payableDays}</Tag>}
      {field === 'payableDays' && row.salarySplit && !edits[row.employeeId] &&
        (row.salarySplit.saved || row.salarySplit.automatic) &&
        <Tag color={row.salarySplit.needsReview ? 'gold' : 'blue'} className="monthly-split-days" title="Payable days by salary profile">
          {row.salarySplit.needsReview ? 'Review days' : 'Pay · ' + row.salarySplit.rows.map(part => part.payableDays).join(' + ')}
        </Tag>}
      {field === 'presentDays' && !issue && !edits[row.employeeId] && hasCalculatedMonthlyPresent(row.remarks) && <small title={state?.presentNote}>Auto-calculated</small>}
      {!issue && state?.field === field && (state.status === 'saving' || state.status === 'saved') && <small className={`monthly-attendance-cell-${state.status}`} role="status">{state.status === 'saving' ? 'Saving…' : 'Saved'}</small>}</div>
  }
  const splitSaved = async (employee: EmployeeMonthlyAttendance, total: number | null) => {
    if (activeScope.current !== scope || splitEmployee?.generation !== sequence.current) return
    const { employeeId } = employee, generation = sequence.current
    const result = await getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId, allowBeforeJoiningDate, true)
    if (activeScope.current !== scope || sequence.current !== generation) return
    setSplitEmployee(null)
    const saved = result.data.find(row => row.employeeId === employeeId && row.month === month)
    const salary = splitEmployee.salary
    const confirmed = saved && (salary
      ? saved.salarySplit?.saved === (total != null) && (total == null || saved.payableDays === total && !saved.salarySplit.needsReview)
      : hasMonthlySplit(saved) === (total != null) && (total == null || saved.presentDays === total && saved.payableDays === total))
    if (!result.ok || !saved || !confirmed) {
      p.onMessage(result.error || 'The split change was saved. Reloading attendance to confirm the monthly totals.', 'warning')
      setRevision(value => value + 1)
      return
    }
    netPayRequests.current.get(employeeId)?.abort()
    netPayRequests.current.delete(employeeId)
    const refreshed = new Map(result.data.map(row => [row.employeeId, row.salarySplit]))
    const next = rowValues.current.map(row => row.employeeId === employeeId ? saved : { ...row, salarySplit: refreshed.get(row.employeeId) })
    rowValues.current = next; setRows(next)
    setCellSaves(current => ({ ...current, [employeeId]: { status: 'saved' } }))
    void previewNetPay(saved)
    p.onMessage(salary ? (total == null ? 'Salary split cleared.' : 'Salary split saved.')
      : total == null ? 'Location split cleared.' : 'Location split and monthly attendance saved.')
  }
  const toggleOvertime = async (enabled: boolean) => {
    if (loading || busy.current || pendingCellSave() || overtimeDirty) return
    const requested = scope, generation = sequence.current
    busy.current = true; setSaving(true); setError('')
    try {
      const result = await saveMonthlyOvertime(p.clientId, month, { enabled })
      if (activeScope.current !== requested || sequence.current !== generation) return
      if (!result.ok || result.data?.clientId !== p.clientId || result.data.month !== month || result.data.enabled !== enabled)
        throw Error(result.error || 'Overtime setting could not be confirmed.')
      overtimeEnabledRef.current = enabled
      overtimeHours.current = result.data.hours
      importedHours.current = result.data.importedHours ?? {}
      setOvertimeEnabled(enabled); clearNetPay()
    } catch (failure) {
      if (activeScope.current === requested && sequence.current === generation) setError(failure instanceof Error ? failure.message : 'Overtime setting could not be saved.')
    } finally { busy.current = false; setSaving(false) }
  }
  const saveOvertimeOnBlur = async (row: EmployeeMonthlyAttendance, value: string, cellScope: string, generation: number) => {
    const { employeeId } = row
    if (activeScope.current !== cellScope || sequence.current !== generation || !overtimeEnabledRef.current
      || busy.current || loading || uploading || draft || overtimePending.current.has(employeeId) || readOnlyReason(row)) return
    const hours = value.trim() ? validDays(value, (calendarDays ?? 0) * 24) : 0
    if (hours === null) { setOvertimeErrors(current => ({ ...current, [employeeId]: 'Enter valid OT hours with up to two decimals.' })); return }
    const previous = overtimeHours.current[employeeId] ?? 0
    if (overtimeErrors[employeeId]) setOvertimeErrors(current => ({ ...current, [employeeId]: '' }))
    const clearEdit = () => setOvertimeEdits(current => { const next = { ...current }; delete next[employeeId]; return next })
    if (hours === previous) { clearEdit(); return }
    overtimePending.current.add(employeeId); updateAutoSaving()
    try {
      const result = await saveMonthlyOvertime(p.clientId, month, { employeeId, hours: hours || null, expectedHours: previous })
      if (activeScope.current !== cellScope || sequence.current !== generation) return
      if (!result.ok || result.data?.clientId !== p.clientId || result.data.month !== month || (result.data.hours[employeeId] ?? 0) !== hours)
        throw Error(result.error || 'OT hours could not be confirmed. Leave the cell again to retry.')
      overtimeHours.current[employeeId] = hours
      importedHours.current[employeeId] = result.data.importedHours?.[employeeId] ?? 0
      clearEdit()
      netPayRequests.current.get(employeeId)?.abort()
      netPayRequests.current.delete(employeeId)
      setNetPay(current => { const next = { ...current }; delete next[employeeId]; return next })
      const savedAttendance = rowValues.current.find(item => item.employeeId === employeeId)
      if (savedAttendance?.workingDays && savedAttendance.presentDays != null && !editValues.current[employeeId]) void previewNetPay(savedAttendance)
    } catch (failure) {
      if (activeScope.current === cellScope && sequence.current === generation)
        setOvertimeErrors(current => ({ ...current, [employeeId]: failure instanceof Error ? failure.message : 'OT hours could not be saved.' }))
    } finally {
      if (activeScope.current === cellScope && sequence.current === generation) {
        overtimePending.current.delete(employeeId); updateAutoSaving()
      }
    }
  }
  const overtimeCell = (row: EmployeeMonthlyAttendance) => {
    const { employeeId } = row, cellScope = activeScope.current, generation = sequence.current
    const saved = overtimeHours.current[employeeId] || ''
    const edit = overtimeEdits[employeeId]
    const issue = overtimeErrors[employeeId]
    const preview = netPay[employeeId]
    return <div className="monthly-attendance-day-cell">
      <Input type="number" className="attendance-day-input" min={0} max={(calendarDays ?? 0) * 24} step={0.01}
        aria-label={`${row.employeeName} approved OT hours`} value={edit ?? saved} status={issue ? 'error' : undefined}
        disabled={loading || saving || uploading || !!draft || overtimePending.current.has(employeeId) || !!readOnlyReason(row)}
        onChange={event => {
          const value = event.target.value
          setOvertimeEdits(current => ({ ...current, [employeeId]: value }))
          setOvertimeErrors(current => ({ ...current, [employeeId]: '' }))
        }}
        onBlur={event => void saveOvertimeOnBlur(row, event.currentTarget.value, cellScope, generation)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} />
      {issue ? <small role="alert">{issue}</small> : overtimePending.current.has(employeeId) ? <small role="status">Saving…</small>
        : edit == null && !!saved && (preview?.status === 'loading' ? <small role="status">Calculating OT…</small>
          : preview?.status === 'ready' ? <small role="status" className="attendance-ot-amount">{preview.overtimeLabel} {netPayFormat.format(preview.overtime)}</small>
            : preview?.status === 'error' ? <small role="alert">{preview.message}</small>
              : canPreviewNetPay && !readOnlyReason(row) && row.workingDays > 0 && row.presentDays != null
                ? <button type="button" className="attendance-ot-preview" onClick={() => void previewNetPay(row)}>Preview OT pay</button> : null)}
      <small>{row.overtimeShiftHours == null ? 'Review shift hours' : `Policy shift · ${Number(row.overtimeShiftHours.toFixed(2))} hrs/day`}</small>
    </div>
  }
  const draftPresentCell = (row: MonthlyAttendanceReviewedRow) => <div className="monthly-attendance-day-cell">
    <Input type="number" min={0} max={row.attendanceCycleDays ?? row.workingDays} step={0.01} value={row.presentDays ?? ''}
      disabled={saving || loading || !rows.some(saved => saved.employeeId === row.employeeId)}
      aria-label={`${row.employeeName} reviewed Present`} aria-invalid={!!row.presentError} status={row.presentError ? 'error' : undefined}
      onChange={event => {
        const presentDays = validDays(event.target.value, row.attendanceCycleDays ?? row.workingDays)
        setDraft(current => current?.map(item => item.employeeId === row.employeeId ? {
          ...item, presentDays, autoPresentSource: undefined, autoPresentExplanation: undefined,
          actualPresenceKnown: presentDays != null, remarks: monthlyAttendanceRemarks(item.remarks),
          presentError: presentDays == null ? `Enter Present days from 0 to ${row.workingDays}, with up to two decimals.` : undefined,
        } : item) ?? null)
      }} />
    {row.presentError && <small role="alert">{row.presentError}</small>}
    {row.autoPresentSource && <small title={row.autoPresentExplanation}>{presentLabels[row.autoPresentSource]}</small>}
  </div>
  const savedFillRows = new Map((fillReview ? rows : []).map(row => [row.employeeId, row]))
  const savedFillDays = (row: MonthlyAttendanceReviewedRow, field: ReviewDayField) => {
    const saved = savedFillRows.get(row.employeeId)
    return saved && (saved.workingDays > 0 || saved.presentDays != null) ? saved[field] : null
  }
  const reviewDayColumn = (key: ReviewDayField, label: string) => ({
    key, label,
    value: (row: MonthlyAttendanceReviewedRow) => fillReview && !fillReview.selectedIds.has(row.employeeId) ? savedFillDays(row, key) : row[key],
    render: fillReview ? (row: MonthlyAttendanceReviewedRow) => {
      const saved = savedFillDays(row, key)
      if (!fillReview.selectedIds.has(row.employeeId) || saved === row[key]) return saved ?? '—'
      return <span>{saved ?? '—'} → <b>{row[key] ?? '—'}</b></span>
    } : key === 'presentDays' ? draftPresentCell : undefined,
  })
  const rowStatus = (row: EmployeeMonthlyAttendance) => {
    const reason = readOnlyReason(row)
    if (reason) return metadata(row.employeeId)?.lockedPayRunId ? `Saved payroll #${metadata(row.employeeId)?.lockedPayRunId}` : reason
    if (hasMonthlySplit(row)) return showSplits ? 'Split location' : 'Enable Split Location to edit'
    const state = cellSaves[row.employeeId]?.status
    return state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved' : state === 'editing' ? 'Unsaved changes' : state === 'saved' ? 'Saved' : dayLimitIssue(row) ? 'Review days' : row.presentDays == null || row.workingDays <= 0 ? 'Pending days' : 'Recorded'
  }
  const netPayCell = (row: EmployeeMonthlyAttendance) => {
    const preview = netPay[row.employeeId]
    if (edits[row.employeeId] || overtimeEdits[row.employeeId] != null || readOnlyReason(row) || dayLimitIssue(row) || row.presentDays == null || row.workingDays <= 0) return '—'
    if (preview?.status === 'loading') return <span role="status">Calculating…</span>
    if (preview?.status === 'ready') {
      const amount = <strong className="monthly-attendance-net-pay" title="Net pay preview">{netPayFormat.format(preview.amount)}</strong>
      if (!preview.pfCappingStatus && !preview.monthlySplit?.length) return amount
      return <>{amount}{preview.pfCappingStatus && <small>PF Capping {preview.pfCappingStatus}</small>}<MonthlySplitSummary lines={preview.monthlySplit} compact /></>
    }
    return <Tooltip title={preview?.message}>
      <Button size="small" disabled={loading || saving || uploading} aria-label={`${preview ? 'Retry' : 'Preview'} net pay for ${row.employeeName}`}
        onClick={() => void previewNetPay(row)}>{preview ? 'Retry preview' : 'Preview'}</Button>
    </Tooltip>
  }
  const confirmEarlierJoining = async (checked: boolean) => {
    if (loading || saving || pendingCellSave() || uploading || fillReview) return
    const previous = earlierJoining.current
    earlierJoining.current = checked; setAllowBeforeJoiningDate(checked)
    const requested = activeScope.current, generation = sequence.current
    setLoading(true); setError('')
    try {
      const result = await getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId, checked, true)
      if (activeScope.current !== requested || sequence.current !== generation) return
      if (!result.ok) throw Error(result.error || 'Earlier-joining employees could not be loaded. Retry this option.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      const refreshed = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
      rowValues.current = refreshed; setRows(refreshed); clearNetPay()
      const refreshedByEmployee = new Map(refreshed.map(row => [row.employeeId, row]))
      setDraft(current => current?.map(row => {
        const latest = refreshedByEmployee.get(row.employeeId)
        if (!latest) return { ...row, presentError: 'This employee is outside the current attendance scope. Close the review and check the joining date option.' }
        if (row.presentDays != null && !row.autoPresentSource) return row
        const resolved = resolveMonthlyAttendancePresent(latest, row.workingDays, row.payableDays)
        return { ...row, ...resolved, actualPresenceKnown: resolved.presentDays != null, presentError: resolved.presentError, autoPresentSource: resolved.autoPresentSource,
          autoPresentExplanation: resolved.autoPresentExplanation, remarks: monthlyAttendanceRemarks(row.remarks, resolved.autoPresentSource) }
      }) ?? null)
    } catch (failure) {
      if (activeScope.current === requested && sequence.current === generation) {
        earlierJoining.current = previous; setAllowBeforeJoiningDate(previous)
        setError(failure instanceof Error ? failure.message : 'Attendance scope could not be refreshed.')
      }
    } finally { if (activeScope.current === requested && sequence.current === generation) setLoading(false) }
  }
  const joiningDateControl = <Tooltip title="Allow attendance before the recorded joining date for this month.">
    <span onMouseDown={event => event.preventDefault()}>
      <Checkbox checked={allowBeforeJoiningDate} disabled={loading || saving || autoSaving || uploading || !!fillReview || overtimeDirty}
        onChange={event => { void confirmEarlierJoining(event.target.checked) }}>Allow pre-joining days</Checkbox>
    </span>
  </Tooltip>
  const toolbar = <div className="attendance-review-toolbar monthly-attendance-toolbar">
    <AttendancePayrollNavigation headerSlot={p.headerControlsSlot === 'attendance-review-page-controls' ? 'attendance-review-navigation-controls' : undefined}
      onNavigate={p.onPayrollNavigate} month={month} workLocationId={p.navigationLocationId} employeeIds={rows.map(row => row.employeeId)}
      busy={saving || autoSaving || uploading} canContinue={!loading && !!rows.length} hasUnsavedChanges={changes.length > 0 || !!draft || overtimeDirty} />
    {p.viewControls}
    <div className="attendance-review-controls">
      {p.clientControl}
      {!p.embeddedAction && <label className="attendance-review-field attendance-review-month">
        <span><CalendarOutlined /> Payroll month</span>
        <Input type="month" disabled={saving || autoSaving || uploading || !!draft || overtimeDirty || !!changes.length} value={month} onChange={event => setMonth(event.target.value)} />
      </label>}
      <div className="monthly-attendance-options">
        {joiningDateControl}
        <Checkbox checked={overtimeEnabled} disabled={loading || saving || autoSaving || uploading || !!draft || overtimeDirty || !rows.length}
          onChange={event => void toggleOvertime(event.target.checked)}>Calculate overtime</Checkbox>
        <Checkbox checked={showSplits} disabled={loading || saving || autoSaving || uploading || !!draft || !rows.length}
          onChange={event => setSplitVisibilityOverride(event.target.checked)}>Split Location</Checkbox>
      </div>
      <Dropdown trigger={['click']} disabled={fillDisabled} menu={{
        items: [
          { key: 'upload', label: 'Bulk upload', icon: <FileExcelOutlined /> },
          { key: 'fill', label: 'Bulk filling', icon: <EditOutlined /> },
        ],
        onClick: ({ key }) => { setFillDays(''); setTool(key === 'upload' ? 'upload' : 'fill') },
      }}>
        <Button className="attendance-tools" icon={<ToolOutlined />} disabled={fillDisabled}>Tools <DownOutlined /></Button>
      </Dropdown>
    </div>
  </div>
  return <section className="card payroll-location-attendance monthly-attendance-inputs">
    <AttendanceApprovalNotice clientId={p.clientId} month={month} />
    {p.headerControlsSlot ? <PageHeaderPortal slot={p.headerControlsSlot}>{toolbar}</PageHeaderPortal> : toolbar}
    {splitEmployee?.scope === scope && splitEmployee.salary && splitEmployee.row.salarySplit &&
      <MonthlySalarySplitModal clientId={p.clientId} employee={splitEmployee.row} split={splitEmployee.row.salarySplit}
        payrollDays={splitEmployee.payrollDays} allowBeforeJoiningDate={allowBeforeJoiningDate}
        onCancel={() => setSplitEmployee(null)} onSaved={total => splitSaved(splitEmployee.row, total)} />}
    {splitEmployee?.scope === scope && !splitEmployee.salary && <MonthlyLocationSplitModal clientId={p.clientId} employee={splitEmployee.row} payrollDays={splitEmployee.payrollDays}
      canSetState={session?.user.permissions.some(permission => ['settings.manage', 'client.settings.manage'].includes(permission.toLowerCase()))}
      allowBeforeJoiningDate={allowBeforeJoiningDate} onCancel={() => setSplitEmployee(null)} onSaved={total => splitSaved(splitEmployee.row, total)} />}
    {tool === 'upload' && <AttendanceBulkWorkbookModal clientName={clientName} month={month}
      onClose={() => setTool(null)} onDownload={downloadTemplate} onUpload={importFile} />}
    <Modal title="Bulk filling" open={tool === 'fill'} width={410} onCancel={() => setTool(null)} footer={null}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <div>{month} · {matchingCount} matching {matchingCount === 1 ? 'employee' : 'employees'}</div>
        <label className="attendance-review-field"><span>Days to fill</span>
          <Input type="number" min={0} max={fillLimit} step={0.01} value={fillDays} disabled={fillDisabled}
            autoFocus aria-label="Days to fill" placeholder="Enter days" onChange={event => setFillDays(event.target.value)} />
        </label>
        <Space wrap>
          <Button data-testid="monthly-fill-present" type="primary" disabled={!canFill || Number(fillDays) > 31} onClick={() => reviewFill('presentDays')}>Fill Present</Button>
          <Button data-testid="monthly-fill-payable" disabled={!canFill} onClick={() => reviewFill('payableDays')}>Fill Payable</Button>
        </Space>
      </Space>
    </Modal>
    {error && <Alert type="error" showIcon message={error} action={!rows.length && !loading
      ? <Button onClick={() => setRevision(value => value + 1)}>Retry attendance</Button> : undefined} />}
    <DataTable rows={rows} fillHeight={!p.embeddedAction} scrollY={p.embeddedAction ? 'clamp(130px, 45dvh, 480px)' : undefined} hideExport loading={loading} getRowId={row => row.employeeId} onVisibleRowsChange={receiveVisibleRows} rowLabel="employees" emptyText={error ? 'Attendance could not be loaded. Review the message above.' : 'No employees belong to this attendance scope.'} columns={[
      { key: 'employeeName', label: 'Employee', width: showSplits ? 202 : 164, wrap: true, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>
        {showSplits && <Tooltip title={readOnlyReason(row) || 'Split payable days by work location'}>
          <Button size="small" style={{ float: 'right' }} icon={<BranchesOutlined />} type={hasMonthlySplit(row) ? 'primary' : 'default'}
            disabled={loading || saving || uploading || downloading || autoSaving || !!changes.length || overtimeDirty || !!draft || !!readOnlyReason(row) || !payrollDaysForRow(row)}
            aria-label={`Split location for ${row.employeeCode}`} onClick={() => {
              const payrollDays = payrollDaysForRow(row)
              if (payrollDays && !pendingCellSave()) setSplitEmployee({ row, payrollDays, scope, generation: sequence.current })
            }} />
        </Tooltip>}
        {row.employeeName}<small>{row.employeeCode}</small>
        {row.salarySplit && row.salarySplit.rows.length > 1 && <Tooltip title={row.salarySplit.automatic
          ? 'View automatic allocation from dated attendance' : readOnlyReason(row) || 'Allocate payable days by salary profile'}>
          <Button size="small" icon={<CalendarOutlined />} type={row.salarySplit.saved ? 'primary' : 'default'}
            aria-label={`Salary split for ${row.employeeCode}`}
            disabled={loading || saving || uploading || downloading || autoSaving || !!changes.length || overtimeDirty || !!draft ||
              !row.salarySplit.automatic && (!!readOnlyReason(row) || !payrollDaysForRow(row))}
            onClick={() => {
              if (!pendingCellSave()) setSplitEmployee({ row, payrollDays: payrollDaysForRow(row) ?? row.workingDays,
                scope, generation: sequence.current, salary: true })
            }}>Salary Split{row.salarySplit.automatic ? ' · Auto' : ''}</Button>
        </Tooltip>}
      </> },
      { key: 'skillCategory', label: 'Category', width: 118, value: categoryLabel, wrap: true },
      { key: 'workingDays', label: 'Payroll days', width: 141, wrap: true, value: row => payrollDaysForRow(row) ?? '', render: row => dayCell(row, 'payrollDaysOverride') },
      { key: 'presentDays', label: 'Present', width: 108, wrap: true, render: row => {
        const timings = formatPolicyTimings(row.policyTimings)
        return <>{dayCell(row, 'presentDays')}{timings && <small title="Scheduled In/Out for the monthly total">Policy {timings}</small>}</>
      } },
      { key: 'payableDays', label: 'Payable', width: 106, wrap: true, render: row => dayCell(row, 'payableDays') },
      ...(overtimeEnabled ? [{ key: 'approvedOvertimeHours', label: 'Approved OT (hrs)', width: 170, wrap: true,
        value: (row: EmployeeMonthlyAttendance) => overtimeHours.current[row.employeeId] ?? '', render: overtimeCell }] : []),
      { key: 'status', label: 'Status', width: 100, wrap: true, value: rowStatus,
        render: row => <Tag title={cellSaves[row.employeeId]?.message || dayLimitIssue(row) || undefined} color={cellSaves[row.employeeId]?.status === 'error' ? 'error' : cellSaves[row.employeeId]?.status === 'saving' ? 'processing' : cellSaves[row.employeeId]?.status === 'saved' ? 'success' : dayLimitIssue(row) || row.presentDays == null || row.workingDays <= 0 ? 'gold' : undefined}>{rowStatus(row)}</Tag> },
      ...(canPreviewNetPay ? [{ key: 'netPay', label: 'Net Pay', width: 106, wrap: true, sortable: false, filterable: false, render: netPayCell }] : []),
    ]} />
    <Drawer title={fillReview ? `Review ${fillReview.field === 'presentDays' ? 'Present' : 'Payable'} fill` : 'Review monthly attendance'}
      open={!!draft} width={overtimeRows.length ? 'min(990px,96vw)' : 'min(820px,96vw)'} onClose={() => { if (!saving) closeReview() }} closable={!saving} maskClosable={!saving}
      footer={<Space><Button icon={<CloseOutlined />} disabled={saving} onClick={closeReview}>Close</Button><Button icon={<SaveOutlined />} data-testid="monthly-attendance-apply" type="primary" disabled={!selectedDraft?.length || saving || loading || selectedDraft.some(row => row.presentDays == null || row.presentError)} loading={saving} onClick={() => void apply()}>Apply attendance ({selectedCount})</Button></Space>}>
      {fillReview ? <>
        <p>{clientName} · {month} · Fill {fillReview.field === 'presentDays' ? 'Present' : 'Payable'} with {fillReview.value} days</p>
        <p><strong>{selectedCount} of {fillReview.matches} matching employees will be updated.</strong>{fillReview.unchanged > 0 && ` ${fillReview.unchanged} unchanged.`}</p>
        {!!draft?.length && <p>Changes show saved → after apply. Unticked employees keep their saved days.</p>}
        {allowBeforeJoiningDate && <p>Joining-date override is enabled for this review.</p>}
        {skippedCount > 0 && <Alert type="warning" showIcon message={`${skippedCount} matching employee${skippedCount === 1 ? '' : 's'} skipped`}
          description={<ul>{fillReview.skipped.map(([reason, count]) => <li key={reason}>{count} · {reason}</li>)}</ul>} />}
      </> : <><p>{month} · {draft?.length || 0} reviewed employee monthly totals.</p>{joiningDateControl}</>}
      {!!extraPayableRows.length && <Alert type="info" showIcon
        message={`Extra days kept as payable for ${extraPayableRows.length} employee${extraPayableRows.length === 1 ? '' : 's'}`}
        description="These days count towards wages. Any OT previously converted from Excel for these employees will be removed. Manual OT stays unchanged." />}
      {!!overtimeRows.length && <Alert type={reducesOvertime ? 'warning' : 'info'} showIcon
        message={`Extra payable days converted to OT for ${overtimeRows.length} employee${overtimeRows.length === 1 ? '' : 's'}`}
        description={<>
          {!overtimeEnabled && `Apply will enable overtime for ${clientName} for ${month}. `}
          Manual OT is kept. Re-uploading extra days replaces only the previous Excel hours.{' '}
          OT pay requires an active earning formula using OT_HOURS in the salary template.
        </>} />}
      {error && <Alert type="error" showIcon message={error} />}
      {(!fillReview || !!draft?.length) && <DataTable rows={draft || []} getRowId={row => row.employeeId} hideExport
        rowSelection={fillReview && draft ? {
          selectedRowKeys: [...fillReview.selectedIds],
          fixed: true,
          hideSelectAll: true,
          columnTitle: <Tooltip title="Select all reviewed employees"><Checkbox aria-label="Select all reviewed employees"
            checked={allReviewedSelected} indeterminate={selectedCount > 0 && !allReviewedSelected} disabled={saving || loading}
            onChange={event => selectFillRows(event.target.checked ? draft.map(row => row.employeeId) : [])} /></Tooltip>,
          getCheckboxProps: row => ({ 'aria-label': `Select ${row.employeeCode}`, disabled: saving || loading }),
          onChange: keys => selectFillRows(keys.map(Number)),
        } : undefined}
        columns={[{ key: 'employeeName', label: 'Employee' }, { key: 'employeeCode', label: 'Code' }, { key: 'workingDays', label: 'Payroll days' },
          { ...reviewDayColumn('presentDays', 'Present'), width: 210, wrap: true }, reviewDayColumn('payableDays', 'Payable'),
          ...(overtimeRows.length ? [{ key: 'overtimeImport', label: 'Approved OT (hrs)', width: 180, wrap: true,
            value: (row: MonthlyAttendanceReviewedRow) => row.overtimeImport?.hours ?? '',
            render: (row: MonthlyAttendanceReviewedRow) => {
              const ot = row.overtimeImport
              if (!ot) return '—'
              const manual = Number((ot.hours - ot.convertedHours).toFixed(2))
              return <div><Tag color={ot.expectedHours > ot.hours ? 'orange' : 'green'}>
                {ot.expectedHours > 0 && `${ot.expectedHours} → `}{ot.hours} hrs</Tag>
                <div><small>({ot.payableDays} − {row.workingDays}) × {Number(row.overtimeShiftHours?.toFixed(2))} = {ot.convertedHours} hrs</small></div>
                {manual > 0 && <small>+ {manual} manual hrs</small>}
              </div>
            } }] : []), reviewDayColumn('lopDays', 'LOP')]} />}
    </Drawer>
  </section>
}
