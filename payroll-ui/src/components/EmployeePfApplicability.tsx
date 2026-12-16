import { Checkbox, Space } from 'antd'
import type { EmployeePfApplicabilityChange } from '../types/payroll'
import { safeJsonObject } from '../shared/json'

type Props = {
  personalJson: string
  change?: EmployeePfApplicabilityChange
  onChange: (change: EmployeePfApplicabilityChange | undefined) => void
}

export default function EmployeePfApplicability({ personalJson, change, onChange }: Props) {
  const { pfApplicabilityHistory: history } = safeJsonObject<{ pfApplicabilityHistory: EmployeePfApplicabilityChange[] }>(personalJson, { pfApplicabilityHistory: [] })
  const entries = Array.isArray(history) ? history : []
  const saved = entries.at(-1)
  const savedApplicable = saved?.applicable ?? true
  const applicable = change?.applicable ?? savedApplicable

  const changeApplicable = (next: boolean) => {
    if (next === savedApplicable) { onChange(undefined); return }
    const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
    const effectiveMonth = saved?.effectiveMonth && saved.effectiveMonth > month ? saved.effectiveMonth : month
    const previousExclusion = [...entries].reverse().find(entry => entry.verifiedNonMember && entry.joiningPfWages != null)
    onChange(next ? { applicable: true, effectiveMonth }
      : { applicable: false, effectiveMonth, verifiedNonMember: true, joiningPfWages: previousExclusion?.joiningPfWages })
  }

  return <Space direction="vertical" size="small">
    <Checkbox checked={applicable} onChange={event => changeApplicable(event.target.checked)}>PF Applicable</Checkbox>
    {!change && saved && <small>Effective from {saved.effectiveMonth}</small>}
    {change && !applicable && <>
      <label>Monthly PF wages at joining <input type="number" min="0.01" step="0.01" required value={change.joiningPfWages ?? ''}
        onChange={event => onChange({ ...change, joiningPfWages: event.target.value === '' ? null : event.target.valueAsNumber })} /></label>
      <small>Saving confirms you verified that the employee has no existing EPF membership and did not opt in.</small>
    </>}
    {change && <details>
      <summary>Effective month · {change.effectiveMonth || 'Choose month'}</summary>
      <label>PF effective payroll month <input type="month" value={change.effectiveMonth}
        onChange={event => onChange({ ...change, effectiveMonth: event.target.value })} /></label>
    </details>}
  </Space>
}
