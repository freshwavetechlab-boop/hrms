import { useState } from 'react'
import { Alert, Button, Input, Modal, Space, Tag } from 'antd'
import { SaveOutlined } from '@ant-design/icons'
import type { EmployeeMonthlyAttendance, SalarySplitPeriod, SalarySplitView } from '../types/payroll'
import { saveSalarySplit } from '../services/monthlyLocationSplitService'
import './MonthlySalarySplitModal.css'

const duration = (r: SalarySplitPeriod) => (Date.parse(r.end) - Date.parse(r.start)) / 86400000 + 1
const date = (value: string) => new Date(value).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
})

export default function MonthlySalarySplitModal({ clientId, employee, split, payrollDays, allowBeforeJoiningDate, onCancel, onSaved }: {
  clientId: number; employee: EmployeeMonthlyAttendance; split: SalarySplitView; payrollDays: number
  allowBeforeJoiningDate: boolean; onCancel: () => void; onSaved: (total: number | null) => Promise<void>
}) {
  const { employeeCode, employeeName, employeeId, month, payableDays, presentDays } = employee
  const expected = presentDays == null ? null : payableDays
  const known = !split.needsReview && (split.saved || split.automatic)
  const full = split.rows.reduce((sum, row) => sum + duration(row), 0)
  const [days, setDays] = useState(() => split.rows.map(row => known ? String(row.payableDays)
    : !split.automatic && expected === full ? String(duration(row)) : ''))
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState('')
  const total = Math.round(days.reduce((sum, day) => sum + (Number(day) || 0), 0) * 100) / 100
  const invalid = days.map((d, i) => !/^\d+(\.\d{1,2})?$/.test(d)
    || (!employee.allowPayableAbovePayrollDays && Number(d) > duration(split.rows[i])))
  const limit = expected ?? payrollDays
  const valid = !invalid.some(Boolean) && total > 0 && (expected == null ? total <= limit : total === expected)
  const submit = async () => {
    if (saving || split.automatic || (!valid && !clearing)) return
    setSaving(true)
    setError('')
    try {
      const result = await saveSalarySplit({ clientId, employeeId, month, payrollDays, allowBeforeJoiningDate,
        revision: split.revision, expectedPayable: expected,
        rows: clearing ? [] : split.rows.map((r, i) => ({ ...r, payableDays: Number(days[i]) })) })
      if (!result.ok || !result.data?.saved) { setError(result.error || 'Could not save Salary Split.'); return }
      await onSaved(clearing ? null : total)
    } catch { setError('Refresh Monthly Attendance to check the saved split before retrying.') }
    finally { setSaving(false) }
  }
  return <Modal open centered width={550} title="Salary Split" onCancel={saving ? undefined : onCancel}
    maskClosable={false} closable={!saving} keyboard={!saving} bodyStyle={{ maxHeight: '60dvh', overflowY: 'auto' }}
    footer={<Space wrap>
      {split.saved && !clearing && <Button danger disabled={saving} onClick={() => setClearing(true)}>Clear split</Button>}
      <Button disabled={saving} onClick={clearing ? () => setClearing(false) : onCancel}>{split.automatic ? 'Close' : 'Cancel'}</Button>
      {!split.automatic && <Button type="primary" danger={clearing} icon={<SaveOutlined />} loading={saving}
        disabled={!valid && !clearing} onClick={submit}>{clearing ? 'Confirm clear' : 'Save split'}</Button>}
    </Space>}>
    <div className="monthly-salary-split">
      <div><strong>{employeeName} · {employeeCode}</strong><div>{month} · {payrollDays} payroll days</div></div>
      {clearing ? <Alert type="warning" showIcon message="Remove the manual split? Monthly totals stay unchanged. Payroll will use the profile date ranges." />
        : <>
          {split.automatic && <Tag color="blue">Automatic · date-wise attendance</Tag>}
          {split.needsReview && <Alert type="warning" showIcon message={split.automatic
            ? 'Review the dated attendance and monthly total in the source calendar.'
            : 'The saved split no longer matches these profiles or days. Enter the correct allocation.'} />}
          {split.rows.map((r, i) => <div className="salary-period" key={r.profileId}>
            <div><strong>{date(r.start)} – {date(r.end)}</strong><div>Profile {i + 1} · {duration(r)} calendar days</div></div>
            <label>Payable days<Input aria-label={'Profile ' + (i + 1) + ' payable days'} inputMode="decimal"
              value={days[i]} disabled={saving || split.automatic} placeholder="Days" status={invalid[i] && days[i] ? 'error' : undefined}
              onChange={e => { const value = e.target.value; setDays(prev => prev.map((d, j) => i === j ? value : d)); setError('') }} /></label>
          </div>)}
          {(!split.automatic || known) && <strong aria-live="polite">Total · {total} of {limit} days</strong>}
          {!split.automatic && <div>{expected == null
            ? 'Saving sets Present and Payable to the total above. Enter attendance first if they differ.'
            : 'Allocate all ' + expected + ' payable days. Present days and location splits stay unchanged.'}</div>}
        </>}
      {error && <Alert type="error" showIcon message={error} />}
    </div>
  </Modal>
}
