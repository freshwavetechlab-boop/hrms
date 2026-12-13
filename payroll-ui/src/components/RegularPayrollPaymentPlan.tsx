import { useEffect, useRef, useState } from 'react'
import { CalendarOutlined } from '@ant-design/icons'
import { Button } from 'antd'
import type { PayRun } from '../types/payroll'
import { savePlannedPayRunDate } from '../services/payrollService'

export default function RegularPayrollPaymentPlan({ run, editable, busy, onSaved }: {
  run: PayRun
  editable: boolean
  busy: boolean
  onSaved: (runId: number, date: string | null) => void
}) {
  const savedDate = run.plannedPaymentDate?.slice(0, 10) ?? ''
  const [date, setDate] = useState(savedDate)
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const periodStart = `${run.payPeriod}-01`
  const dateInvalid = !!date && date < periodStart

  useEffect(() => { setDate(savedDate) }, [savedDate])

  const save = async () => {
    if (!editable || busy || pending.current || dateInvalid || date === savedDate) return
    const requestedDate = date || null
    pending.current = true
    setSaving(true); setFeedback(null)
    try {
      const result = await savePlannedPayRunDate(run.id, requestedDate)
      if (!result.ok || !result.data || result.data.plannedPaymentDate !== requestedDate) {
        setFeedback({ message: result.error || 'The planned date could not be confirmed. Refresh the payroll before retrying.', error: true })
        return
      }
      onSaved(run.id, requestedDate)
      setFeedback({ message: requestedDate ? 'Planned payment date saved.' : 'Planned payment date cleared.' })
    } catch {
      setFeedback({ message: 'The planned date could not be confirmed. Refresh the payroll before retrying.', error: true })
    } finally { pending.current = false; setSaving(false) }
  }

  return <section className="regular-payroll-payment-plan" aria-label="Planned payment date">
    <CalendarOutlined aria-hidden="true" className="regular-payroll-payment-plan-icon" />
    {editable ? <>
      <label>Planned payment date <small>Optional</small>
        <input aria-label="Planned payment date" type="date" min={periodStart} value={date} disabled={busy || saving} aria-invalid={dateInvalid || undefined}
          onChange={event => { setDate(event.target.value); setFeedback(null) }} />
      </label>
      {date && <Button size="small" type="text" disabled={busy || saving} onClick={() => { setDate(''); setFeedback(null) }}>Clear</Button>}
      <Button size="small" type="default" disabled={busy || saving || dateInvalid || date === savedDate} loading={saving} onClick={() => void save()}>Save plan</Button>
      {dateInvalid && <span className="regular-payroll-payment-plan-error" role="alert">Choose a date on or after the start of this pay period.</span>}
      {feedback && <span className={feedback.error ? 'regular-payroll-payment-plan-error' : undefined} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</span>}
    </> : <><strong>Planned payment date</strong><span>{savedDate ? new Date(`${savedDate}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not scheduled'}</span></>}
  </section>
}
