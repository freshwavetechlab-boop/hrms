import type { Component, Employee, Setup, Structure } from '../types/payroll'
import type { LocationSalaryRulesDocument } from '../types/locationSalaryRules'
import { employeeSalaryInputFields } from './employeeSalaryImport'
import { assignedEmployeeSalaryTemplate } from './employeeSalaryTemplate'
import { firstSalaryRuleText } from './salaryTemplateInput'
import { normalizeEmployeeSalaryAmount, parseEmployeeSalaryInputUnits, parseSalaryUnits, resolveEmployeeCtc } from './employeeCtc'
import { parseImportPreviewSheets } from './importPreview'
import { filterEmployeeSummaryRows } from './smartBulkImport'
import { buildXlsxBlob, type XlsxSheet } from './xlsx'

export type EmployeeSalaryComponentsContext = { clientId: number; employees: Employee[]; setup: Setup; locationRules: LocationSalaryRulesDocument }
export type EmployeeSalaryInputColumn = { id: string; name: string; header: string; required?: boolean; dailyRate?: boolean }
type InputColumn = EmployeeSalaryInputColumn
const identityHeaders = ['Employee ID', 'Employee Code', 'Employee Name']
const monthlyCtcColumn: InputColumn = { id: 'MONTHLY_CTC', name: 'Monthly CTC', header: 'Monthly CTC', required: true }
const metadataSheet = 'References'
const key = (text: string) => text.trim().replace(/\s+/g, ' ').toUpperCase()
const savedMonthlyCtc = (employee: Employee) => resolveEmployeeCtc(String(employee.annualCtc ?? 0), '', false).monthly

export function employeeZeroSalaryInputColumns(template: Structure, components: Component[], locationRules: LocationSalaryRulesDocument): EmployeeSalaryInputColumn[] {
  const byId = new Map(components.map(component => [String(component.id), component]))
  return employeeSalaryInputFields(template, components).flatMap(field => {
    const id = field.code.slice('SALARY_INPUT:'.length), component = byId.get(id)!
    const line = template.lines.find(value => String(value.componentId) === id)!
    const expression = firstSalaryRuleText(line.formula, line.value, component.formula, component.value) || '0'
    if (parseSalaryUnits(expression, 4, 10000000000000n) !== 0n) return []
    const bound = locationRules.bindings.some(binding => binding.templateId === String(template.id) && binding.componentId === id && binding.source === 'LocationRule')
    if (locationRules.rules.some(rule => rule.active && rule.componentId === id
      && (rule.calculationType === 'Formula' && !!rule.formula?.trim() || bound && rule.value != null))) return []
    return [{ id, name: component.name.trim() || component.code, header: field.header }]
  })
}

/** Older sheets only carried zero-default inputs. Full sheets also display calculated amounts. */
export function employeeSalaryComponentsModel(context: EmployeeSalaryComponentsContext, fullSheet = false) {
  const { clientId, setup, locationRules } = context
  if (clientId <= 0 || locationRules.clientId !== clientId) throw Error('Select the client and reload its salary rules.')
  const employees = context.employees.filter(employee => employee.clientId === clientId && employee.isActive !== false)
  const components = new Map(setup.salaryComponents.map(component => [String(component.id), component]))
  const byTemplate = new Map<string, Map<string, InputColumn>>()
  const columns = new Map<string, InputColumn>([[monthlyCtcColumn.id, monthlyCtcColumn]])
  const assignments = new Map<number, string>()
  for (const employee of employees) {
    const template = assignedEmployeeSalaryTemplate(setup.salaryStructures, clientId, employee.salaryStructureId)
    if (!template) continue
    const templateId = String(template.id)
    assignments.set(employee.id, templateId)
    if (byTemplate.has(templateId)) continue
    const inputs = new Map<string, InputColumn>()
    if (fullSheet) {
      const editable = new Map(employeeSalaryInputFields(template, setup.salaryComponents).map(field => [field.code, field]))
      for (const line of template.lines) {
        const id = String(line.componentId), component = components.get(id)
        if (!component?.active) continue
        const field = editable.get('SALARY_INPUT:' + id)
        const name = component.name.trim() || component.code
        const column = { id, name, header: field?.header || '', dailyRate: field?.description === 'Daily rate' }
        if (field) inputs.set(id, column)
        const existing = columns.get(id)
        if (existing?.header && field && existing.header !== field.header)
          columns.set(id, { ...column, header: name + ' [SALARY_INPUT:' + id + ']' })
        else if (!existing || field) columns.set(id, column)
      }
      byTemplate.set(templateId, inputs)
      continue
    }
    for (const input of employeeZeroSalaryInputColumns(template, setup.salaryComponents, locationRules)) {
      const { id } = input
      const column = key(input.name) === key(monthlyCtcColumn.name)
        ? { ...input, name: `${input.name} (${components.get(id)?.code || id})` } : input
      if (columns.has(id) && columns.get(id)!.header !== column.header)
        throw Error(`${column.name} uses both monthly amounts and daily rates in this client’s templates. Review the input units before exporting together.`)
      inputs.set(id, column); columns.set(id, column)
    }
    byTemplate.set(templateId, inputs)
  }
  const names = new Set(identityHeaders.map(key))
  for (const column of columns.values()) {
    if (fullSheet && names.has(key(column.name))) column.name += ' (' + column.id + ')'
    if (names.has(key(column.name))) throw Error(`Component name "${column.name}" is repeated. Give these components distinct names before downloading.`)
    names.add(key(column.name))
  }
  return { employees, components, columns: [...columns.values()], byTemplate, assignments }
}

