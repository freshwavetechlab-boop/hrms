import { Checkbox } from 'antd'
import type { EmployeePfApplicabilityChange } from '../types/payroll'
import { safeJsonObject } from '../shared/json'

type Props = {
  personalJson: string
  change?: EmployeePfApplicabilityChange
  onChange: (change: EmployeePfApplicabilityChange) => void
}

export default function EmployeePfApplicability({ personalJson, change, onChange }: Props) {
  const { pfApplicabilityHistory: history } = safeJsonObject<{ pfApplicabilityHistory: EmployeePfApplicabilityChange[] }>(personalJson, { pfApplicabilityHistory: [] })
  const saved = Array.isArray(history) ? history.at(-1) : undefined
  const applicable = change?.applicable ?? saved?.applicable ?? true

  return <>
    <div><Checkbox checked={applicable} onChange={event => {
      const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
      onChange({ applicable: event.target.checked, effectiveMonth: change?.effectiveMonth || month })
    }}>PF Applicable</Checkbox>
      {!change && saved && <div>Effective from {saved.effectiveMonth}</div>}
    </div>
    {change && <>
      <label>PF effective payroll month<input type="month" value={change.effectiveMonth}
        onChange={event => onChange({ ...change, effectiveMonth: event.target.value })} /></label>
      {!applicable && <>
        <label>Joining PF wages<input type="number" min="0" step="0.01" value={change.joiningPfWages ?? ''}
          onChange={event => onChange({ ...change, joiningPfWages: event.target.value === '' ? null : Number(event.target.value) })} /></label>
        <Checkbox checked={change.verifiedNonMember ?? false}
          onChange={event => onChange({ ...change, verifiedNonMember: event.target.checked })}>
          Verified no EPF membership or voluntary enrolment
        </Checkbox>
      </>}
    </>}
  </>
}
