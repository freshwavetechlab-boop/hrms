import type { Component } from '../types/payroll'
import { evaluatePayrollFormula } from './payrollFormula'

export const salaryComponentCategories = ['Earning', 'Deduction', 'Reimbursement', 'Benefit', 'Correction'] as const
const defaultComponentRoles: Record<string, string> = {
  Deduction: 'Regular Deduction', Reimbursement: 'Reimbursement', Benefit: 'Employer Benefit', Correction: 'Arrear / Correction',
}
export const newSalaryComponentClassification = (category: string) => ({
  category, componentRole: defaultComponentRoles[category] || 'Regular Earning',
  statutoryType: 'None', taxable: category === 'Earning', proRata: category === 'Earning',
})

export const calculationChoices = [
  { value: 'Fixed Amount', label: 'Monthly amount' },
  { value: 'Daily Rate', label: 'Daily rate x payable days' },
  { value: 'Formula', label: 'Formula' },
  { value: 'Manual / Variable', label: 'Payroll input / adjustment' },
  { value: 'Residual / Balancing', label: 'Remaining balance' },
  { value: 'Slab Based', label: 'Slab-based' }
]
export const employeeStatutoryTypes = ['TDS', 'Professional Tax', 'PF Employee', 'VPF', 'ESI Employee', 'LWF Employee', 'NPS Employee']
export const employerStatutoryTypes = ['PF Employer', 'EPS', 'ESI Employer', 'LWF Employer', 'NPS Employer', 'Workmen Compensation']
export function isEsicComponent({ code, category, statutoryType }: Pick<Component, 'code' | 'category' | 'statutoryType'>) {
  const legacy = !statutoryType || statutoryType === 'None'
  return category === 'Deduction' && (statutoryType === 'ESI Employee' || legacy && ['ESI', 'ESIC', 'ESI_EE', 'ESIC_EE'].includes(code.toUpperCase()))
    || category === 'Benefit' && (statutoryType === 'ESI Employer' || legacy && ['ESI_ER', 'ESIC_ER'].includes(code.toUpperCase()))
}
export const formulaValues = ['CTC', 'MONTHLY_CTC', 'ANNUAL_CTC', 'GROSS', 'GROSS_EARNED', 'PAYROLL_DAYS', 'TOTAL_DAYS', 'WORKING_DAYS', 'PAYABLE_DAYS', 'PRESENT_DAYS', 'LOP_DAYS', 'OT_HOURS', 'SHIFT_HOURS', 'WAGE_RATE', 'PF_INCLUDED', 'PF_MONTHLY_CEILING', 'DOB_MONTH', 'PAYROLL_MONTH', 'BIRTHDAY_MONTH_ELIGIBLE', 'EARNINGS_BEFORE_THIS', 'EARNED_EARNINGS_BEFORE_THIS', 'MONTHLY_EARNINGS_BEFORE_THIS', 'FIXED_EARNINGS_BEFORE_THIS', 'FIXED_EARNINGS']
export const calculationKind = (value: string) => value.startsWith('Percentage of ') ? 'Formula' : value === 'Balancing Amount' ? 'Residual / Balancing' : ['Manual Entry', 'Manual Override'].includes(value) ? 'Manual / Variable' : value
export function displayFormula(row: Component) {
  if (row.formula?.trim()) return row.formula
  if (row.calculationType === 'Percentage of CTC') return `CTC * ${row.value || 0}%`
  if (row.calculationType === 'Percentage of Component') return `${row.baseComponent || 'BASIC'} * ${row.value || 0}%`
  return row.formula || ''
}

