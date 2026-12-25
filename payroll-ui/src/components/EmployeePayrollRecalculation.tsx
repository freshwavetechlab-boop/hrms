import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Drawer, Input, InputNumber, Select } from 'antd'
import { Link } from 'react-router-dom'
import { getJsonResult, postJson } from '../services/apiClient'
import { getDropdownsResult } from '../services/settingsService'
import type { Drop, PayRun, RunEmployee } from '../types/payroll'
import { adjustmentReasonOptions, clientAdjustmentReasonLabels, resolveAdjustmentReasonCode } from '../utils/payrollAdjustmentIdentity'
import { recalculationPreviewError, type EmployeeAdjustmentComponent, type EmployeeRecalculationPreview } from '../utils/employeePayrollRecalculation'
import { money } from '../utils/salary'
import { presentDayText } from '../utils/payrollAttendanceDisplay'
import DataTable from './DataTable'
import './PayrollReview.css'

const maxAdjustment = 1_000_000_000
const isValidAmount = (value: number | null) => value !== null && value > 0 && value <= maxAdjustment

export default function EmployeePayrollRecalculation({ run, employee, disabled, onChanged, renderTrigger }: {
  run: PayRun; employee: RunEmployee; disabled: boolean; onChanged: () => Promise<void>
  renderTrigger?: (open: () => void, disabled: boolean, openAdjustment: () => void) => React.ReactNode
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [preview, setPreview] = useState<EmployeeRecalculationPreview | null>(null), [confirmed, setConfirmed] = useState(false), [reason, setReason] = useState('')
  const [adjustmentMode, setAdjustmentMode] = useState(false)
  const [components, setComponents] = useState<EmployeeAdjustmentComponent[]>([])
  const [componentId, setComponentId] = useState<string>()
  const [reasonMasters, setReasonMasters] = useState<Drop[]>([])
  const [adjustmentReason, setAdjustmentReason] = useState('')
  const [amount, setAmount] = useState<number | null>(null)
  const [checkingAdjustment, setCheckingAdjustment] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pending = useRef(false), sequence = useRef(0)
  const { id, clientId, payPeriod, status } = run
  const { employeeId } = employee
  const path = `/api/pay-runs/${id}/employees/${employeeId}`
  const validAmount = isValidAmount(amount)
  const reasonLabels = clientAdjustmentReasonLabels(reasonMasters, clientId)
  const reasonOptions = adjustmentReasonOptions(reasonLabels, '')
  const defaultReason = components.find(component => component.id === componentId)?.category === 'Deduction' ? 'Recovery/Correction' : 'Arrears'
  const reasonCode = resolveAdjustmentReasonCode(adjustmentReason || defaultReason, reasonLabels)
  const refresh = async (forAdjustment = false) => {
    if (pending.current) return
    const request = ++sequence.current
    pending.current = true; setBusy(true); setError(''); setPreview(null); setConfirmed(false)
    try {
      const [response, masterResult] = await Promise.all([
        getJsonResult<EmployeeRecalculationPreview | null>(`${path}/recalculation-preview${forAdjustment ? '?forAdjustment=true' : ''}`, null, { toast: false, loader: false, timeoutMs: 120000 }),
        forAdjustment ? getDropdownsResult() : Promise.resolve(null),
      ])
      if (request !== sequence.current) return
      if (!response.ok || !response.data) throw Error(response.error || 'Calculation preview is unavailable. Check that the updated API is running.')
      const failure = recalculationPreviewError(response.data, run, employee)
      if (forAdjustment && response.data.payRunId === id && response.data.employeeId === employeeId
        && response.data.clientId === clientId && response.data.payPeriod === payPeriod && response.data.status === 'Draft') {
        if (!masterResult?.ok) throw Error(masterResult?.error || 'Client adjustment reasons could not be loaded. Refresh the preview.')
        setReasonMasters(masterResult.data)
        setComponents(response.data.adjustmentComponents ?? [])
        if (!response.data.adjustmentComponents?.length && failure) throw Error(failure)
        return
      }
      if (failure) throw Error(failure)
      if (!forAdjustment) setPreview(response.data)
    } catch (failure) { if (request === sequence.current) setError(failure instanceof Error ? failure.message : 'Unable to preview this employee.') }
    finally { if (request === sequence.current) { pending.current = false; setBusy(false) } }
  }
  useEffect(() => {
    if (!open || !adjustmentMode || !componentId || !validAmount) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      const response = await postJson(`${path}/recalculation-preview`, { componentId, amount, reasonCode }, null as EmployeeRecalculationPreview | null,
        { signal: controller.signal, toast: false, loader: false, timeoutMs: 120000 })
      if (controller.signal.aborted) return
      const failure = response.ok && response.data
        ? recalculationPreviewError(response.data, { id, clientId, payPeriod, status }, { employeeId }, reasonCode)
        : response.error || 'Unable to preview this adjustment.'
      setError(failure)
      setPreview(failure ? null : response.data)
      setCheckingAdjustment(false)
    }, 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [open, adjustmentMode, componentId, amount, reasonCode, validAmount, attempt, path, id, clientId, payPeriod, status, employeeId])

  const updateAdjustment = (nextComponent: string | undefined, nextAmount: number | null, nextReason = adjustmentReason) => {
    setComponentId(nextComponent); setAmount(nextAmount); setAdjustmentReason(nextReason); setPreview(null); setError('')
    setCheckingAdjustment(!!nextComponent && isValidAmount(nextAmount))
  }
  const save = async () => {
    const adjustment = adjustmentMode && componentId && validAmount ? { componentId, amount, reasonCode } : undefined
    if (pending.current || !preview || (adjustmentMode ? !adjustment : !confirmed || !reason.trim())
      || recalculationPreviewError(preview, run, employee, adjustment?.reasonCode)) return
    const fingerprint = preview.expectedFingerprint
    pending.current = true; setBusy(true); setPreview(null); setConfirmed(false); setError('')
    try {
      const response = await postJson(`${path}/recalculate`, { expectedFingerprint: fingerprint, confirmed: true,
        reason: adjustment ? 'Draft payroll component adjustment' : reason.trim(), adjustment }, null,
        { toast: false, timeoutMs: 180000, timeoutMessage: 'Save outcome is unconfirmed. Refresh this payroll before retrying; no automatic retry was made.' })
      if (!response.ok) throw Error(response.error || 'Recalculation could not be confirmed. Refresh this payroll before retrying.')
      await onChanged(); setOpen(false)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to save this employee. Refresh before retrying.') }
    finally { pending.current = false; setBusy(false) }
  }
  const unavailable = disabled || run.status !== 'Draft' || employee.isSkipped
  const openEditor = (forAdjustment: boolean) => {
    setOpen(true); setReason(''); setAdjustmentMode(forAdjustment)
    setComponents([]); setReasonMasters([]); updateAdjustment(undefined, null, '')
    void refresh(forAdjustment)
  }
  const retryPreview = () => {
    if (!adjustmentMode || !componentId || !validAmount) { void refresh(adjustmentMode); return }
    setPreview(null); setError(''); setCheckingAdjustment(true); setAttempt(value => value + 1)
  }
  return <>
    {renderTrigger ? renderTrigger(() => openEditor(false), unavailable, () => openEditor(true))
      : <Button size="small" disabled={unavailable} onClick={() => openEditor(false)}>Recalculate pay</Button>}
    {open && <Drawer open placement="right" zIndex={1100} className="payroll-correction-drawer" title={adjustmentMode ? 'Add pay adjustment' : 'Recalculate pay'} width="min(680px, 100vw)" closable={!busy} maskClosable={!busy} keyboard={!busy} onClose={() => { if (!pending.current) { sequence.current++; setOpen(false); setPreview(null); setConfirmed(false) } }}
      footer={<div className="payroll-correction-footer">
        {(!adjustmentMode || error) && <Button disabled={busy || checkingAdjustment} onClick={retryPreview}>Refresh preview</Button>}
        <Button type="primary" loading={busy} disabled={busy || checkingAdjustment || !preview || (!adjustmentMode && (!confirmed || !reason.trim()))} onClick={() => void save()}>
          {adjustmentMode ? 'Save adjustment' : 'Save recalculated pay'}
        </Button>
      </div>}>
      <div className="payroll-correction-identity"><div><strong>{employee.employeeName}</strong><span>{employee.employeeCode} · {run.payPeriod}</span></div><div><span>Current take-home</span><strong>{money(employee.netPay)}</strong></div></div>
      {adjustmentMode ? <div className="payroll-correction-fields">
        <label className="payroll-correction-field"><span>Salary component</span><Select aria-label="Salary component"
          showSearch optionFilterProp="label" placeholder="Select a component" value={componentId} disabled={busy}
          getPopupContainer={trigger => trigger.parentElement ?? trigger}
          options={components.map(component => ({ value: component.id, label: `${component.name} · ${component.code} · ${component.category === 'Deduction' ? 'Recovery' : 'Extra pay'}` }))}
          onChange={value => updateAdjustment(value, amount)} notFoundContent="No eligible components" /></label>
        <label className="payroll-correction-field"><span>Amount</span><InputNumber aria-label="Adjustment amount"
          min={0} max={maxAdjustment} precision={2} prefix="₹" value={amount} disabled={busy}
          onChange={value => updateAdjustment(componentId, value)} /></label>
        <label className="payroll-correction-field"><span>Adjustment Reason</span><Select<string> aria-label="Adjustment Reason"
          showSearch optionFilterProp="label" value={reasonCode} options={reasonOptions} disabled={busy || !components.length}
          getPopupContainer={trigger => trigger.parentElement ?? trigger}
          onChange={value => updateAdjustment(componentId, amount, value)} /></label>
      </div> : <>
        <p className="payroll-correction-copy">Use this after updating this employee’s attendance or salary details. Compare the saved pay with the new calculation before applying it to this draft.</p>
        <div className="payroll-correction-links"><Link to={`/attendance?clientId=${run.clientId}&period=${run.payPeriod}&employeeIds=${employee.employeeId}`} target="_blank" rel="noopener noreferrer">Review attendance ↗</Link><Link to="/employees/master" target="_blank" rel="noopener noreferrer">Employee Master ↗</Link></div>
      </>}
      {(busy || checkingAdjustment) && <p role="status">Checking this employee’s calculation…</p>}
      {error && <Alert type="error" showIcon message={error} />}
      {preview?.before && preview.after && <>
        <DataTable title="Before & after" rows={[
          { field: 'Gross pay', before: money(preview.before.gross), after: money(preview.after.gross) },
          { field: 'Deductions', before: money(preview.before.deductions), after: money(preview.after.deductions) },
          { field: 'Net pay', before: money(preview.before.net), after: money(preview.after.net) },
          { field: 'Actual present', before: presentDayText(preview.before.presentDays), after: presentDayText(preview.after.presentDays) },
          { field: 'Payable days', before: String(preview.before.payableDays), after: String(preview.after.payableDays) },
        ]} getRowId={row => row.field} exportDisabled columns={[{ key: 'field', label: 'Calculation' }, { key: 'before', label: 'Saved' }, { key: 'after', label: 'Recalculated' }]} pageSizeOptions={[5]} />
        <DataTable title="Component changes" rows={preview.changes} getRowId={row => `${row.category}:${row.code}`} exportDisabled emptyText="No component amounts changed." columns={[{ key: 'name', label: 'Component' }, { key: 'before', label: 'Saved', render: row => money(row.before) }, { key: 'after', label: 'Recalculated', render: row => money(row.after) }]} pageSizeOptions={[10, 25]} />
        {!adjustmentMode && <>
          <label className="payroll-correction-field"><span>Reason for correction</span><Input.TextArea maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
          <Checkbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>Apply these changes to {employee.employeeName} in this draft.</Checkbox>
        </>}
      </>}
    </Drawer>}
  </>
}
