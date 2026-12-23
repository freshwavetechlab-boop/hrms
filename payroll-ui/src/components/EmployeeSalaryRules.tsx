import { useState } from 'react'
import { Alert, Button, Select, Tag } from 'antd'
import type { Component, StructureLine } from '../types/payroll'
import type { PayrollValue } from '../services/payrollCalculationService'
import { employeeRuleBranch, employeeRuleTokens, withEmployeeRule } from '../utils/employeeSalaryRules'
import { salaryCalculationKind } from '../utils/salaryTemplateInput'
import { nonNegativeSalaryAmount, validateSalaryTemplateFormula } from '../utils/salaryTemplateFormulaValidation'
import { locationRuleKnownTokens, locationTemplateFormula } from '../utils/locationSalaryRules'
import SalaryFormulaInput from './SalaryFormulaInput'

type Props = {
  dimension: 'Category' | 'Designation' | 'Employee Type'
  lines: StructureLine[]
  components: Component[]
  catalogue: PayrollValue[]
  editable: boolean
  onApply: (componentId: string, formula: string) => void
}

export default function EmployeeSalaryRules({ dimension, lines, components, catalogue, editable, onApply }: Props) {
  const [id, setId] = useState<string>()
  const [token, setToken] = useState<string>()
  const [draft, setDraft] = useState<string>()
  const prefix = { Category: 'SKILL_IS_', Designation: 'DESIGNATION_IS_', 'Employee Type': 'EMPLOYEE_TYPE_IS_' }[dimension]
  const source = dimension === 'Category' ? 'Employee category' : dimension
  const options = catalogue.filter(item => item.source === source).map(item => ({ value: item.token, label: item.meaning }))
  const label = (key: string) => options.find(item => item.value === key)?.label ?? key
  const rows = lines.flatMap(line => {
    const component = components.find(item => String(item.id) === String(line.componentId))
    if (!component) return []
    const formula = locationTemplateFormula(component, line)
    const kind = salaryCalculationKind(line.calculationType || component.calculationType)
    const policyPf = ['PF Employee', 'PF Employer'].includes(component.statutoryType || '')
    const canEdit = !policyPf && (kind === 'Formula' || kind === 'Fixed Amount')
    const flags = employeeRuleTokens(formula).filter(flag => flag.startsWith(prefix))
    return [{ component, id: String(component.id), formula, flags, canEdit }]
  })
  const configured = rows.filter(row => row.flags.length)
  const selected = rows.find(row => row.id === id)
  const existing = !!token && selected?.flags.includes(token)
  const branch = selected && token ? employeeRuleBranch(selected.formula, token) : undefined
  const advanced = existing && !branch
  const original = branch?.value ?? (advanced && selected ? selected.formula : '')
  const amount = draft ?? original
  const next = selected && token && amount.trim() ? withEmployeeRule(selected.formula, token, amount) : ''
  const known = locationRuleKnownTokens(catalogue.map(value => value.token), selected?.component)
  const problems = next ? validateSalaryTemplateFormula(next, known, { nonNegative: nonNegativeSalaryAmount(selected?.component) }) : []
  const choose = (key?: string) => { setToken(key); setDraft(undefined) }
  const apply = (formula: string) => {
    if (!selected?.canEdit || !editable || !formula) return
    onApply(selected.id, formula)
    setDraft(undefined)
  }
  return <section className="employee-salary-rules" aria-label={dimension + ' rules'}>
    <div className="location-salary-selectors">
      <label className="location-salary-column-picker"><span>Salary component</span>
        <Select aria-label="Salary component" showSearch optionFilterProp="label" placeholder="Choose component" value={id}
          options={rows.filter(row => row.canEdit).map(row => ({ value: row.id, label: row.component.name + ' · ' + row.component.code }))}
          onChange={value => { setId(value); choose() }} />
      </label>
      <label className="location-salary-column-picker"><span>{source}</span>
        <Select aria-label={source} showSearch optionFilterProp="label" placeholder={'Choose ' + source.toLowerCase()} value={token}
          options={options} onChange={choose} notFoundContent={'No ' + source.toLowerCase() + ' found for this client'} />
      </label>
    </div>
    {selected && <div className="employee-rule-edit">
      <span>{advanced ? 'Full template formula' : 'Amount or formula'}</span>
      <SalaryFormulaInput value={amount} onChange={setDraft} label={source + ' formula'} placeholder="Enter amount or formula"
        values={catalogue} includedComponentIds={rows.map(row => row.id)} excludeComponentId={id}
        disabled={!editable || !token} reviewTokens={known} nonNegative={nonNegativeSalaryAmount(selected.component)} />
      <code>{next || selected.formula}</code>
      {problems.length > 0 && <Alert type="error" message={problems[0]} />}
      <div>
        {branch && <Button danger disabled={!editable} onClick={() => { apply(branch.remove()); choose() }}>Remove rule</Button>}
        <Button type="primary" disabled={!editable || !next || problems.length > 0 || amount === original} onClick={() => apply(next)}>
          {existing ? 'Update rule' : 'Add rule'}
        </Button>
      </div>
    </div>}
    <p>New rules run first. Other employees keep the previous formula. Close this panel and select <strong>Save template</strong> to save changes.</p>
    <strong>{dimension} rules in this template · {configured.length} component{configured.length === 1 ? '' : 's'}</strong>
    {configured.map(row => <article className="employee-rule-row" key={row.id}>
      <div><strong>{row.component.name}</strong><small>{row.component.code}</small></div>
      <div>
        {row.flags.map(flag => row.canEdit
          ? <Button key={flag} size="small" type={row.id === id && flag === token ? 'primary' : 'default'} onClick={() => { setId(row.id); choose(flag) }}>{label(flag)}</Button>
          : <Tag key={flag}>{label(flag)}</Tag>)}
        <code>{row.formula}</code>
        {!row.canEdit && <small>Review this calculation in the salary template.</small>}
      </div>
    </article>)}
  </section>
}