export function employeeSavedSalaryInput(employee: Employee, component: Component, missingAmount: 0 | '' = 0) {
  let values: Record<string, unknown> = employee.salaryComponents
  if (!values || !Object.keys(values).length) {
    try {
      const parsed: unknown = JSON.parse(employee.salaryJson || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
      values = parsed as Record<string, unknown>
    } catch { throw Error(`${employee.employeeCode}: saved salary inputs could not be read. Reopen this employee before exporting.`) }
  }
  const id = String(component.id)
  const aliases = Object.keys(values).filter(name => key(name) === key(component.code))
  if (!Object.hasOwn(values, id) && new Set(aliases.map(name => String(values[name]))).size > 1)
    throw Error(`${employee.employeeCode}: conflicting saved values for ${component.name}. Review this employee first.`)
  const value = Object.hasOwn(values, id) ? values[id] : aliases.length ? values[aliases[0]] : missingAmount
  if (value == null || value === '') return ''
  const text = String(value)
  if (parseEmployeeSalaryInputUnits(text) === null)
    throw Error(`${employee.employeeCode}: ${component.name} has an invalid saved amount. Review this employee first.`)
  return Number(normalizeEmployeeSalaryAmount(text))
}

export function selectEmployeeSalaryInputColumns(columns: EmployeeSalaryInputColumn[], selectedColumnIds?: readonly string[]): EmployeeSalaryInputColumn[] {
  if (selectedColumnIds === undefined) return columns
  const selected = new Set(selectedColumnIds)
  if ([...selected].some(id => !columns.some(column => column.id === id)))
    throw Error('Some selected salary columns are no longer editable. Review the current salary column choices.')
  return columns.filter(column => column.required || selected.has(column.id))
}

export function buildEmployeeSalaryComponentsWorkbook(context: EmployeeSalaryComponentsContext, selectedColumnIds?: readonly string[]): XlsxSheet[] {
  const model = employeeSalaryComponentsModel(context)
  if (!model.employees.length) throw Error('There are no existing employees for this client.')
  const columns = selectEmployeeSalaryInputColumns(model.columns, selectedColumnIds)
  const headers = [...identityHeaders, ...columns.map(column => column.name)]
  const rows = model.employees.map(employee => {
    const inputs = model.byTemplate.get(model.assignments.get(employee.id) || '')
    return [String(employee.id), employee.employeeCode, `${employee.firstName} ${employee.lastName}`.trim(), ...columns.map(column =>
      column.id === monthlyCtcColumn.id ? savedMonthlyCtc(employee)
        : inputs?.has(column.id) ? employeeSavedSalaryInput(employee, model.components.get(column.id)!, '') : '')]
  })
  return [
    { name: 'Salary components', rows: [headers, ...rows], freezeRows: 1, freezeColumns: 3,
      columnWidths: headers.map((header, index) => index === 2 ? 30 : Math.max(18, Math.min(40, header.length + 3))) },
    { name: metadataSheet, hidden: true, rows: [['Type', 'ID', 'Value', 'Original amounts'], ['Client', String(context.clientId), '2'],
      ...model.employees.map((employee, index) => ['Employee', String(employee.id), model.assignments.get(employee.id) || '',
        JSON.stringify(Object.fromEntries(columns.map((column, columnIndex) => [column.id, rows[index][identityHeaders.length + columnIndex]])))]),
      ...columns.map(column => ['Component', column.id, column.name])] },
  ]
}

/** Translate plain public headings into the existing, reviewed salary-input import. */
export async function prepareEmployeeSalaryComponentsUpload(file: File, context: EmployeeSalaryComponentsContext, allowedEmployeeIds?: ReadonlySet<number>): Promise<{ file: File | null; unchangedRows: number }> {
  if (!file.name.toLowerCase().endsWith('.xlsx')) throw Error('Upload the downloaded salary components .xlsx file.')
  const sheets = await parseImportPreviewSheets(file), data = sheets.filter(sheet => key(sheet.name) === 'SALARY COMPONENTS')
  const meta = sheets.filter(sheet => key(sheet.name) === key(metadataSheet))
  if (data.length !== 1 || meta.length !== 1)
    throw Error('Use the downloaded Bulk salary components workbook, with its original worksheet names.')
  const client = meta[0].rows.filter(row => row[0] === 'Client')
  if (client.length !== 1 || client[0][1] !== String(context.clientId))
    throw Error('This salary workbook belongs to another client. Download the selected client’s workbook.')
  const version = client[0][2], hasOriginalAmounts = version === '2'
  if ((!hasOriginalAmounts && version !== '1') || meta[0].headers.join('|') !== (hasOriginalAmounts ? 'Type|ID|Value|Original amounts' : 'Type|ID|Value'))
    throw Error('The salary workbook format is invalid. Download it again.')
  const originalEmployees = new Map<string, { templateId: string; amounts: string }>(), originalColumns = new Map<string, string>()
  for (const row of meta[0].rows) {
    if (row[0] === 'Employee') {
      if (originalEmployees.has(row[1])) throw Error('The workbook employee context is duplicated. Download it again.')
      originalEmployees.set(row[1], { templateId: row[2] || '', amounts: row[3] || '' })
    }
    if (row[0] === 'Component') {
      if (originalColumns.has(key(row[2] || ''))) throw Error('The workbook component context is duplicated. Download it again.')
      originalColumns.set(key(row[2] || ''), row[1])
    }
  }
  const sheet = filterEmployeeSummaryRows(data[0]).sheet
  const model = employeeSalaryComponentsModel({ ...context, employees: context.employees.filter(employee => originalEmployees.has(String(employee.id))) })
  const headers = sheet.headers.map(key)
  if (new Set(headers).size !== headers.length) throw Error('A column is repeated in the uploaded workbook.')
  const identity = identityHeaders.map(header => headers.indexOf(key(header)))
  if (identity.some(index => index < 0)) throw Error('Keep the Employee ID, Employee Code and Employee Name columns.')
  const currentColumns = new Map(model.columns.map(column => [column.id, column]))
  const inputs = sheet.headers.flatMap((header, index) => {
    if (identity.includes(index)) return []
    const id = originalColumns.get(key(header)), column = id ? currentColumns.get(id) : undefined
    // Older exports may contain a real component formerly displayed as Monthly CTC.
    const legacyCtcName = id !== undefined && key(header) === key(monthlyCtcColumn.name)
      && key(model.components.get(id)?.name || '') === key(header)
    if (!column || (key(column.name) !== key(header) && !legacyCtcName))
      throw Error(`"${header}" is no longer an editable salary input. Download the current workbook.`)
    return [{ ...column, index }]
  })
  if (!inputs.length) throw Error('Keep at least one employee salary input column.')
  const employees = new Map(model.employees.map(employee => [String(employee.id), employee]))
  const seen = new Set<number>(), rows: string[][] = []
  let unchangedRows = 0
  for (const [index, values] of sheet.rows.entries()) {
    if (!values.some(value => value.trim())) continue
    const rowNumber = sheet.sourceRowNumbers?.[index] || index + 2
    const id = values[identity[0]]?.trim() || '', code = values[identity[1]]?.trim() || ''
    const employee = employees.get(id)
    const original = originalEmployees.get(id)
    if (!employee || key(employee.employeeCode) !== key(code) || !original)
      throw Error(`Row ${rowNumber}: Employee ID and code must match an existing employee in this client. No new employee will be created.`)
    if (allowedEmployeeIds && !allowedEmployeeIds.has(employee.id))
      throw Error(`Row ${rowNumber}: ${code} is outside the selected employees. Update the selection or use a workbook downloaded for that scope.`)
    if (seen.has(employee.id)) throw Error(`Row ${rowNumber}: ${code} appears more than once. Keep one salary row per employee.`)
    seen.add(employee.id)
    const name = values[identity[2]]?.trim()
    if (name && key(name) !== key(`${employee.firstName} ${employee.lastName}`))
      throw Error(`Row ${rowNumber}: employee name does not match ${code}. Check that the salary amounts are on the correct row.`)
    const templateId = model.assignments.get(employee.id) || ''
    if (original.templateId !== templateId) throw Error(`Row ${rowNumber}: ${code} now has a different salary template. Download its current salary inputs.`)
    const allowed = model.byTemplate.get(templateId)
    let originalAmounts: Record<string, unknown> | undefined
    if (hasOriginalAmounts) {
      try {
        const parsed: unknown = JSON.parse(original.amounts)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
        originalAmounts = parsed as Record<string, unknown>
      } catch { throw Error(`Row ${rowNumber}: original salary amounts could not be read. Download the workbook again.`) }
    }
    const amounts = inputs.map(column => {
      const value = values[column.index]?.trim() || ''
      if (!value) return ''
      if (column.id === monthlyCtcColumn.id) {
        const monthly = resolveEmployeeCtc('', value, false)
        if (monthly.issues.length) throw Error(`Row ${rowNumber}, Monthly CTC: ${monthly.issues[0].message}`)
        if (monthly.annual === resolveEmployeeCtc('', savedMonthlyCtc(employee), false).annual) return ''
        const baseline = originalAmounts ? originalAmounts[column.id] : savedMonthlyCtc(employee)
        if (baseline === '') return value
        const originalCtc = resolveEmployeeCtc('', String(baseline ?? ''), false)
        if (!originalCtc.annual || originalCtc.issues.length)
          throw Error(`Row ${rowNumber}: original Monthly CTC could not be read. Download the workbook again.`)
        return monthly.annual === originalCtc.annual ? '' : value
      }
      if (!allowed?.has(column.id)) throw Error(`Row ${rowNumber}: ${column.name} is not an employee input in ${code}’s assigned template. Leave it blank.`)
      const units = parseEmployeeSalaryInputUnits(value)
      if (units === null)
        throw Error(`Row ${rowNumber}, ${column.name}: enter an amount from 0 to 1,000,000,000, without commas or currency symbols.`)
      // Older exports have no snapshot. Compare with the same current values their download used.
      const baseline = originalAmounts ? originalAmounts[column.id] : employeeSavedSalaryInput(employee, model.components.get(column.id)!)
      const baselineUnits = typeof baseline === 'number' ? parseEmployeeSalaryInputUnits(String(baseline)) : null
      if (baseline !== '' && baselineUnits === null) throw Error(`Row ${rowNumber}: original ${column.name} amount could not be read. Download the workbook again.`)
      if (units === baselineUnits) return ''
      return normalizeEmployeeSalaryAmount(value)
    })
    if (amounts.every(value => value === '')) { unchangedRows++; continue }
    rows.push([id, employee.employeeCode, templateId, 'Recurring', ...amounts])
  }
  if (!rows.length) return { file: null, unchangedRows }
  const blob = buildXlsxBlob([{ name: 'Employees', rows: [
    ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode', ...inputs.map(column => column.header)], ...rows,
  ] }])
  return { file: new File([blob], 'employee-salary-components-update.xlsx', { type: blob.type }), unchangedRows }
}
