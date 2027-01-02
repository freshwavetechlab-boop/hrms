import type { FormulaWorkbookEmployee, FormulaWorkbookRequest, NamedFormulaInputDefinition, SimulationLine } from '../services/payrollCalculationService'
import type { XlsxCell, XlsxSheet } from './xlsx'

const letter = (index: number) => { let name = ''; for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name; return name }
const earning = (line: SimulationLine) => ['Earning', 'Reimbursement'].includes(line.category)
const sum = (cells: string[]) => cells.length ? `SUM(${cells.join(',')})` : '0'
// Explicit template choices use Excel ROUND. Older templates use midpoint-to-even.
// The small tie guard accounts for binary spreadsheet representation at a cent.
export const excelCurrencyRound = (value: string, digits?: 0 | 2 | null) => digits != null ? `ROUND(${value},${digits})` : `IF(ABS(ABS((${value})*100-ROUND((${value})*100,0))-0.5)<1E-10,ROUND((${value})*100/2,0)*2,ROUND((${value})*100,0))/100`
const formula = (text: string, value: number | string): XlsxCell => ({ formula: text, value, type: typeof value === 'number' ? 'number' : 'text', style: 'currency' })
const input = (value: number | string): XlsxCell => ({ value, style: 'input' })
const functions = new Set(['IF', 'IFERROR', 'AND', 'OR', 'SUM', 'MIN', 'MAX', 'ABS', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'TRUE', 'FALSE'])
const namedDefinitionKey = (definition: NamedFormulaInputDefinition) => JSON.stringify([definition.key, definition.label, definition.unit, definition.precision, definition.minimum, definition.maximum, definition.required, definition.purpose])

function workbookNamedDefinitions(employee: FormulaWorkbookEmployee) {
  const context = employee.namedInputs
  if (context == null) return []
  const system = ['CTC', 'GROSS', 'MONTHLY_CTC', 'ANNUAL_CTC', 'PAYROLL_DAYS', 'TOTAL_DAYS', 'WORKING_DAYS', 'PRESENT_DAYS', 'PAYABLE_DAYS', 'LOP_DAYS', 'OT_HOURS', 'SHIFT_HOURS', 'WAGE_RATE', 'PF_INCLUDED', 'PF_MONTHLY_CEILING', 'DOB_MONTH', 'PAYROLL_MONTH', 'BIRTHDAY_MONTH_ELIGIBLE', 'EARNINGS_BEFORE_THIS', 'MONTHLY_EARNINGS_BEFORE_THIS', 'FIXED_EARNINGS', 'FIXED_EARNINGS_BEFORE_THIS', 'GROSS_EARNED', 'EARNED_EARNINGS_BEFORE_THIS']
  const forbidden = new Set([...system, ...functions, ...employee.calculation.lines.flatMap(line => [line.code, line.componentId || ''].flatMap(key => [key, `${key}_MONTHLY`, `${key}_EARNED`]))].map(key => key.toUpperCase()))
  if (!Array.isArray(context.definitions) || context.definitions.length < 1 || context.definitions.length > 16 || !context.values
    || !/^[a-f0-9]{64}$/.test(context.declarationHash) || !/^[a-f0-9]{64}$/.test(context.manifestHash)
    || Object.keys(context.values).length !== context.definitions.length || new Set(context.definitions.map(definition => definition.key?.toUpperCase())).size !== context.definitions.length)
    throw Error(`${employee.employeeCode}: complete reviewed named formula input evidence is required; no values were guessed.`)
  for (const definition of context.definitions) {
    const value = context.values[definition.key]
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(definition.key) || forbidden.has(definition.key) || /_(?:MONTHLY|EARNED)$/.test(definition.key)
      || !definition.label?.trim() || definition.label.length > 120 || !['Amount', 'PercentPoints'].includes(definition.unit) || definition.purpose !== 'FormulaOperandOnly' || !definition.required
      || !Number.isInteger(definition.precision) || definition.precision < 0 || definition.precision > 8
      || !Number.isFinite(definition.minimum) || !Number.isFinite(definition.maximum) || definition.minimum < 0 || definition.maximum < definition.minimum || definition.maximum > 1e9 || definition.unit === 'PercentPoints' && definition.maximum > 100
      || typeof value !== 'number' || !Number.isFinite(value) || value < definition.minimum || value > definition.maximum
      || Number(value.toFixed(definition.precision)) !== value)
      throw Error(`${employee.employeeCode}: ${definition.key} needs its exact declared unit, value, bounds and precision.`)
  }
  if (Object.keys(context.values).some(key => !context.definitions.some(definition => definition.key === key)))
    throw Error(`${employee.employeeCode}: undeclared named formula inputs are not exported.`)
  return context.definitions
}

