import { Checkbox } from 'antd'
import type { EmployeePfApplicabilityChange } from '../types/payroll'
import { safeJsonObject } from '../shared/json'

type Props = {
  personalJson: string
  change?: EmployeePfApplicabilityChange
  onChange: (change: EmployeePfApplicabilityChange | undefined) => void
  disabled?: boolean
  label?: string
}

export function readEmployeePfApplicability(personalJson: string) {
  const { pfApplicable, pfApplicabilityHistory } = safeJsonObject<{
    pfApplicable?: boolean; pfApplicabilityHistory?: (EmployeePfApplicabilityChange & { verifiedNonMember?: boolean; joiningPfWages?: number })[]
  }>(personalJson, {})
  const latest = Array.isArray(pfApplicabilityHistory) ? pfApplicabilityHistory.at(-1) : undefined
  return { saved: typeof pfApplicable === 'boolean' ? pfApplicable : latest?.applicable !== false,
    verifiedNonMember: latest?.verifiedNonMember === true, joiningPfWages: latest?.joiningPfWages }
}

export default function EmployeePfApplicability({ personalJson, change, onChange, disabled, label = 'Include PF' }: Props) {
  const { saved } = readEmployeePfApplicability(personalJson)
  return <Checkbox aria-label={label} disabled={disabled} checked={change?.applicable ?? saved} onChange={event => {
    const applicable = event.target.checked
    onChange(applicable === saved ? undefined : { applicable })
  }}>Include</Checkbox>
}
