import { useState } from 'react'
import { Alert, Button, Drawer, InputNumber } from 'antd'
import type { PayRun, RunEmployee } from '../types/payroll'
import { getPayRun, updatePayRunEmployee } from '../services/payrollService'
import { money } from '../utils/salary'
import './PayrollReview.css'

export default function DraftPayrollAdjustments({ run, employee, disabled, onChanged, renderTrigger }: {
  run: PayRun; employee: RunEmployee; disabled: boolean; onChanged: () => Promise<void>
  renderTrigger?: (open: () => void, disabled: boolean) => React.ReactNode
}) {
  const [open, setOpen] = useState(false), [earnings, setEarnings] = useState(employee.oneTimeEarnings), [deductions, setDeductions] = useState(employee.oneTimeDeductions)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const valid = [earnings, deductions].every(value => Number.isFinite(value) && value >= 0)
  const save = async () => {
    if (busy || !valid) return
    setBusy(true); setError('')
    try {
      const current = await getPayRun(run.id), row = current?.employees.find(value => value.employeeId === employee.employeeId)
      if (current?.status !== 'Draft' || current.clientId !== run.clientId || current.payPeriod !== run.payPeriod || !row
        || ['presentDays', 'payableDays', 'oneTimeEarnings', 'oneTimeDeductions', 'manualTds', 'detailsJson', 'isSkipped'].some(key => row[key as keyof RunEmployee] !== employee[key as keyof RunEmployee])) throw Error('The saved draft changed. Close and refresh before editing its totals.')
      const response = await updatePayRunEmployee(run.id, { ...employee, oneTimeEarnings: earnings, oneTimeDeductions: deductions })
      if (!response.ok) throw Error(response.error || 'Draft update could not be confirmed. Refresh before retrying.')
      await onChanged(); setOpen(false)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Draft update failed.') }
    finally { setBusy(false) }
  }
  const unavailable = disabled || employee.presentDays == null || employee.presentDays !== employee.payableDays || employee.isSkipped
  const openEditor = () => { setEarnings(employee.oneTimeEarnings); setDeductions(employee.oneTimeDeductions); setError(''); setOpen(true) }
  return <>
    {renderTrigger ? renderTrigger(openEditor, unavailable) : <Button size="small" disabled={unavailable} onClick={openEditor}>One-time amounts</Button>}
    {open && <Drawer open placement="right" zIndex={1100} className="payroll-correction-drawer" title="One-time amounts" width="min(540px, 100vw)" onClose={() => { if (!busy) setOpen(false) }} maskClosable={!busy} keyboard={!busy} closable={!busy}
      footer={<div className="payroll-correction-footer"><Button disabled={busy} onClick={() => setOpen(false)}>Cancel</Button><Button type="primary" loading={busy} disabled={!valid} onClick={() => void save()}>Save and recalculate</Button></div>}>
      <div className="payroll-correction-identity"><div><strong>{employee.employeeName}</strong><span>{employee.employeeCode} · {run.payPeriod}</span></div><div><span>Current take-home</span><strong>{money(employee.netPay)}</strong></div></div>
      <p className="payroll-correction-copy">Use this for extra pay or a recovery for this employee in this payroll only. Enter the full totals, including any approved adjustments already shown here.</p>
      <div className="payroll-correction-fields">
        <label className="payroll-correction-field"><span>Extra pay total</span><InputNumber aria-label="Extra pay total" min={0} precision={2} prefix="₹" value={Number.isFinite(earnings) ? earnings : null} disabled={busy} onChange={value => setEarnings(value ?? Number.NaN)} /><small>For example, a one-time bonus or arrears.</small></label>
        <label className="payroll-correction-field"><span>Extra deduction total</span><InputNumber aria-label="Extra deduction total" min={0} precision={2} prefix="₹" value={Number.isFinite(deductions) ? deductions : null} disabled={busy} onChange={value => setDeductions(value ?? Number.NaN)} /><small>For example, a one-time recovery.</small></label>
      </div>
      <p className="payroll-correction-copy">{employee.presentDays} present · {employee.payableDays} payable days. Existing tax and approved adjustments are kept when this employee’s pay is recalculated.</p>
      {error && <Alert type="error" showIcon message={error} />}
    </Drawer>}
  </>
}