export function preparePayrollFormulaWorkbookRequest(clientId:number,payPeriod:string,policy:{id:string;groupIds:number[];employeeIds:number[]}|null,employeeIds:number[]):FormulaWorkbookRequest {
  if(!clientId||!policy?.id.trim()||!policy.groupIds.length)throw Error('Select an attendance policy before downloading Excel with formulas.')
  if(!employeeIds.length||employeeIds.length>1000||new Set(employeeIds).size!==employeeIds.length||employeeIds.some(id=>id<=0||!policy.employeeIds.includes(id)))
    throw Error('Select employees from the chosen attendance policy before downloading Excel with formulas.')
  return {clientId,payPeriod,attendancePolicyBatchId:policy.id,attendanceGroupIds:[...policy.groupIds],employeeIds:[...employeeIds]}
}

export function translatePayrollExcelFormula(source: string, values: Record<string, string>) {
  const normalized = source.trim().replace(/^=/, '').toUpperCase().replace(/×/g, '*').replace(/÷/g, '/')
    .replace(/SUM\s*\(\s*(FIXED\s+)?EARNINGS(_BEFORE_THIS)?\s*\)/g, (_, fixed) => fixed ? 'FIXED_EARNINGS_BEFORE_THIS' : 'EARNINGS_BEFORE_THIS')
    .replace(/(\d+(?:\.\d+)?)\s*%\s*OF\s*([A-Z0-9_]+)/g, '$2*$1/100')
  if (!normalized || /[![\]"';{}]/.test(normalized)) throw Error('A payroll rule cannot be represented as a bounded local Excel formula.')
  return normalized.replace(/\b[A-Z_][A-Z0-9_]*\b/g, token => {
    if (values[token] !== undefined) return `(${values[token]})`
    if (functions.has(token)) return token
    throw Error(`Formula value ${token} is unavailable; no amount was frozen or guessed.`)
  })
}

export function slabFormula(source: string, base: string) {
  let result = '0'
  for (const slab of source.split(';').filter(Boolean).reverse()) {
    const parts = slab.trim().split(':')
    if (parts.length !== 2 || !Number.isFinite(Number(parts[1]))) throw Error('Review the configured salary slab before exporting formulas.')
    const range = parts[0].trim().match(/^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?)|(\+))$/)
    if (!range) throw Error('The configured salary slab cannot be represented in Excel.')
    const condition = range[3] ? `${base}>=${range[1]}` : `AND(${base}>=${range[1]},${base}<=${range[2]})`
    result = `IF(${condition},${Number(parts[1])},${result})`
  }
  return result
}

// Excel cannot reproduce a payroll fixed point without enabling iterative calculation.
export function checkExcelGrossReferences(row: XlsxCell[], grossColumn: number, rowNumber: number) {
  const completed = new Set<number>(), checking = new Set<number>()
  function visit(column: number) {
    if (completed.has(column)) return
    if (checking.has(column)) throw Error('This gross-based earnings formula needs the payroll simulator to reconcile final gross. Excel would create a circular reference.')
    const cell = row[column]
    if (typeof cell !== 'object' || !cell?.formula) return
    checking.add(column)
    for (const match of cell.formula.matchAll(/\b\$?([A-Z]{1,3})\$?(\d+)\b/g)) {
      if (Number(match[2]) !== rowNumber) continue
      const index = [...match[1]].reduce((value, character) => value * 26 + character.charCodeAt(0) - 64, 0) - 1
      visit(index)
    }
    checking.delete(column)
    completed.add(column)
  }
  visit(grossColumn)
}

