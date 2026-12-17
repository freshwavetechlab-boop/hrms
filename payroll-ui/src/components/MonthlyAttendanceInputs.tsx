import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Checkbox, Drawer, Input, Space, Tag, Tooltip } from 'antd'
import { CalendarOutlined, CloseOutlined, DownloadOutlined, EnvironmentOutlined, ReloadOutlined, SaveOutlined, UndoOutlined, UploadOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import SearchSelect, { selectOptions } from './SearchSelect'
import { useAuthSession } from './AuthGate'
import AttendanceApprovalNotice from './AttendanceApprovalNotice'
import AttendancePayrollNavigation, { type AttendancePayrollNavigate } from './AttendancePayrollNavigation'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { getMonthlyAttendanceResult, saveMonthlyAttendance } from '../services/leaveAttendanceService'
import { formatPolicyTimings } from '../shared/attendanceShift'
import { simulateSavedEmployeeSalary } from '../services/payrollCalculationService'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import type { LocationAttendanceRow } from '../services/payrollLocationService'
import type { EmployeeMonthlyAttendance } from '../types/payroll'
import type { ToastType } from './ToastProvider'
import { parseImportPreviewSheets } from '../utils/importPreview'
import { hasCalculatedMonthlyPresent, monthlyAttendanceRemarks, prepareMonthlyAttendanceImport, resolveMonthlyAttendancePresent, type MonthlyAttendanceReviewedRow } from '../utils/monthlyAttendanceImport'
import { buildMonthlyAttendanceWorkbook, monthlyAttendanceCalendarDays } from '../utils/monthlyAttendanceWorkbook'
import { attendanceCycleRange } from '../utils/attendanceCycle'
import { employeeSkillToken } from '../utils/employeeSkillFormula'
import { assignedClients, isSelectedClientUser } from '../utils/clientAccess'
import { downloadXlsx } from '../utils/xlsx'
import { getWorkLocationsResult } from '../services/settingsService'
import { useClientMetadata } from '../hooks/useClientMetadata'

type Props = { clientId: number; reviewMonth?: string; onReviewMonthChange?: (month: string) => void; clientControl?: ReactNode; headerControlsSlot?: string;
  metadata: LocationAttendanceRow[]; navigationLocationId: number; onPayrollNavigate?: AttendancePayrollNavigate; onMessage: (message: string, type?: ToastType) => void; onOpenLocationGrid?: () => void; viewControls?: ReactNode; onViewStateChange?: (state: { dirty: boolean; busy: boolean }) => void }
type FillDayField = 'presentDays' | 'payableDays'
type DayField = FillDayField | 'payrollDaysOverride'
type ReviewDayField = FillDayField | 'lopDays'
type Inputs = Record<DayField, string>
type CellSaveState = { status: 'editing' | 'saving' | 'saved' | 'error'; field?: DayField; message?: string; presentNote?: string }
type CellSaveJob = { scope: string; generation: number; clientId: number; month: string; row: MonthlyAttendanceReviewedRow; version: number; field: DayField; allowBeforeJoiningDate: boolean }
type NetPayPreview = { status: 'loading' } | { status: 'ready'; amount: number } | { status: 'error'; message: string }
type FillReview = { scope: string; generation: number; field: FillDayField; value: number; matches: number; unchanged: number; skipped: [string, number][]; selectedIds: Set<number> }

const netPayFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })

const validDays = (text: string, limit: number) => {
  const value = Number(text)
  return text.trim() && Number.isFinite(value) && value >= 0 && value <= limit && Math.abs(value * 100 - Math.round(value * 100)) <= 0.000001 ? value : null
}

const presentLabels = { calculated: 'Auto-calculated', attendance: 'From dated attendance', saved: 'From saved Present' }
const skillLabels: Record<string, string> = { SKILL_IS_UNSKILLED: 'Unskilled', SKILL_IS_SEMI_SKILLED: 'Semi-skilled',
  SKILL_IS_SKILLED: 'Skilled', SKILL_IS_HIGHLY_SKILLED: 'Highly Skilled' }