export function validateSalaryComponent(row: Component, components: Component[], original?: Component): string[] {
  const errors: string[] = []
  const kind = calculationKind(row.calculationType)
  const unchanged = (keys: (keyof Component)[]) => !!original && keys.every(key => row[key] === original[key])
  if (original && (original.calculationType === 'Daily Rate') !== (row.calculationType === 'Daily Rate')) errors.push('Create a separate component to change between monthly and daily rates. Existing employee amounts must not be reinterpreted.')
  if (!row.name.trim()) errors.push('Enter a component name.')
  if (row.name.length > 160) errors.push('Use up to 160 characters for the component name.')
  if (row.code.length > 80) errors.push('Use up to 80 characters for the component code.')
  if (!unchanged(['code'])) {
    if (!/^[A-Z][A-Z0-9_]*$/i.test(row.code)) errors.push('Code must start with a letter and contain only letters, numbers or underscores.')
    if (formulaValues.includes(row.code.toUpperCase()) || ['MIN', 'MAX', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'SUM'].includes(row.code.toUpperCase()) || /_(MONTHLY|EARNED)$/i.test(row.code)) errors.push('This code is reserved for calculation values. Choose another code.')
    if (components.some(item => item.id !== row.id && item.code.toUpperCase() === row.code.toUpperCase())) errors.push('Another component already uses this code.')
  }
  if (!unchanged(['calculationType', 'value', 'formula', 'baseComponent', 'code'])) {
    if (['Fixed Amount', 'Daily Rate'].includes(kind) && (!row.value.trim() || !Number.isFinite(Number(row.value)) || Number(row.value) < 0)) errors.push('Enter a valid non-negative amount or rate.')
    if (kind === 'Daily Rate' && (row.category !== 'Earning' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(row.value.trim()) || Number(row.value) <= 0)) errors.push('Daily rate is available for earnings and must be a positive number, such as 700 or 700.50.')
    if (kind === 'Formula') {
      const source = displayFormula(row)
      const tokens: string[] = source.toUpperCase().match(/\b[A-Z_][A-Z0-9_]*\b/g) || []
      const self = row.code.toUpperCase()
      if (tokens.some(token => [self, `${self}_MONTHLY`, `${self}_EARNED`].includes(token))) errors.push('A formula cannot refer to itself.')
      const values: Record<string, number> = Object.fromEntries(formulaValues.map(token => [token, 30]))
      for (const item of components.filter(item => item.active && item.id !== row.id))
        for (const token of [item.code, `${item.code}_MONTHLY`, `${item.code}_EARNED`]) values[token.toUpperCase()] = 1000
      for (const token of tokens.filter(value => /^(SKILL|DESIGNATION|EMPLOYEE_TYPE)_IS_/.test(value))) values[token] ??= 1
      try {
        Object.assign(values, { DOB_MONTH: 0, PAYROLL_MONTH: 11, PF_INCLUDED: 1, PF_MONTHLY_CEILING: 1 })
        evaluatePayrollFormula(source, { ...values, BIRTHDAY_MONTH_ELIGIBLE: 0 })
        if (tokens.includes('PF_INCLUDED')) evaluatePayrollFormula(source, { ...values, PF_INCLUDED: 0, BIRTHDAY_MONTH_ELIGIBLE: 0 })
        if (tokens.includes('DOB_MONTH') || tokens.includes('PAYROLL_MONTH')) {
          evaluatePayrollFormula(source, { ...values, DOB_MONTH: 11, BIRTHDAY_MONTH_ELIGIBLE: 1 })
          evaluatePayrollFormula(source, { ...values, DOB_MONTH: 1, PAYROLL_MONTH: 12, BIRTHDAY_MONTH_ELIGIBLE: 0 })
        }
        if (tokens.includes('BIRTHDAY_MONTH_ELIGIBLE')) evaluatePayrollFormula(source, { ...values, BIRTHDAY_MONTH_ELIGIBLE: 1 })
      } catch (error) { errors.push(error instanceof Error ? error.message : 'Invalid formula.') }
    }
    if (kind === 'Slab Based') {
      const slabs = (row.formula || row.value).split(';').filter(Boolean)
      let previousTo = -1
      if (!slabs.length) errors.push('Add at least one slab.')
      for (const slab of slabs) {
        const match = slab.trim().match(/^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?)|(\+))\s*:\s*(\d+(?:\.\d+)?)$/)
        if (!match) { errors.push('A slab is invalid. Use numeric ranges and amounts.'); break }
        const from = Number(match[1]), to = match[3] ? Infinity : Number(match[2])
        if (to < from || from <= previousTo) { errors.push('Slabs must be ordered and must not overlap.'); break }
        previousTo = to
      }
    }
    if (kind === 'Residual / Balancing' && !['GROSS', 'CTC'].includes(row.baseComponent || 'CTC') && !components.some(item => item.active && item.id !== row.id && item.code === row.baseComponent)) errors.push('Select a valid balance target.')
  }
  if (!unchanged(['componentRole', 'statutoryType'])) {
    const allowed = row.category === 'Benefit' ? employerStatutoryTypes : employeeStatutoryTypes
    if (['Statutory Deduction', 'Employer Contribution'].includes(row.componentRole) && !allowed.includes(row.statutoryType)) errors.push('Select the statutory type matching this category.')
  }
  return [...new Set(errors)]
}

export function componentChangeImpact(original: Component | undefined, next: Component) {
  if (!original) return false
  return (['category', 'componentRole', 'statutoryType', 'calculationType', 'value', 'formula', 'baseComponent', 'taxable', 'proRata', 'active', 'priority', 'payType'] as const).some(key => original[key] !== next[key])
}
