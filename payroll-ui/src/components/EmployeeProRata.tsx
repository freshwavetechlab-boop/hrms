import { Switch } from 'antd'
import type { Component, EmployeeProRataChange, StructureLine } from '../types/payroll'
import { supportsProRata } from '../utils/salaryTemplateInput'
import './EmployeeProRata.css'

type Props = {
  component: Component
  line?: StructureLine
  month: string
  override?: boolean
  disabled: boolean
  loading?: boolean
  onChange: (change: EmployeeProRataChange) => void
}

export function EmployeeProRata({ component, line, month, override, disabled, loading, onChange }: Props) {
  if (!line || !supportsProRata(component, line)) return null
  const setting = line.proRataOverride?.toLowerCase() ?? ''
  const inherited = ['true', 'yes'].includes(setting) || (!['false', 'no'].includes(setting) && component.proRata)
  const locked = disabled || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
  const change = (enabled: boolean | null) => onChange({ componentId: String(component.id), fromMonth: month, enabled })
  return <div className="employee-pro-rata">
    Pro rata
    <Switch size="small" aria-label={component.name + ' pro rata'} checkedChildren="ON" unCheckedChildren="OFF"
      title={'From ' + month + ' · ON scales pay by payable days. OFF pays once with positive payable days.'}
      checked={override ?? inherited} disabled={locked} loading={loading} onChange={checked => change(checked === inherited ? null : checked)} />
    {override == null ? <span>Template</span> : <button type="button" disabled={locked}
      aria-label={'Use template for ' + component.name + ' pro rata'} onClick={() => change(null)}>
      Use template ({inherited ? 'ON' : 'OFF'})
    </button>}
  </div>
}
