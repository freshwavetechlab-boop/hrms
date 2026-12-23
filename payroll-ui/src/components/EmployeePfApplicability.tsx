import { Checkbox, Switch } from 'antd'
import type { Component, EmployeePfApplicabilityChange, EmployeePfCappingChange } from '../types/payroll'
import { safeJsonObject } from '../shared/json'

type Props = {
  personalJson: string
  change?: EmployeePfApplicabilityChange
  onChange: (change: EmployeePfApplicabilityChange | undefined) => void
  disabled?: boolean
  label?: string
}

export function isPfDeduction(component: Pick<Component, 'statutoryType' | 'code'>) {
  return component.statutoryType === 'PF Employee' || ['PF', 'EPF'].includes(component.code.toUpperCase())
}

export function canChangeEmployeePf(inputs?: { name: string; value: number | null }[]) {
  const ceiling = inputs?.find(input => input.name === 'PF_MONTHLY_CEILING')?.value
  const wage = inputs?.find(input => input.name === 'PF_MONTHLY_WAGE')?.value
  return ceiling != null && wage != null && wage > ceiling
}

export function readEmployeeDeductions(personalJson: string) {
  return safeJsonObject<{ statutoryDeductions?: Record<string, boolean> }>(personalJson, {}).statutoryDeductions ?? {}
}

export function readEmployeePfApplicability(personalJson: string) {
  const { pfApplicable, pfApplicabilityHistory } = safeJsonObject<{
    pfApplicable?: boolean; pfApplicabilityHistory?: EmployeePfApplicabilityChange[]
  }>(personalJson, {})
  const latest = Array.isArray(pfApplicabilityHistory) ? pfApplicabilityHistory.at(-1) : undefined
  return { saved: typeof pfApplicable === 'boolean' ? pfApplicable : latest?.applicable !== false }
}

export function EmployeePfCapping({ personalJson, templateCap, change, onChange, disabled }: {
  personalJson: string
  templateCap: boolean
  change?: EmployeePfCappingChange
  onChange: (change?: EmployeePfCappingChange) => void
  disabled: boolean
}) {
  const { pfCappingEnabled } = safeJsonObject<{ pfCappingEnabled?: boolean }>(personalJson, {})
  const saved = typeof pfCappingEnabled === 'boolean' ? pfCappingEnabled : null
  const override = change ? change.enabled : saved
  return <div className="employee-pf-capping">
    <span>PF Capping</span>
    <Switch aria-label="PF Capping" checkedChildren="ON" unCheckedChildren="OFF" disabled={disabled}
      checked={override ?? templateCap} onChange={checked => {
        const enabled = checked === templateCap ? null : checked
        onChange(enabled === saved ? undefined : { enabled })
      }} />
    <small>{override === null ? 'Follow Template' : 'Employee'}</small>
  </div>
}

export default function EmployeePfApplicability({ personalJson, change, onChange, disabled, label = 'Include PF' }: Props) {
  const { saved } = readEmployeePfApplicability(personalJson)
  return <Checkbox aria-label={label} disabled={disabled} checked={change?.applicable ?? saved} onChange={event => {
    const applicable = event.target.checked
    onChange(applicable === saved ? undefined : { applicable })
  }}>Include</Checkbox>
}
