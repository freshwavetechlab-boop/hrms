import { isBirthdayAllowance, supportsProRata, templateMoneyDigits } from './salaryTemplateInput'
import { employeeSkillValues, usesPfInput, usesWageRate } from './employeeSkillFormula'
import type { Component, Structure } from '../types/payroll'
import { evaluatePayrollFormula, roundPayroll } from './payrollFormula'

export const money = (value: number | undefined) => `Rs ${(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const percent = (value: number | undefined) => value === undefined || value === null ? '-' : `${value > 0 ? '+' : ''}${value}%`
export type SalaryCalculationContext = { employeeProRata?: Record<string, boolean>; skillCategory?: string; wageRate?: number | null; designation?: string; employmentType?: string; payrollDays?: number; payableDays?: number; presentDays?: number; allowPayableAbovePayrollDays?: boolean; birthdayMonthEligible?: number | null; pfIncluded?: number; pfMonthlyCeiling?: number | null; dobMonth?: number | null; payrollMonth?: number | null; birthdayAllowanceIncluded?: boolean }
export type SalaryCalculationRow = { line: Structure['lines'][number]; component: Component; monthly: number; annual: number; earned?: number; source?: string; calculationType?: string; proRata?: boolean; error?: string; dailyRate?: number; units?: number; pfBased?: boolean; categoryBased?: boolean; birthdayBased?: boolean }
export type SalaryTotals = { gross: number; deductions: number; net: number; employerCost: number }

const numberFrom = (value: string | number | undefined) => {
  const text = String(value ?? '').replace(/,/g, '').trim()
  return Number(text) || Number.parseFloat(text) || 0
}

const hasFormulaSyntax = (value: string) => /[-+*/()%A-Z_]/i.test(value)
const sourceFor = (line: Structure['lines'][number], component: Component) => {
  const source = [line.formula, line.value, component.formula, component.value].find(value => value?.trim())?.trim() || ''
  const type = line.calculationType || component.calculationType
  if (/^\d+(\.\d+)?\s*%?$/.test(source.trim())) {
    const rate = source.trim().replace(/%$/, '').trim()
    if (type === 'Percentage of CTC') return `CTC * ${rate}%`
    if (type === 'Percentage of Component') return `${line.baseComponent || component.baseComponent || 'BASIC'} * ${rate}%`
  }
  return source
}
// Editors use the same effective expression as the salary calculation, including
// older percentage lines whose saved value contains only the rate.
export const salaryTemplateLineFormula = sourceFor
const lineCalculationType = (line: Structure['lines'][number], component: Component) => line.calculationType || component.calculationType
const isSummaryCode = (code: string) => ['GROSS_EARNED', 'NET_PAY', 'EMPLOYER_COST'].includes(code.toUpperCase())
const normalizeCalculationType = (value: string) =>
  value === 'Daily Rate' ? 'Daily Rate' :
  value === 'Percentage of CTC' || value === 'Percentage of Component' || value === 'Formula' ? 'Formula' :
  value === 'Balancing Amount' || value === 'Residual / Balancing' ? 'Residual / Balancing' :
  value === 'Manual Entry' || value === 'Manual Override' || value === 'Manual / Variable' ? 'Manual / Variable' :
  value === 'Slab Based' ? 'Slab Based' : 'Fixed Amount'
// Employee-specific overrides are valid for fixed, formula, percentage, slab
// and balancing components. Only calculated summary rows must stay derived.
export const canOverrideSalaryComponent = (component: Component) => !isSummaryCode(component.code)
export const hasDailyRateComponents = (components: Component[], structure?: Structure) => !!structure?.lines.some(line => components.some(component => String(component.id) === String(line.componentId) && component.calculationType === 'Daily Rate'))

function slabValue(source: string, baseAmount: number) {
  for (const slab of source.split(';')) {
    const [range, value] = slab.split(':')
    if (!range || value === undefined) continue
    const amount = numberFrom(value)
    if (range.includes('+') && baseAmount >= numberFrom(range)) return amount
    const [from, to] = range.split('-').map(numberFrom)
    if (baseAmount >= from && baseAmount <= to) return amount
  }
  return 0
}

const grossNeeded = 'Calculating final gross earnings.'

export function calculateSalaryDetails(ctc: number, components: Component[], salaryStructure?: Structure, overrides: Record<string, string | number> = {}, context: SalaryCalculationContext = {}): SalaryCalculationRow[] {
  const calculate = (gross?: number, precision = 2) => salaryAtGross(ctc, components, salaryStructure, overrides, context, gross, precision)
  const initial = calculate()
  if (!initial.some(row => row.error === grossNeeded)) return initial

  const independentGross = roundPayroll(calculateSalaryTotals(initial, 'earned').gross)
  if (Number.isFinite(independentGross)) {
    const final = calculate(independentGross)
    if (roundPayroll(calculateSalaryTotals(final, 'earned').gross) === independentGross) return final
  }
  const reconcile = (start: number, precision = 2) => {
    let guess = start
    for (let attempt = 0; attempt < 128; attempt++) {
      const rows = calculate(guess, precision)
      const gross = roundPayroll(calculateSalaryTotals(rows, 'earned').gross, precision)
      if (!Number.isFinite(gross)) return { rows, gross }
      if (gross === guess) return { rows, gross }
      guess = gross
    }
  }
  const lower = reconcile(0.01)
  if (lower && !Number.isFinite(lower.gross)) return lower.rows
  const upper = lower && reconcile(Math.max(100000, lower.gross * 2 + 1))
  if (upper && !Number.isFinite(upper.gross)) return upper.rows
  if (lower && upper && lower.gross === upper.gross) return lower.rows
  if (lower && upper) {
    const low = reconcile(lower.gross, 6), high = reconcile(upper.gross, 6)
    const min = Math.min(lower.gross, upper.gross), max = Math.max(lower.gross, upper.gross)
    const target = low && roundPayroll(low.gross)
    if (target !== undefined && high && target >= min && target <= max && target === roundPayroll(high.gross)) {
      const final = reconcile(target)
      if (final && final.gross >= min && final.gross <= max) return final.rows
    }
  }
  return initial.map(row => row.error === grossNeeded ? { ...row, error: 'GROSS depends on its own earnings. Define an independent earnings amount or salary target.' } : row)
}

function salaryAtGross(ctc: number, components: Component[], salaryStructure: Structure | undefined, overrides: Record<string, string | number>, context: SalaryCalculationContext, gross?: number, precision = 2): SalaryCalculationRow[] {
  const monthlyCtc = roundPayroll(ctc / 12)
  const values: Record<string, string> = {}
  const earnedValues: Record<string, string> = {}
  const payrollDays = Number(context.payrollDays ?? 30)
  const payableDays = Math.max(0, Number(context.payableDays ?? payrollDays))
  const presentDays = Math.max(0, Number(context.presentDays ?? Math.min(payableDays, payrollDays)))
  const componentById = new Map(components.map(component => [String(component.id), component]))
  const structureLines = salaryStructure?.lines ?? []
  for (const line of structureLines) {
    const component = componentById.get(String(line.componentId))
    if (component?.category === 'Benefit' && isBirthdayAllowance(component, line))
      componentById.set(String(line.componentId), { ...component, category: 'Earning' })
  }
  const candidates = structureLines.map((line, index) => ({ line, index, component: componentById.get(String(line.componentId)) })).filter((item): item is { line: Structure['lines'][number]; index: number; component: Component } => !!item.component?.active).sort((a, b) => (Number(a.component.priority) || 999) - (Number(b.component.priority) || 999) || a.index - b.index)
  const ordered: typeof candidates = []
  const visited = new Set<string>(), visiting = new Set<string>(), orderErrors = new Map<string, string>()
  const visit = (item: typeof candidates[number]) => {
    const id = String(item.component.id)
    if (visited.has(id)) return
    if (visiting.has(id)) { orderErrors.set(id, `Circular salary formula dependency: ${item.component.code}.`); return }
    visiting.add(id)
    if (normalizeCalculationType(lineCalculationType(item.line, item.component)) === 'Formula') {
      for (const token of (sourceFor(item.line, item.component) || '').toUpperCase().match(/\b[A-Z_][A-Z0-9_]*\b/g) || []) {
        if (['GROSS', 'GROSS_EARNED', 'CTC', 'MONTHLY_CTC', 'ANNUAL_CTC'].includes(token)) continue
        const code = token.replace(/_(MONTHLY|EARNED)$/, '')
        const dependency = candidates.find(row => row.component.code.toUpperCase() === token || String(row.component.id) === token)
          || candidates.find(row => row.component.code.toUpperCase() === code || String(row.component.id) === code)
        if (dependency) visit(dependency)
      }
    }
    visiting.delete(id); visited.add(id); ordered.push(item)
  }
  candidates.forEach(visit)
  const evaluate = (text: string, byCode: Record<string, number>) => {
    if (/\bOT_HOURS\b/i.test(text)) return 0
    if (gross === undefined && /\bGROSS\b/i.test(text)) throw Error(grossNeeded)
    return evaluatePayrollFormula(text, { ...employeeSkillValues(text, context.skillCategory, byCode, context.designation, context.employmentType), ...byCode,
      ...(context.wageRate != null ? { WAGE_RATE: context.wageRate } : {}),
      PF_INCLUDED: context.pfIncluded ?? 1,
      ...(context.pfMonthlyCeiling != null ? { PF_MONTHLY_CEILING: context.pfMonthlyCeiling } : {}),
      DOB_MONTH: context.dobMonth ?? 0, PAYROLL_MONTH: context.payrollMonth ?? 0,
      BIRTHDAY_MONTH_ELIGIBLE: context.birthdayAllowanceIncluded !== false && context.birthdayMonthEligible === 1 ? 1 : 0,
      SHIFT_HOURS: 0, CTC: monthlyCtc, MONTHLY_CTC: monthlyCtc, ANNUAL_CTC: monthlyCtc * 12, PAYROLL_DAYS: payrollDays, TOTAL_DAYS: payrollDays, WORKING_DAYS: payrollDays, PAYABLE_DAYS: payableDays, PRESENT_DAYS: presentDays, LOP_DAYS: Math.max(0, payrollDays - payableDays) })
  }
  const rows: SalaryCalculationRow[] = []
  const pfCodes = new Set(['PF_INCLUDED', 'PF_MONTHLY_CEILING'])
  const categoryCodes = new Set<string>()
  const birthdayCodes = new Set(['BIRTHDAY_MONTH_ELIGIBLE', 'DOB_MONTH', 'PAYROLL_MONTH'])
  for (const { line, component } of ordered) {
    const byCode = Object.entries(values).reduce<Record<string, number>>((acc, [id, value]) => {
      const code = componentById.get(id)?.code.toUpperCase() ?? id.toUpperCase()
      const amount = Number(value)
      const earnedAmount = Number(earnedValues[id] ?? value)
      acc[code] = amount
      acc[`${code}_MONTHLY`] = amount
      acc[`${code}_EARNED`] = earnedAmount
      return acc
    }, {})
    const earnings = rows.filter(row => ['Earning', 'Reimbursement'].includes(row.component.category))
    if (gross !== undefined) byCode.GROSS = gross
    byCode.MONTHLY_CTC = monthlyCtc
    byCode.CTC = monthlyCtc
    byCode.EARNINGS_BEFORE_THIS = earnings.reduce((sum, row) => sum + row.monthly, 0)
    byCode.FIXED_EARNINGS_BEFORE_THIS = earnings.filter(row => row.component.payType === 'Fixed Pay').reduce((sum, row) => sum + row.monthly, 0)
    byCode.FIXED_EARNINGS = byCode.FIXED_EARNINGS_BEFORE_THIS
    byCode.GROSS_EARNED = earnings.reduce((sum, row) => sum + (row.earned ?? row.monthly), 0)
    byCode.EARNED_EARNINGS_BEFORE_THIS = byCode.GROSS_EARNED
    byCode.MONTHLY_EARNINGS_BEFORE_THIS = byCode.EARNINGS_BEFORE_THIS
    const source = sourceFor(line, component)
    const digits = precision > 2 ? undefined : templateMoneyDigits(line, component)
    const postAmount = (value: number) => roundPayroll(value, digits ?? precision, digits != null)
    let monthly = 0, raw = 0
    const calcType = normalizeCalculationType(lineCalculationType(line, component))
    let error: string | undefined
    let dailyRate: number | undefined
    try {
    if (orderErrors.has(String(component.id))) throw Error(orderErrors.get(String(component.id)))
    if (!Number.isInteger(payrollDays) || payrollDays < 1 || payrollDays > 31) throw Error('Payroll days must be a whole number between 1 and 31.')
    if (payableDays > (context.allowPayableAbovePayrollDays ? 999.99 : payrollDays) || presentDays > payrollDays) throw Error('Payable/present days exceed attendance policy limits.')
    if ((component.calculationType === 'Daily Rate') !== (calcType === 'Daily Rate')) throw Error('Use a separate component to change between daily and monthly calculation.')
    if (calcType === 'Daily Rate') {
      const employeeRate = overrides[String(component.id)]
      const hasEmployeeRate = employeeRate != null && String(employeeRate).trim() !== ''
      dailyRate = Number(hasEmployeeRate ? employeeRate : source)
      if (component.category !== 'Earning' || !Number.isFinite(dailyRate) || dailyRate < 0 || dailyRate === 0 && !hasEmployeeRate)
        throw Error('Daily wages require an earning with a positive configured rate or a non-negative employee rate.')
      monthly = dailyRate * payrollDays
    }
    else if (calcType === 'Manual / Variable') monthly = 0
    else if (calcType === 'Slab Based') monthly = slabValue(source, byCode.GROSS_EARNED ?? monthlyCtc)
    else if (calcType === 'Formula') {
      monthly = evaluate(source, byCode)
    }
    else if (calcType === 'Residual / Balancing') {
      const target = line.baseComponent || component.baseComponent || 'MONTHLY_CTC'
      if (target.toUpperCase() === 'GROSS' && gross === undefined) throw Error(grossNeeded)
      monthly = /SUM\s*\(/i.test(source) ? evaluate(source, byCode) : Math.max(0, (byCode[target] ?? monthlyCtc) - byCode.EARNINGS_BEFORE_THIS)
    } else {
      const amount = numberFrom(source || component.value)
      monthly = amount || (hasFormulaSyntax(source) ? evaluate(source, byCode) : 0)
    }
    if (calcType !== 'Daily Rate' && canOverrideSalaryComponent(component) && overrides[String(component.id)] !== undefined) monthly = numberFrom(overrides[String(component.id)])
    if (isBirthdayAllowance(component, line) && (context.birthdayAllowanceIncluded === false
      || /\bDOB_MONTH\b/i.test(source) && (!context.dobMonth || !context.payrollMonth))) monthly = 0
    raw = Math.max(0, monthly)
    monthly = postAmount(raw)
    } catch (exception) { error = exception instanceof Error ? exception.message : 'Invalid salary calculation.'; monthly = Number.NaN }
    const proRataText = (line.proRataOverride || '').toLowerCase()
    const employeeChoice = context.employeeProRata && supportsProRata(component, line) ? context.employeeProRata[component.id] : undefined
    const proRata = employeeChoice ?? (calcType === 'Daily Rate' ? false : proRataText === 'true' || proRataText === 'yes' ? true : proRataText === 'false' || proRataText === 'no' ? false : component.proRata)
    const prorationBase = digits == null ? monthly : raw
    const earned = error ? Number.NaN : employeeChoice === false && payableDays === 0 ? 0
      : dailyRate !== undefined ? postAmount(dailyRate * payableDays)
      : proRata ? postAmount(prorationBase * payableDays / payrollDays) : monthly
    values[component.id] = String(monthly)
    earnedValues[component.id] = String(earned)
    const operands = calcType === 'Formula' ? (source.toUpperCase().match(/\b[A-Z_][A-Z0-9_]*\b/g) ?? [])
      .map(token => token.replace(/_(?:MONTHLY|EARNED)$/, '')) : []
    const categoryBased = operands.some(token => token === 'WAGE_RATE' || /^(SKILL|DESIGNATION|EMPLOYEE_TYPE)_IS_/.test(token) || categoryCodes.has(token))
    const pfBased = operands.some(token => pfCodes.has(token))
    if (pfBased) { pfCodes.add(String(component.id).toUpperCase()); pfCodes.add(component.code.toUpperCase()) }
    const birthdayBased = operands.some(token => birthdayCodes.has(token))
    if (categoryBased) { categoryCodes.add(String(component.id).toUpperCase()); categoryCodes.add(component.code.toUpperCase()) }
    if (birthdayBased) { birthdayCodes.add(String(component.id).toUpperCase()); birthdayCodes.add(component.code.toUpperCase()) }
    rows.push({ line, component, monthly, earned, ...(pfBased ? { pfBased } : {}), ...(categoryBased ? { categoryBased } : {}), ...(birthdayBased ? { birthdayBased } : {}), annual: roundPayroll(monthly * 12), source, calculationType: calcType, proRata, error, dailyRate, units: dailyRate === undefined ? undefined : payableDays })
  }
  return rows
}

export function calculateSalaryJson(ctc: number, components: Component[], salaryStructure?: Structure, overrides: Record<string, string | number> = {}, context: SalaryCalculationContext = {}) {
  // Dated wage outputs belong to the payroll period. Persist only the employee's explicit inputs.
  if (usesWageRate(salaryStructure, components) || usesPfInput(salaryStructure, components)) return JSON.stringify(overrides)
  return JSON.stringify(Object.fromEntries(calculateSalaryDetails(ctc, components, salaryStructure, overrides, context).map(row => [row.component.id, String(row.dailyRate ?? row.monthly)])))
}

export function calculateSalaryTotals(rows: SalaryCalculationRow[], basis: 'monthly' | 'earned' = 'monthly'): SalaryTotals {
  const amount = (row: SalaryCalculationRow) => basis === 'earned' ? row.earned ?? row.monthly : row.monthly
  const grossRow = rows.find(row => row.component.code.toUpperCase() === 'GROSS_EARNED')
  const netRow = rows.find(row => row.component.code.toUpperCase() === 'NET_PAY')
  const employerCostRow = rows.find(row => row.component.code.toUpperCase() === 'EMPLOYER_COST')
  const gross = grossRow ? amount(grossRow) : rows.filter(row => ['Earning', 'Reimbursement'].includes(row.component.category) && !isSummaryCode(row.component.code)).reduce((sum, row) => sum + amount(row), 0)
  const deductions = rows.filter(row => row.component.category === 'Deduction' && row.component.code.toUpperCase() !== 'NET_PAY').reduce((sum, row) => sum + amount(row), 0)
  const net = netRow ? amount(netRow) : Math.max(0, gross - deductions)
  const employerCost = employerCostRow ? amount(employerCostRow) : rows.filter(row => row.component.category === 'Benefit' || row.component.componentRole === 'Employer Contribution').reduce((sum, row) => sum + amount(row), 0)
  return { gross, deductions, net, employerCost }
}
