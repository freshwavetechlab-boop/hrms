import type { Employee } from '../types/payroll'
import { normalizeEmployeeSalaryAmount, parseEmployeeSalaryInputUnits, resolveEmployeeCtc } from './employeeCtc'
import {
  employeeSalaryComponentsModel, prepareEmployeeSalaryComponentsUpload, selectEmployeeSalaryInputColumns,
  type EmployeeSalaryComponentsContext as Context, type EmployeeSalaryInputColumn as Column,
} from './employeeSalaryComponentsWorkbook'
import { parseImportSourceSheets, selectImportHeader } from './importPreview'
import { buildXlsxBlob, type XlsxCell, type XlsxSheet } from './xlsx'

type SalaryPreview = {
  templateId: string; annualCtc: number; amounts: Record<string, number>
  inputs: Record<string, number | null>; error?: string
}
export type SalaryPreviews = Record<number, SalaryPreview>
type Model = ReturnType<typeof employeeSalaryComponentsModel>
type Cell = { value: string | number; style: 'salaryInput' | 'salaryResult' | 'salaryNA' | 'salaryIssue' }
export type SalaryIssue = { row: number; employee: string; field: string; message: string }
export type SalaryReview = {
  file: File | null; unchangedRows: number; changedRows: number; ignored: number
  issues: SalaryIssue[]; exceptions?: XlsxSheet[]
}

const identity = ['Employee ID', 'Employee Code', 'Employee Name']
const sheetName = 'Salary components'
const monthly = 'MONTHLY_CTC'
const referenceHeader = ['Type', 'ID', 'Value', 'Snapshot']
const employeeName = (employee: Employee) => [employee.firstName, employee.lastName].filter(Boolean).join(' ').trim()
const key = (text = '') => text.trim().replace(/\s+/g, ' ').toUpperCase()
const dailyId = (id: string) => 'rate:' + id
const componentId = (id: string) => id.replace(/^rate:/, '')

// Keep the picker at one option per component even when one template uses daily rates.
function sheetColumns(model: Model, ids?: readonly string[]) {
  const selected = selectEmployeeSalaryInputColumns(model.columns, ids)
  const rates = new Set<string>()
  for (const inputs of model.byTemplate.values())
    for (const column of inputs.values()) if (column.dailyRate) rates.add(column.id)
  return selected.flatMap(column => rates.has(column.id)
    ? [{ ...column, id: dailyId(column.id), name: column.name + ' (daily rate)' }, { ...column, name: column.name + ' (monthly)' }]
    : [column])
}

function salaryError(employee: Employee, template: string, preview?: SalaryPreview) {
  if (resolveEmployeeCtc(String(preview?.annualCtc ?? employee.annualCtc ?? 0), '', false).issues.length)
    return 'The Annual CTC is invalid. Check Basic Pay.'
  if (!template && Number(employee.salaryStructureId)) return 'The assigned salary template is inactive or missing. Check Basic Pay.'
  if ((preview?.templateId || '') !== template) return 'The salary template could not be matched. Check Basic Pay and download again.'
  return preview?.error
}

function salaryCell(column: Column, employee: Employee, preview: SalaryPreview | undefined, inputs?: Map<string, Column>): Cell {
  if (column.id === monthly) {
    const amount = resolveEmployeeCtc(String(preview?.annualCtc ?? employee.annualCtc ?? 0), '', false)
    return { value: Number(amount.monthly), style: 'salaryInput' }
  }
  const id = componentId(column.id), rate = id !== column.id
  const input = inputs?.get(id)
  if (preview && input && rate === input.dailyRate && Object.hasOwn(preview.inputs, id))
    return { value: preview.inputs[id] ?? '', style: 'salaryInput' }
  if (preview && !rate && Object.hasOwn(preview.amounts, id))
    return { value: preview.amounts[id], style: 'salaryResult' }
  return { value: 'N/A', style: 'salaryNA' }
}

function workbook(headers: string[], rows: XlsxCell[][], references: string[][], issues: SalaryIssue[]): XlsxSheet[] {
  const sheets: XlsxSheet[] = [{
    name: sheetName, protected: true, styleHeaderRow: true, freezeRows: 1, freezeColumns: 3,
    columnWidths: headers.map((name, i) => i === 2 ? 32 : Math.max(18, Math.min(name.length + 4, 44))),
    rows: [headers, ...rows],
  }]
  if (issues.length) sheets.push({ name: 'Findings', styleHeaderRow: true, columnWidths: [17, 36, 30, 94],
    rows: [['Original row', 'Employee', 'Field', 'What to fix'], ...issues.map(i => [i.row, i.employee, i.field, i.message])] })
  sheets.push({ name: 'References', hidden: true, protected: true, rows: [referenceHeader, ...references] })
  return sheets
}