export function buildPayrollFormulaWorkbook(clientName: string, period: string, employees: FormulaWorkbookEmployee[]): XlsxSheet[] {
  if (!employees.length || new Set(employees.map(row => `${row.employeeId}:${row.location?.key || ''}`)).size !== employees.length) throw Error('Select a distinct employee/location roster.')
  const keys = new Map<string, { code: string; name: string }>()
  const keyed = employees.map(employee => {
    const seen = new Map<string, number>()
    const lines = employee.calculation.lines.map(line => {
      const base = `${line.code}:${line.componentId || line.source}`
      const count = seen.get(base) || 0; seen.set(base, count + 1)
      const key = `${base}:${count}`
      if (!keys.has(key)) keys.set(key, { code: line.source === 'Approved period adjustment' ? `${line.code} adjustment` : line.code, name: line.name })
      return { line, key }
    })
    return { ...employee, lines }
  })
  const positions = new Map([...keys.keys()].map((key, i) => [key, 15 + i * 3]))
  const headers: XlsxCell[] = ['Employee code', 'Employee name', 'Template', 'Annual CTC input', 'Monthly CTC', 'Payroll days input', 'Present days input', 'Payable days input', 'Input check', 'Gross earnings', 'Employee deductions', 'Employer contributions', 'Net pay', 'Engine net at download', 'Net change from download']
  for (const item of keys.values()) headers.push(`${item.code} input / raw`, `${item.code} monthly`, `${item.code} earned`)
  const namedColumns = new Map<string, { definition: NamedFormulaInputDefinition; position: number }>()
  for (const employee of keyed) for (const definition of workbookNamedDefinitions(employee)) {
    const key = namedDefinitionKey(definition)
    if (!namedColumns.has(key)) {
      namedColumns.set(key, { definition, position: headers.length })
      headers.push(`${definition.label} [${definition.key}] input (${definition.unit === 'PercentPoints' ? 'percent points' : 'amount'})`)
    }
  }
  // Keep all formula, named-input and attendance references at their existing positions.
  const locationColumn = headers.length
  headers.push('Work Location', 'State')
  if(headers.length>16384)throw Error('Too many component columns for Excel. Select a smaller roster.')
  const rows: XlsxCell[][] = [headers.map(cell => ({ value: String(cell), style: 'header' }))]
  const rules: XlsxCell[][] = [
    ['Payroll formula workbook', clientName, period],
    ['Change Payroll days, Present days, Payable days and highlighted amount/rate inputs on Payroll. Formula cells recalculate in Excel.'],
    ['Select a calculated cell, including PF, ESIC or net pay, to see its Excel formula in the formula bar.'],
    ['Engine net at download is a fixed comparison to the portal at export time. Changing this file does not save attendance or run payroll.'],
    ['Payroll formulas use the configured rules, employee overrides and approved regular adjustments. Employer contributions do not reduce net pay.'],
    ['Each component follows the salary template rounding setting. Older templates retain midpoint-to-even rounding.'],
    ['Client', 'Template', 'Component', 'Category', 'Calculation', 'Configured formula', 'Prorate', 'Amount source'],
  ]
  if (namedColumns.size) rules.splice(6, 0,
    ['Named formula operands are highlighted separately from salary components. Percent points means enter 25 for 25%; these inputs do not add an earning or change annual CTC.'],
    ['Inputs must stay within their declared range and decimal precision. Missing, text or invalid values stop calculated cells; no zero or cached salary is substituted.'])
  const ruleKeys = new Set<string>()
  for (const employee of keyed) {
    const calculation = employee.calculation, rowNumber = rows.length + 1
    if (!calculation.complete || calculation.net == null || calculation.inputs.some(value => ['PAYROLL_DAYS', 'PAYABLE_DAYS'].includes(value.name) && value.value == null)) throw Error(`${employee.employeeCode}: complete native attendance and payroll calculation are required.`)
    const get = (token: string) => calculation.inputs.find(value => value.name === token)?.value
    const nativeAnnual = get('ANNUAL_CTC')
    if (nativeAnnual == null) throw Error(`${employee.employeeCode}: annual salary input is unavailable.`)
    const row: XlsxCell[] = Array.from({ length: headers.length }, () => '')
    row[0] = { value: employee.employeeCode, style: 'text' }; row[1] = employee.employeeName; row[2] = calculation.templateId
    if (employee.location) row[2] = `${calculation.templateId} · ${employee.location.workLocationName}`
    row[locationColumn] = employee.location?.workLocationName || employee.workLocationName || ''
    row[locationColumn + 1] = employee.workState || ''
    row[3] = input(nativeAnnual)
    const target = calculation.lines.find(line => line.monthlyTarget != null)?.monthlyTarget ?? nativeAnnual / 12
    row[4] = nativeAnnual > 0 ? formula(excelCurrencyRound(`D${rowNumber}/12`), target) : input(target)
    row[5] = input(get('PAYROLL_DAYS')!); row[6] = input(get('PRESENT_DAYS') ?? ''); row[7] = input(get('PAYABLE_DAYS')!)
    const days = `F${rowNumber}`, present = `G${rowNumber}`, payable = `H${rowNumber}`
    const needsPresence = employee.lines.some(({ line }) => /\bPRESENT_DAYS\b/i.test(line.formula) && !line.amountOverride)
    const valid = `AND(COUNT(${days},${payable})=2,${days}>=1,${days}<=31,${days}=ROUND(${days},0),${payable}>=0,${payable}<=${employee.reviewedExtraDutyUnits ? '999.99' : days},${needsPresence ? `COUNT(${present})=1` : `OR(${present}="",COUNT(${present})=1)`},${present}>=0,${present}<=${days})`
    const namedTokens: Record<string, string> = {}, namedChecks: string[] = []
    for (const definition of workbookNamedDefinitions(employee)) {
      const position = namedColumns.get(namedDefinitionKey(definition))!.position, address = `${letter(position)}${rowNumber}`
      row[position] = { value: employee.namedInputs!.values[definition.key], style: 'operand' }
      namedTokens[definition.key] = address
      namedChecks.push(`IF(COUNT(${address})=1,AND(${address}>=${definition.minimum},${address}<=${definition.maximum},${address}=ROUND(${address},${definition.precision})),FALSE)`)
      const rule = [clientName, calculation.templateId, definition.key, 'Formula operand only', definition.unit, `Required; ${definition.precision} decimal places; range ${definition.minimum} to ${definition.maximum}`, 'No salary proration', `Declaration ${employee.namedInputs!.declarationHash}; period manifest ${employee.namedInputs!.manifestHash}`]
      const signature = JSON.stringify(rule)
      if (!ruleKeys.has(signature)) { rules.push(rule); ruleKeys.add(signature) }
    }
    row[8] = formula(namedChecks.length ? `IF(AND(${valid},${namedChecks.join(',')}),"Ready","Check attendance / formula inputs")` : `IF(${valid},"Ready","Check attendance")`, 'Ready')
    const guarded = (expression: string) => `IF(I${rowNumber}="Ready",${expression},NA())`
    const monthlyEarnings: string[] = [], earnedEarnings: string[] = [], fixedEarnings: string[] = [], deductions: string[] = [], benefits: string[] = []
    const tokens: Record<string, string> = {
      CTC: `E${rowNumber}`, GROSS: `J${rowNumber}`, MONTHLY_CTC: `E${rowNumber}`, ANNUAL_CTC: `E${rowNumber}*12`,
      PAYROLL_DAYS: days, TOTAL_DAYS: days, WORKING_DAYS: days, PRESENT_DAYS: present, PAYABLE_DAYS: payable, LOP_DAYS: `MAX(0,${days}-${payable})`,
      OT_HOURS: String(get('OT_HOURS') ?? 0), SHIFT_HOURS: String(get('SHIFT_HOURS') ?? 0),
      ...namedTokens,
    }
    for (const token of ['DOB_MONTH', 'PAYROLL_MONTH']) {
      const value = get(token)
      if (value != null && Number.isInteger(value) && value >= 0 && value <= 12) tokens[token] = String(value)
    }
    const included = get('PF_INCLUDED'), ceiling = get('PF_MONTHLY_CEILING')
    if (included === 0 || included === 1) tokens.PF_INCLUDED = String(included)
    if (ceiling != null && ceiling > 0) tokens.PF_MONTHLY_CEILING = String(ceiling)
    const birthday = get('BIRTHDAY_MONTH_ELIGIBLE')
    if (birthday === 0 || birthday === 1) tokens.BIRTHDAY_MONTH_ELIGIBLE = String(birthday)
    for (const { key, line } of employee.lines) {
      if (line.source.includes('Effective-dated PF') || line.source.startsWith('Projected TDS')) throw Error(`${line.code}: offline export cannot replace dated policy calculations.`)
      // Use only this employee's resolved formula inputs. NA() stays in an unused IF branch.
      for (const [name, value] of Object.entries(line.inputs ?? {}))
        if (/^(?:SKILL|EMPLOYEE_TYPE|DESIGNATION)_IS_/.test(name) && (value === 0 || value === 1)) tokens[name] = String(value)
      if (/\bWAGE_RATE\b/i.test(line.formula)) tokens.WAGE_RATE = line.inputs?.WAGE_RATE == null ? 'NA()' : String(line.inputs.WAGE_RATE)
      const position = positions.get(key)!, rawCell = `${letter(position)}${rowNumber}`, monthly = `${letter(position + 1)}${rowNumber}`, earned = `${letter(position + 2)}${rowNumber}`
      Object.assign(tokens, { EARNINGS_BEFORE_THIS: sum(monthlyEarnings), MONTHLY_EARNINGS_BEFORE_THIS: sum(monthlyEarnings), FIXED_EARNINGS: sum(fixedEarnings), FIXED_EARNINGS_BEFORE_THIS: sum(fixedEarnings), GROSS_EARNED: sum(earnedEarnings), EARNED_EARNINGS_BEFORE_THIS: sum(earnedEarnings) })
      let expression: string | null = null
      if (line.source === 'Statutory deduction is off in Employee Master' || line.source === 'PF Applicable is off in Employee Master') expression = '0'
      else if (line.dailyRate != null) row[position] = input(line.dailyRate)
      else if (line.amountOverride || ['Fixed Amount', 'Manual / Variable', ''].includes(line.calculationType || '')) row[position] = input(line.raw)
      else if (line.calculationType === 'Slab Based') expression = slabFormula(line.formula, tokens.GROSS_EARNED)
      else if (line.calculationType === 'Residual / Balancing' && !/SUM/i.test(line.formula)) expression = `MAX(0,${translatePayrollExcelFormula(line.baseComponent || 'MONTHLY_CTC', tokens)}-${tokens.EARNINGS_BEFORE_THIS})`
      else expression = translatePayrollExcelFormula(line.formula, tokens)
      if (expression != null) row[position] = formula(guarded(expression), line.raw)
      const digits = line.templateRoundingDigits
      const prorationBase = digits == null ? monthly : `MAX(0,${rawCell})`
      row[position + 1] = formula(guarded(`MAX(0,${excelCurrencyRound(line.dailyRate != null ? `${rawCell}*${days}` : rawCell, digits)})`), line.monthly)
      row[position + 2] = formula(guarded(excelCurrencyRound(line.dailyRate != null ? `${rawCell}*${payable}` : line.proRata ? `${prorationBase}*${payable}/${days}` : line.employeeProRata === false ? `IF(${payable}>0,${monthly},0)` : monthly, digits)), line.earned)
      if (earning(line)) { monthlyEarnings.push(monthly); earnedEarnings.push(earned); if (line.payType === 'Fixed Pay') fixedEarnings.push(monthly) }
      else if (line.category === 'Deduction') deductions.push(earned)
      else if (line.category === 'Benefit') benefits.push(earned)
      // Adjustments are separate entries and never overwrite recurring formula dependencies.
      if (line.componentId) for (const alias of [line.code.toUpperCase(), line.componentId.toUpperCase()]) Object.assign(tokens, { [alias]: monthly, [`${alias}_MONTHLY`]: monthly, [`${alias}_EARNED`]: earned })
      const rule = [clientName, calculation.templateId, line.code, line.category, line.calculationType || 'Fixed period input', line.formula, line.proRata ? 'Yes' : 'No', line.source]
      const signature = JSON.stringify(rule)
      if (!ruleKeys.has(signature)) { rules.push(rule); ruleKeys.add(signature) }
    }
    row[9] = formula(guarded(sum(earnedEarnings)), calculation.gross!); row[10] = formula(guarded(sum(deductions)), calculation.deductions!)
    row[11] = formula(guarded(sum(benefits)), calculation.benefits!); row[12] = formula(guarded(`MAX(0,J${rowNumber}-K${rowNumber})`), calculation.net)
    row[13] = { value: calculation.net, style: 'currency' }; row[14] = formula(guarded(excelCurrencyRound(`M${rowNumber}-N${rowNumber}`)), 0)
    if (calculation.lines.some(line => /\bGROSS\b/i.test(line.formula + " " + line.baseComponent))) checkExcelGrossReferences(row, 9, rowNumber)
    rows.push(row)
  }
  const sheets: XlsxSheet[] = [
    { name: 'Payroll', rows, freezeRows: 1, freezeColumns: 2, ...(namedColumns.size ? { headerRowHeight: 72 } : {}), columnWidths: headers.map((_, index) => index >= 15 + keys.size * 3 ? 40 : index === 1 ? 32 : index === 0 ? 19 : index === 2 ? 23 : 19) },
    { name: 'Rules', rows: rules, columnWidths: [24, 24, 22, 18, 23, 90, 12, 55] },
  ]
  if (employees.every(employee => employee.location?.contextVersion)) {
    sheets.push({ name: 'Attendance', freezeRows: 1, freezeColumns: 3, columnWidths: [22, 30, 28, 17, 17, 17, 12, 14, 44, 14, 17, 24, 38, 38], rows: [
      ['EmployeeCode','EmployeeName','Location','PayrollDays','PresentDays','PayableDays','ClientId','Month','PartKey','EmployeeId','WorkLocationId','TemplateId','RulesHash','ContextVersion','InputVersion'].map(value => ({value,style:'header'})),
      ...employees.map((employee,index) => {
        const get=(name:string)=>employee.calculation.inputs.find(input=>input.name===name)?.value
        const location=employee.location!,row=index+2
        const linked=(column:string,value:number|string):XlsxCell=>({formula:`'Payroll'!${column}${row}`,value,type:typeof value==='number'?'number':'text'})
        return [employee.employeeCode,employee.employeeName,location.workLocationName,linked('F',get('PAYROLL_DAYS')!),linked('G',get('PRESENT_DAYS')??''),linked('H',get('PAYABLE_DAYS')!),employee.calculation.clientId!,period,location.key,employee.employeeId,location.workLocationId,employee.calculation.templateId,location.rulesHash,location.contextVersion,location.inputVersion]
      }),
    ] })
    rules.push(['Location attendance: edit highlighted days on Payroll, recalculate/save in Excel, then upload Attendance in the same client/month/policy. Every location retains its own salary formula.'])
  }
  return sheets
}