const categoryLabel = (row: EmployeeMonthlyAttendance) => {
  const label = row.skillCategory?.trim()
  if (!label) return ''
  return /^fixed(?:\s|$)/i.test(label) ? 'Fixed' : skillLabels[employeeSkillToken(label)] ?? label
}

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
  const [category, setCategory] = useState('')
  const categories = useMemo(() => [...new Set(rows.map(categoryLabel).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [rows])
  const selectedCategory = categories.includes(category) ? category : ''
  const categoryRows = useMemo(() => selectedCategory ? rows.filter(row => categoryLabel(row) === selectedCategory) : rows, [rows, selectedCategory])
  const [draft, setDraft] = useState<MonthlyAttendanceReviewedRow[] | null>(null)
  const [fillDays, setFillDays] = useState(''), [fillReview, setFillReview] = useState<FillReview | null>(null)
  const selectedDraft = fillReview ? draft?.filter(row => fillReview.selectedIds.has(row.employeeId)) : draft
  const selectedCount = selectedDraft?.length ?? 0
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
  const metadata = (id: number) => p.metadata.find(row => row.employeeId === id)
  const locationName = (row: EmployeeMonthlyAttendance) => p.metadata.find(item => item.employeeId === row.employeeId && item.workLocationId === row.workLocationId)?.workLocationName || ''
  const protectedAttendanceReason = (row: EmployeeMonthlyAttendance) => {
    const source = row.sourceType.trim().toLowerCase()
    if (source === 'manuallocation' || metadata(row.employeeId)?.nativePart) return 'Edit dates in Location calendar'
    if (source === 'excelpayableonly' || source === 'excelpayableoverride') return 'Attendance is backed by a reviewed source. Review the source attendance to change days.'
    return ''
  }
  const useRecordedDivisor = (row: EmployeeMonthlyAttendance) => !!(protectedAttendanceReason(row) || metadata(row.employeeId)?.lockedPayRunId)
  const payrollDaysForRow = (row: EmployeeMonthlyAttendance) => {
    if (row.payrollDaysOverride != null) return row.payrollDaysOverride
    if (useRecordedDivisor(row) && row.workingDays > 0) return row.workingDays
    const { payrollDays, attendanceCycleStartDay, attendanceCycleEndDay } = row
    if (payrollDays != null && Number.isInteger(payrollDays) && payrollDays >= 1 && payrollDays <= 31) return payrollDays
    if (attendanceCycleStartDay != null && attendanceCycleEndDay != null) {
      const days = attendanceCycleRange(month, attendanceCycleStartDay, attendanceCycleEndDay)?.days
      if (days != null && days >= 1 && days <= 31) return days
    }
    return calendarDays
  }
  const policyDaysForRow = (row: EmployeeMonthlyAttendance) => row.policyPayrollDays ?? payrollDaysForRow(row)
  const presentLimit = (row: EmployeeMonthlyAttendance) => row.attendanceCycleDays ?? payrollDaysForRow(row)
  const readOnlyReason = (row: EmployeeMonthlyAttendance) => {
    const meta = metadata(row.employeeId)
    return !meta ? 'Employee is outside the selected attendance scope.' : meta.issue || (meta.lockedPayRunId ? 'Attendance is locked by saved payroll.' : protectedAttendanceReason(row))
  }
  const dayLimitIssue = (row: EmployeeMonthlyAttendance) => {
    const payrollDays = payrollDaysForRow(row)
    if (payrollDays === undefined || readOnlyReason(row)) return ''
    return row.payrollDaysIssue || ((row.presentDays ?? 0) > (presentLimit(row) ?? payrollDays) || row.payableDays > payrollDays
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
    setMatches(current => current?.source === categoryRows && ids.length === current.ids.length && ids.every((id, index) => id === current.ids[index])
      ? current : { source: categoryRows, ids })
  }, [categoryRows])
  const updateEdits = (next: Record<number, Inputs>) => { editValues.current = next; editScope.current = JSON.stringify(next); setEdits(next) }
  const currentCellJob = (job: CellSaveJob | null) => !!job && job.scope === activeScope.current && job.generation === sequence.current
  const pendingCellSave = () => currentCellJob(inFlight.current) || [...cellQueue.current.values()].some(currentCellJob)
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
      if (data.mode !== 'Employee' || data.clientId !== p.clientId || data.employeeId !== employeeId || data.payPeriod !== month
        || inputValue('PAYROLL_DAYS') !== payrollDays || inputValue('PRESENT_DAYS') !== presentDays || inputValue('PAYABLE_DAYS') !== payableDays) {
        throw Error('Payroll read different attendance totals. Refresh attendance and preview again.')
      }
      const amount = data.net
      setNetPay(current => ({ ...current, [employeeId]: { status: 'ready', amount } }))
    } catch (failure) {
      if (!controller.signal.aborted) setNetPay(current => ({ ...current, [employeeId]: { status: 'error', message: failure instanceof Error ? failure.message : 'Net pay could not be calculated.' } }))
    } finally {
      if (netPayRequests.current.get(employeeId) === controller) netPayRequests.current.delete(employeeId)
    }
  }

  useEffect(() => { p.onViewStateChange?.({ dirty: changes.length > 0 || !!draft, busy: saving || autoSaving || uploading || downloading }) }, [changes.length, draft, saving, autoSaving, uploading, downloading, p.onViewStateChange])
  useEffect(() => { if (p.reviewMonth) setMonth(p.reviewMonth) }, [p.reviewMonth])
  useEffect(() => { p.onReviewMonthChange?.(month) }, [month, p.onReviewMonthChange])
  useEffect(() => { if (!canPreviewNetPay) clearNetPay() }, [canPreviewNetPay])
  useEffect(() => onEmployeeMasterSaved(p.clientId, change => {
    if (change?.pfApplicabilityChanged || change?.salaryTemplateRevisionChanged) clearNetPay()
  }), [p.clientId, clearNetPay])
  useEffect(() => {
    const requested = scope, id = ++sequence.current
    activeScope.current = requested
    earlierJoining.current = false; setAllowBeforeJoiningDate(false)
    cellQueue.current.clear(); editVersions.current = {}; rowValues.current = []; clearNetPay()
    setLoading(true); setRows([]); updateEdits({}); setCellSaves({}); setDraft(null); setFillReview(null); setFillDays(''); setError(''); setUploading(false); setDownloading(false); updateAutoSaving()
    void getMonthlyAttendanceResult(p.clientId, month, p.navigationLocationId, false, true).then(result => {
      if (activeScope.current !== requested || sequence.current !== id) return
      if (!result.ok) throw Error(result.error || 'Monthly attendance could not be loaded.')
      const ids = new Set(p.metadata.map(row => row.employeeId))
      setRows(result.data.filter(row => ids.has(row.employeeId) && row.month === month)); setLoading(false)
    }).catch(e => { if (activeScope.current === requested && sequence.current === id) { setLoading(false); setError(e instanceof Error ? e.message : 'Monthly attendance could not be loaded.') } })
    return () => { sequence.current += 1; activeScope.current = 'inactive'; netPayRequests.current.forEach(request => request.abort()) }
  }, [scope, revision]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { activeScope.current = 'unmounted'; cellQueue.current.clear() }, [])

  const validatedCellRow = (row: EmployeeMonthlyAttendance, values: Inputs, field: DayField): { row: MonthlyAttendanceReviewedRow } | { field: DayField; message: string } => {
    const reason = readOnlyReason(row)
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
    const payableDays = validDays(values.payableDays, payrollDays)
    if (payableDays == null) return { field: 'payableDays', message: `Enter Payable days from 0 to ${payrollDays}, with up to two decimals.` }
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
      ...resolved, payableDays, lopDays: Math.round((payrollDays - payableDays) * 100) / 100,
      sourceType: 'Monthly', actualPresenceKnown: true, remarks: monthlyAttendanceRemarks(row.remarks || 'Monthly attendance.', resolved.autoPresentSource) } }
  }
  const attendanceUnchanged = (row: EmployeeMonthlyAttendance, next: EmployeeMonthlyAttendance) =>
    row.workingDays === next.workingDays && row.presentDays === next.presentDays && row.payableDays === next.payableDays
    && (row.payrollDaysOverride ?? null) === (next.payrollDaysOverride ?? null)
    && hasCalculatedMonthlyPresent(row.remarks) === hasCalculatedMonthlyPresent(next.remarks)

  const fillValue = validDays(fillDays, 31)
  const matchingCount = matches?.source === categoryRows ? matches.ids.length : 0
  const skippedCount = fillReview?.skipped.reduce((total, [, count]) => total + count, 0) ?? 0
  const fillDisabled = !matchingCount || loading || saving || autoSaving || uploading || downloading || !!changes.length || !!draft
  const canFill = !fillDisabled && fillValue !== null
  const reviewFill = (field: FillDayField) => {
    if (!canFill || !matches || fillValue == null || busy.current || pendingCellSave() || matches.source !== categoryRows || rowValues.current !== rows || activeScope.current !== scope) return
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
        if (eligibleDays != null && Math.max(checked.row.presentDays ?? 0, checked.row.payableDays) > eligibleDays) {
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
          const nextRows = rowValues.current.map(row => row.employeeId === employeeId ? { ...saved, presentCalculation: row.presentCalculation } : row)
          rowValues.current = nextRows; setRows(nextRows)
          // A slower response must never replace text entered after this blur.
          if (editVersions.current[employeeId] === job.version) {
            const nextEdits = { ...editValues.current }; delete nextEdits[employeeId]; updateEdits(nextEdits)
            setCellSaves(current => ({ ...current, [employeeId]: { status: 'saved', field: job.field, presentNote: job.row.autoPresentExplanation } }))
            void previewNetPay(saved)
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
      const calculations = new Map(rowValues.current.map(row => [row.employeeId, row.presentCalculation]))
      const refreshed = result.data.filter(row => ids.has(row.employeeId) && row.month === month)
        .map(row => ({ ...row, presentCalculation: calculations.get(row.employeeId) }))
      const savedByEmployee = new Map(refreshed.map(row => [row.employeeId, row]))
      if (selectedDraft.some(row => {
        const saved = savedByEmployee.get(row.employeeId)
        return !saved || saved.workingDays !== row.workingDays || saved.presentDays !== row.presentDays || saved.payableDays !== row.payableDays
      })) throw Error('Save response did not confirm every reviewed row. Refresh attendance before retrying.')
      const applied = fillReview ? new Set(selectedDraft.map(row => row.employeeId)) : null
      const nextRows = applied ? rowValues.current.map(row => applied.has(row.employeeId) ? savedByEmployee.get(row.employeeId) ?? row : row) : refreshed
      rowValues.current = nextRows; setRows(nextRows); updateEdits({}); setCellSaves({}); closeReview()
      if (applied) {
        for (const id of applied) { netPayRequests.current.get(id)?.abort(); netPayRequests.current.delete(id) }
        setNetPay(current => Object.fromEntries(Object.entries(current).filter(([id]) => !applied.has(Number(id)))))
      } else clearNetPay()
      p.onMessage(`${selectedDraft.length} employee monthly attendance rows saved.`)
    } catch (e) { if (activeScope.current === requested && sequence.current === generation) setError(e instanceof Error ? e.message : 'Monthly attendance save could not be confirmed.') }
    finally { busy.current = false; if (activeScope.current !== 'unmounted') setSaving(false) }
  }
  const importFile = async (file: File) => {
    if (loading || busy.current || pendingCellSave() || uploading || changes.length || draft) return
    if (calendarDays === undefined) { setError('Select a valid payroll month before uploading attendance.'); return }
    const requested = activeScope.current, editVersion = editScope.current, id = ++importSequence.current
    setError('')
    setUploading(true)
    try {
      const sheets = await parseImportPreviewSheets(file), sheet = sheets.find(item => item.name === 'Attendance') || sheets[0]
      if (!sheet) throw Error('No attendance worksheet found.')
      const reviewed = prepareMonthlyAttendanceImport([sheet.headers, ...sheet.rows], categoryRows.map(row => ({ ...row, payrollDays: payrollDaysForRow(row), workLocationName: locationName(row) })), month, calendarDays)
      for (const row of reviewed) {
        const reason = readOnlyReason(rows.find(saved => saved.employeeId === row.employeeId) || row)
        if (reason) throw Error(`${row.employeeName}: ${reason}`)
      }
      if (activeScope.current !== requested || editScope.current !== editVersion || importSequence.current !== id) return
      setDraft(reviewed)
    } catch (e) { if (activeScope.current === requested && editScope.current === editVersion && importSequence.current === id) setError(e instanceof Error ? e.message : 'Review the monthly attendance upload.') }
    finally { if (activeScope.current === requested && importSequence.current === id) setUploading(false) }
  }
  const downloadTemplate = async () => {
    if (downloading || loading || saving || pendingCellSave()) return
    const requested = activeScope.current
    setDownloading(true)
    try {
      const result = await getWorkLocationsResult()
      if (activeScope.current !== requested) return
      if (!result.ok) throw Error(result.error || 'Work locations could not be read for the attendance template.')
      const locations = new Map(result.data.filter(location => location.clientId === p.clientId).map(location => [location.id, location]))
      downloadXlsx(`monthly-attendance-${month}.xlsx`, buildMonthlyAttendanceWorkbook(categoryRows.map(row => ({ ...row,
        ...(hasCalculatedMonthlyPresent(row.remarks) ? { presentDays: null, remarks: monthlyAttendanceRemarks(row.remarks) } : {}),
        payrollDays: payrollDaysForRow(row), useRecordedDivisor: useRecordedDivisor(row), workLocationName: locationName(row), workLocationState: locations.get(row.workLocationId)?.state || '',
      })), month))
    } catch (e) { if (activeScope.current === requested) setError(e instanceof Error ? e.message : 'Attendance template could not be downloaded.') }
    finally { if (activeScope.current === requested) setDownloading(false) }
  }
  const dayCell = (row: EmployeeMonthlyAttendance, field: DayField) => {
    const cellScope = activeScope.current, generation = sequence.current, state = cellSaves[row.employeeId]
    const issue = state?.status === 'error' && state.field === field ? state.message : undefined
    const messageId = `monthly-days-${p.clientId}-${month}-${row.employeeId}-${field}`
    const divisor = field === 'payrollDaysOverride'
    const limit = divisor ? 31 : field === 'presentDays' ? presentLimit(row) : payrollDaysForRow(row)
    const savedValue = inputs(row)[field] || (divisor ? String(policyDaysForRow(row) ?? '') : '')
    return <div className="monthly-attendance-day-cell"><Input type="number" className="attendance-day-input" min={divisor ? 1 : 0} max={limit} step={divisor ? 1 : 0.01}
      placeholder={divisor ? String(policyDaysForRow(row) ?? '') : undefined}
      aria-label={`${row.employeeName} ${divisor ? 'Payroll days' : field}`} aria-invalid={!!issue} aria-describedby={issue ? messageId : undefined} status={issue ? 'error' : undefined}
      title={readOnlyReason(row) || issue || (divisor ? 'Clear the field to use the policy divisor.' : undefined)} disabled={loading || saving || uploading || !!draft || !!readOnlyReason(row)}
      value={edits[row.employeeId]?.[field] ?? savedValue} onChange={event => {
        if (activeScope.current !== cellScope || sequence.current !== generation || loading || busy.current || uploading || draft || readOnlyReason(row)) return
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
      {field === 'presentDays' && !issue && !edits[row.employeeId] && hasCalculatedMonthlyPresent(row.remarks) && <small title={state?.presentNote}>Auto-calculated</small>}
      {!issue && state?.field === field && (state.status === 'saving' || state.status === 'saved') && <small className={`monthly-attendance-cell-${state.status}`} role="status">{state.status === 'saving' ? 'Saving…' : 'Saved'}</small>}</div>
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
    const state = cellSaves[row.employeeId]?.status
    return state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved' : state === 'editing' ? 'Unsaved changes' : state === 'saved' ? 'Saved' : dayLimitIssue(row) ? 'Review days' : row.presentDays == null || row.workingDays <= 0 ? 'Pending days' : 'Recorded'
  }
  const netPayCell = (row: EmployeeMonthlyAttendance) => {
    const preview = netPay[row.employeeId]
    if (edits[row.employeeId] || readOnlyReason(row) || dayLimitIssue(row) || row.presentDays == null || row.workingDays <= 0) return '—'
    if (preview?.status === 'loading') return <span role="status">Calculating…</span>
    if (preview?.status === 'ready') return <strong className="monthly-attendance-net-pay" title="Net pay preview">{netPayFormat.format(preview.amount)}</strong>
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
  const joiningDateControl = () => <div style={{ marginBlock: 8 }}>
    <span onMouseDown={event => event.preventDefault()}><Checkbox checked={allowBeforeJoiningDate} disabled={loading || saving || autoSaving || uploading || !!fillReview}
      onChange={event => { void confirmEarlierJoining(event.target.checked) }}>Allow attendance before recorded joining date</Checkbox></span>
    <small style={{ display: 'block', color: 'var(--hrms-muted, #756e85)', marginTop: 4 }}>Confirm the employee actually worked earlier. Applies only to saved employee rows in {month}; the recorded joining date stays unchanged.</small>
  </div>
  const toolbar = <div className="attendance-review-toolbar">
    <AttendancePayrollNavigation headerSlot={p.headerControlsSlot === 'attendance-review-page-controls' ? 'attendance-review-navigation-controls' : undefined} onNavigate={p.onPayrollNavigate} month={month} workLocationId={p.navigationLocationId} employeeIds={rows.map(row => row.employeeId)} busy={saving || autoSaving || uploading} canContinue={!loading && !!rows.length} hasUnsavedChanges={changes.length > 0 || !!draft} />
    <div className="attendance-review-controls">{p.clientControl}{categories.length > 0 && <label className="attendance-review-field attendance-review-location">
      <span>Category</span><SearchSelect ariaLabel="Employee category" value={selectedCategory} options={selectOptions(categories, 'All categories')}
        disabled={saving || autoSaving || uploading || downloading || !!changes.length || !!draft} onChange={setCategory} />
    </label>}<label className="attendance-review-field attendance-review-month"><span><CalendarOutlined /> Payroll month</span><Input type="month" disabled={saving || autoSaving || uploading} value={month} onChange={event => setMonth(event.target.value)} /></label>
      <Button className="attendance-review-refresh" aria-label="Refresh review" title="Refresh review" icon={<ReloadOutlined />} disabled={saving || autoSaving || uploading || !!changes.length || !!draft} onClick={() => setRevision(value => value + 1)}>Refresh review</Button>{p.viewControls}
    </div>
    <div className="attendance-review-actions">
      {!p.viewControls && p.onOpenLocationGrid && <Button icon={<EnvironmentOutlined />} disabled={saving || autoSaving || !!changes.length || !!draft} onClick={p.onOpenLocationGrid}>Location-wise attendance</Button>}
      <Space size={6} wrap>
        <Input type="number" min={0} max={31} step={0.01} value={fillDays} disabled={fillDisabled} style={{ width: 82 }}
          aria-label="Days to fill" placeholder="Days" onChange={event => setFillDays(event.target.value)} />
        <Button data-testid="monthly-fill-present" disabled={!canFill} title={`Review Present for all ${matchingCount} matching employees`}
          onClick={() => reviewFill('presentDays')}>Fill Present</Button>
        <Button data-testid="monthly-fill-payable" disabled={!canFill} title={`Review Payable for all ${matchingCount} matching employees`}
          onClick={() => reviewFill('payableDays')}>Fill Payable</Button>
      </Space>
      <Button icon={<DownloadOutlined />} loading={downloading} disabled={loading || saving || autoSaving || downloading || !!changes.length || !!draft || !rows.length} onClick={downloadTemplate}>Download template</Button>
      <label className={`attendance-file-action ant-btn ant-btn-default${loading || saving || autoSaving || uploading || changes.length || draft ? ' ant-btn-disabled' : ''}`}><input style={{ display: 'none' }} aria-label="Upload monthly attendance" type="file" accept=".xlsx,.csv" disabled={loading || saving || autoSaving || uploading || !!changes.length || !!draft} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file) }} /><UploadOutlined />{uploading ? 'Reading attendance…' : 'Upload & review'}</label>
      <Button icon={<UndoOutlined />} disabled={saving || autoSaving || uploading || !Object.keys(edits).length} onClick={() => { updateEdits({}); setCellSaves({}); closeReview(); setError('') }}>Cancel edits</Button></div></div>
  return <section className="card payroll-location-attendance monthly-attendance-inputs">
    <AttendanceApprovalNotice clientId={p.clientId} month={month} />
    {p.headerControlsSlot ? <PageHeaderPortal slot={p.headerControlsSlot}>{toolbar}</PageHeaderPortal> : toolbar}
    <div className="attendance-review-readiness"><strong>{categoryRows.length} employees</strong><span>Monthly attendance</span><span className="attendance-review-edit-hint">Leave a cell to save. Clear Payroll Days to use the policy. Leave Present blank to use the available attendance calculation.</span></div>
    {joiningDateControl()}
    {error && <Alert type="error" showIcon message={error} />}
    <DataTable rows={categoryRows} fillHeight hideExport loading={loading} getRowId={row => row.employeeId} onVisibleRowsChange={receiveVisibleRows} rowLabel="employees" emptyText={error ? 'Attendance could not be loaded. Review the message above.' : 'No employees belong to this attendance scope.'} columns={[
      { key: 'employeeName', label: 'Employee', width: 220, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>{row.employeeName}<small>{row.employeeCode}</small></> },
      { key: 'workLocationId', label: 'Location', width: 180, value: locationName },
      { key: 'salaryTemplate', label: 'Salary template', width: 260, value: row => metadata(row.employeeId)?.employeeTemplateName || metadata(row.employeeId)?.templateName, wrap: true },
      { key: 'workingDays', label: 'Payroll days', width: 130, value: row => payrollDaysForRow(row) ?? '', render: row => dayCell(row, 'payrollDaysOverride') },
      { key: 'presentDays', label: 'Present', width: 150, wrap: true, render: row => {
        const timings = formatPolicyTimings(row.policyTimings)
        return <>{dayCell(row, 'presentDays')}{timings && <small title="Scheduled In/Out for the monthly total">Policy {timings}</small>}</>
      } },
      { key: 'payableDays', label: 'Payable', width: 130, wrap: true, render: row => dayCell(row, 'payableDays') },
      { key: 'status', label: 'Status / next step', width: 280, wrap: true, value: rowStatus,
        render: row => <Tag title={cellSaves[row.employeeId]?.message || dayLimitIssue(row) || undefined} color={cellSaves[row.employeeId]?.status === 'error' ? 'error' : cellSaves[row.employeeId]?.status === 'saving' ? 'processing' : cellSaves[row.employeeId]?.status === 'saved' ? 'success' : dayLimitIssue(row) || row.presentDays == null || row.workingDays <= 0 ? 'gold' : undefined}>{rowStatus(row)}</Tag> },
      ...(canPreviewNetPay ? [{ key: 'netPay', label: 'Net Pay', width: 150, sortable: false, filterable: false, render: netPayCell }] : []),
    ]} />
    <Drawer title={fillReview ? `Review ${fillReview.field === 'presentDays' ? 'Present' : 'Payable'} fill` : 'Review monthly attendance'}
      open={!!draft} width="min(820px,96vw)" onClose={() => { if (!saving) closeReview() }} closable={!saving} maskClosable={!saving}
      footer={<Space><Button icon={<CloseOutlined />} disabled={saving} onClick={closeReview}>Close</Button><Button icon={<SaveOutlined />} data-testid="monthly-attendance-apply" type="primary" disabled={!selectedDraft?.length || saving || loading || selectedDraft.some(row => row.presentDays == null || row.presentError)} loading={saving} onClick={() => void apply()}>Apply attendance ({selectedCount})</Button></Space>}>
      {fillReview ? <>
        <p>{clientName} · {month} · Fill {fillReview.field === 'presentDays' ? 'Present' : 'Payable'} with {fillReview.value} days</p>
        <p><strong>{selectedCount} of {fillReview.matches} matching employees will be updated.</strong>{fillReview.unchanged > 0 && ` ${fillReview.unchanged} unchanged.`}</p>
        {!!draft?.length && <p>Changes show saved → after apply. Unticked employees keep their saved days.</p>}
        {allowBeforeJoiningDate && <p>Joining-date override is enabled for this review.</p>}
        {skippedCount > 0 && <Alert type="warning" showIcon message={`${skippedCount} matching employee${skippedCount === 1 ? '' : 's'} skipped`}
          description={<ul>{fillReview.skipped.map(([reason, count]) => <li key={reason}>{count} · {reason}</li>)}</ul>} />}
      </> : <><p>{month} · {draft?.length || 0} reviewed employee monthly totals.</p>{joiningDateControl()}</>}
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
          { ...reviewDayColumn('presentDays', 'Present'), width: 210, wrap: true }, reviewDayColumn('payableDays', 'Payable'), reviewDayColumn('lopDays', 'LOP')]} />}
    </Drawer>
  </section>
}