export function buildSalarySheet(context: Context, ids: readonly string[], include: boolean, previews: SalaryPreviews) {
  const model = employeeSalaryComponentsModel(context, true)
  if (!model.employees.length) throw Error('Select at least one active employee.')
  const columns = sheetColumns(model, ids)
  const headers = [...identity, ...columns.map(column => column.name)]
  const issues: SalaryIssue[] = []
  const references = [['Client', String(context.clientId), '3', include ? 'Filled' : 'Blank'],
    ...columns.map(column => ['Component', column.id, column.name])]
  const rows = model.employees.map((employee, index) => {
    const template = model.assignments.get(employee.id) || '', preview = previews[employee.id]
    const error = salaryError(employee, template, preview)
    if (error) issues.push({ row: index + 2, employee: employee.employeeCode, field: 'Basic Pay', message: error })
    const cells: Cell[] = columns.map(column => {
      if (error) return { value: 'Check Findings', style: 'salaryIssue' }
      const cell = salaryCell(column, employee, preview, model.byTemplate.get(template))
      return !include && cell.style !== 'salaryNA' ? { ...cell, value: '' } : cell
    })
    references.push(['Employee', String(employee.id), template,
      JSON.stringify(Object.fromEntries(columns.map((column, i) => [column.id, cells[i]])))])
    return [...[String(employee.id), employee.employeeCode, employeeName(employee)].map(value => ({ value, style: 'salaryIdentity' as const })), ...cells]
  })
  return { sheets: workbook(headers, rows, references, issues), issues }
}

function duplicateValues(rows: string[][], index: number) {
  const seen = new Set<string>(), duplicates = new Set<string>()
  for (const row of rows) {
    const value = key(row[index])
    if (seen.has(value)) duplicates.add(value)
    seen.add(value)
  }
  return duplicates
}

function sameAmount(value: string, original: Cell['value']) {
  return value === String(original) || typeof original === 'number' && /^\+?(?:\d+\.?\d*|\.\d+)$/.test(value) && Number(value) === original
}

export async function reviewSalarySheet(file: File, context: Context, previews: SalaryPreviews,
  allowed?: ReadonlySet<number>): Promise<SalaryReview> {
  const sources = await parseImportSourceSheets(file, true)
  const sheet = (name: string) => {
    const matches = sources.filter(source => key(source.name) === key(name))
    if (matches.length !== 1) throw Error('Use the downloaded salary workbook. Keep the Salary components and References sheets.')
    return selectImportHeader(matches[0], 1)
  }
  const data = sheet(sheetName), meta = sheet('References')
  const client = meta.rows.filter(row => row[0] === 'Client')
  if (client.length !== 1 || client[0][1] !== String(context.clientId))
    throw Error('This file belongs to another client. Download the workbook for the selected client.')
  if (['1', '2'].includes(client[0][2])) {
    const legacy = await prepareEmployeeSalaryComponentsUpload(file, context, allowed)
    return { ...legacy, changedRows: data.rows.length - legacy.unchangedRows, ignored: 0, issues: [] }
  }
  const invalid = 'The workbook headings or references have changed. Download a fresh salary workbook.'
  const components = meta.rows.filter(row => row[0] === 'Component')
  const originalRows = meta.rows.filter(row => row[0] === 'Employee')
  const originals = new Map(originalRows.map(row => [row[1], row]))
  const headers = data.headers
  if (client[0][2] !== '3' || !['Filled', 'Blank'].includes(client[0][3]) || meta.headers.join('|') !== referenceHeader.join('|')
    || originalRows.length !== originals.size || !components.length || new Set(components.map(row => row[1])).size !== components.length
    || new Set(headers.map(key)).size !== headers.length || headers.length !== components.length + identity.length
    || identity.some((name, i) => headers[i] !== name) || components.some((row, i) => headers[i + 3] !== row[2]) || components[0][1] !== monthly)
    throw Error(invalid)
  if (!data.rows.length) throw Error('There are no employee rows to review.')
  const model = employeeSalaryComponentsModel({ ...context, employees: context.employees.filter(e => originals.has(String(e.id))) }, true)
  const currentColumns = new Map(sheetColumns(model).map(column => [column.id, column]))
  const employees = new Map(model.employees.map(employee => [String(employee.id), employee]))
  const duplicateIds = duplicateValues(data.rows, 0), duplicateCodes = duplicateValues(data.rows, 1)
  const issues: SalaryIssue[] = [], exceptions: XlsxCell[][] = [], failedIds = new Set<string>()
  const changes: Map<string, string>[] = [], destinations = new Set<string>()
  let unchangedRows = 0, ignored = 0
  for (const [index, values] of data.rows.entries()) {
    const [id, code, name] = values.map(value => value.trim())
    if (values.every(value => !value.trim())) continue
    const row = data.sourceRowNumbers?.[index] ?? index + 2
    const before = issues.length, corrections = new Map<string, string>()
    const issue = (field: string, message: string) => issues.push({ row, employee: [code, name].filter(Boolean).join(' · '), field, message })
    const employee = employees.get(id), original = originals.get(id)
    const template = employee && model.assignments.get(employee.id) || ''
    const preview = employee && previews[employee.id]
    const error = employee && salaryError(employee, template, preview)
    let snapshot: Record<string, Cell> = {}
    if (values.slice(headers.length).some(value => value.trim())) issue('Columns', 'Remove extra values beyond the last component.')
    if (!original || !employee || allowed && !allowed.has(employee.id))
      issue('Employee ID', 'This employee is missing, inactive or outside your selection. Check the selected employees.')
    else if (duplicateIds.has(key(id)) || duplicateCodes.has(key(code)))
      issue('Employee Code', 'This employee appears more than once. Keep one row for this employee.')
    else if (key(employee.employeeCode) !== key(code) || key(employeeName(employee)) !== key(name))
      issue('Employee', 'The ID, code and name do not match. Check the original employee row.')
    else if (original[2] !== template || error)
      issue('Salary template', error || 'This employee’s template has changed. Download a fresh workbook.')
    else {
      try { snapshot = JSON.parse(original[3]) } catch { throw Error(invalid) }
      for (const [i, [, columnId, label]] of components.entries()) {
        const old = snapshot?.[columnId], column = currentColumns.get(columnId)
        if (!old || !['salaryIssue', 'salaryInput', 'salaryNA', 'salaryResult'].includes(old.style)) throw Error(invalid)
        const value = values[i + 3]?.trim() || ''
        if (old.style === 'salaryIssue') {
          issue('Salary template', 'This row had no salary preview. Download again after correcting Basic Pay.')
          break
        }
        if (!column || label !== column.name) {
          if (old.style !== 'salaryNA') issue(label, 'This component has changed or is inactive. Download a fresh workbook.')
          continue
        }
        const inputs = model.byTemplate.get(template)
        const current = salaryCell(column, employee, preview, inputs)
        if (current.style !== old.style) {
          issue(label, 'The salary rule for this employee has changed. Download a fresh workbook.')
          continue
        }
        if (sameAmount(value, old.value)) continue
        if (current.style === 'salaryResult') { ignored++; continue }
        if (!value) continue
        if (current.style === 'salaryNA') { issue(label, 'This component does not apply to this employee. Leave it blank.'); continue }
        if (sameAmount(value, current.value)) continue
        if (client[0][3] === 'Filled' && !sameAmount(String(old.value), current.value)) {
          issue(label, 'This amount changed in HRMS after download. Check the latest workbook before updating it.')
          continue
        }
        const ctc = columnId === monthly
        const problem = ctc ? resolveEmployeeCtc('', value, false).issues[0]?.message
          : parseEmployeeSalaryInputUnits(value) === null ? 'Enter a number from 0 to 1,000,000,000 without a formula or currency symbol.' : ''
        if (problem) { issue(label, problem); continue }
        const amount = ctc ? value : normalizeEmployeeSalaryAmount(value)
        if (sameAmount(amount, current.value)) continue
        // The recurring import accepts one destination per component, even when the
        // selected templates use different input units for that same component.
        const header = ctc ? 'Monthly CTC' : column.header
        corrections.set(header, amount)
      }
    }
    if (issues.length > before) {
      failedIds.add(id)
      exceptions.push(headers.map((_, i) => ({ value: values[i] || '', style: i < 3 ? 'salaryIdentity'
        : snapshot?.[components[i - 3][1]]?.style || 'salaryIssue' })))
    } else if (corrections.size) {
      for (const header of corrections.keys()) destinations.add(header)
      changes.push(new Map([['Employee ID', id], ['Employee Code', employee!.employeeCode], ['Salary Template Id', template],
        ['Salary Apply Mode', 'Recurring'], ...corrections]))
    } else unchangedRows++
  }
  const result: SalaryReview = { file: null, changedRows: changes.length, unchangedRows, ignored, issues }
  if (exceptions.length) result.exceptions = workbook(headers, exceptions,
    meta.rows.filter(row => row[0] !== 'Employee' || failedIds.has(row[1])), issues)
  if (changes.length) {
    const fields = ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode', ...destinations]
    const blob = buildXlsxBlob([{ name: 'Employees', rows: [fields, ...changes.map(row => fields.map(header => row.get(header) || ''))] }])
    result.file = new File([blob], 'employee-salary-components-update.xlsx', { type: blob.type })
  }
  return result
}
