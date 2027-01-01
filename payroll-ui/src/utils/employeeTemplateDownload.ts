import type { Component, Drop, Employee, Structure, WorkLocation, WorkflowApprover } from '../types/payroll'
import { employeeFieldValue, employeeImportDefinition, type EmployeeFieldExchange } from './employeeFields'
import { employeeMasterUpdateSalaryFields, employeeSalaryInputFields } from './employeeSalaryImport'
import { scopeSalaryTemplates } from './salaryTemplateContext'
import { firstSalaryRuleText, templateMoneyDigits } from './salaryTemplateInput'
import { calculateSalaryDetails } from './salary'
import { excelCurrencyRound, translatePayrollExcelFormula } from './payrollFormulaWorkbook'
import { parseImportPreviewSheets, type ImportPreviewSheet } from './importPreview'
import { buildXlsxBlob, type XlsxCell, type XlsxSheet } from './xlsx'
import type { BulkImportFieldDefinition, BulkImportOperation } from './smartBulkImport'
import { resolveEmployeeCtc } from './employeeCtc'

type DownloadOptions = {
  exchange: EmployeeFieldExchange; clientId: number; operation: BulkImportOperation; selectedFieldCodes?: string[]
  dropdowns?: Drop[]; template?: Structure; employees: Employee[]; locations: WorkLocation[]; managers: WorkflowApprover[]; templates: Structure[]; components: Component[]
}
const salaryHeader = (header: string) => /\[SALARY_INPUT:\d+\]$/i.test(header) || /^(annual|monthly)\s*ctc$/i.test(header.trim())
const headerKey = (header: string) => header.replace(/[\s_-]/g, '').toLowerCase()
const calculatedHeader = (header: string) => /\[SALARY_(?:CALC|PREVIEW):[^\]]+\]$/i.test(header.trim())
const columnLetter = (index: number) => { let text = ''; for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) text = String.fromCharCode(65 + (n - 1) % 26) + text; return text }
const sum = (values: string[]) => values.length ? `SUM(${values.join(',')})` : '0'

export const defaultSkillCategories = ['Highly skilled', 'Skilled', 'Semi-skilled', 'Unskilled']
const masterColumnLabels: Record<string, string> = {
  EmployeeCode: 'Employee Code', EmployeeName: 'Emp Name', UanNumber: 'UAN', EsicNumber: 'ESIC Number',
  DateOfJoining: 'DOJ', WorkLocation: 'Work Location', State: 'State', Designation: 'Designation',
  Gender: 'Gender', DateOfBirth: 'DOB', Grade: 'Employee Grade', EmployeeCategory: 'Skill Category', EmploymentType: 'Employee Type',
  EntryLevelCtc: 'Entry Level CTC', MonthlyCtc: 'Monthly CTC', BankAccountNo: 'Account No', Ifsc: 'IFSC Code',
  Mobile: 'Mobile No', WorkEmail: 'Email ID', Pan: 'PAN', Aadhaar: 'Aadhaar', ReportingManagerName: 'Reporting Manager Name',
  ReportingManagerEmail: 'Reporting Manager Email', ReportingManagerPhone: 'Reporting Manager Phone',
  TaxRegime: 'Tax Regime', TaxFinancialYear: 'Tax Financial Year',
}
export const employeeMasterUpdateDefaultFields = Object.keys(masterColumnLabels)
const identifierColumns = new Set(['EmployeeCode', 'EmployeeId', 'UanNumber', 'EsicNumber', 'Mobile', 'BankAccountNo', 'Ifsc', 'Pan', 'Aadhaar', 'ReportingManagerPhone', 'TaxFinancialYear'])
const flagField = (code: string) => code === 'Active' || code === 'PortalAccess'
const flagOptions = (column: number) => ({ column, options: ['TRUE', 'FALSE'] })
function employeeFlag(cell: string | undefined) {
  const text = cell?.trim().toUpperCase() ?? ''
  if (text === '1') return 'TRUE'
  if (text === '0') return 'FALSE'
  return text
}
const masterSalaryControlFields = new Set(['AnnualCtc', 'SalaryTemplate', 'SalaryTemplateId', 'SalaryJson'])

export const employeeMasterUpdateFields = (fields: BulkImportFieldDefinition[]) =>
  fields.filter(field => !masterSalaryControlFields.has(field.code))

export function completeEmployeeWorkbookFields(exchange: EmployeeFieldExchange, includeExisting: boolean) {
  const fields = employeeImportDefinition(exchange).fields
  const alternateIdentifiers = new Set(['SalaryJson', 'SalaryTemplate', 'WorkLocationId', 'ReportingManagerUserId'])
  return (includeExisting ? employeeMasterUpdateFields(fields) : fields.filter(field => field.code !== 'EntryLevelCtc'))
    .filter(field => !alternateIdentifiers.has(field.code)).map(field => field.code)
}

/** Workbook previews are never recurring employee inputs, even after Excel caches a result. */
export function stripEmployeeCalculatedColumns(sheet: ImportPreviewSheet): ImportPreviewSheet {
  const keep = sheet.headers.map((header, index) => calculatedHeader(header) ? -1 : index).filter(index => index >= 0)
  if (keep.length === sheet.headers.length) return sheet
  const rows = sheet.rows.map((row, index) => ({ values: keep.map(column => row[column] ?? ''), index }))
    .filter(row => row.values.some((value, index) => value.trim() && !['salarytemplateid', 'salaryeffectivefrom', 'salaryapplymode'].includes(headerKey(sheet.headers[keep[index]]))))
  return { ...sheet, headers: keep.map(index => sheet.headers[index]), rows: rows.map(row => row.values),
    ...(sheet.sourceRowNumbers ? { sourceRowNumbers: rows.map(row => sheet.sourceRowNumbers![row.index]) } : {}) }
}

function formulaPreview(template: Structure, components: Component[], fields: BulkImportFieldDefinition[], inputFields: BulkImportFieldDefinition[]) {
  if (new Set(template.lines.map(line => String(line.componentId))).size !== template.lines.length) throw Error('The saved salary template repeats a component. Review its formula dependencies before downloading.')
  const metadata = calculateSalaryDetails(0, components, template)
  if (metadata.some(row => row.error?.includes('Circular'))) throw Error('Circular salary formula dependency. Correct the saved template before downloading its Excel formulas.')
  const byId = new Map(components.map(component => [String(component.id), component])), editable = new Set(inputFields.map(field => field.code))
  const models = template.lines.filter(line => !editable.has(`SALARY_INPUT:${line.componentId}`)).map(line => {
    const component = byId.get(String(line.componentId)), calculation = metadata.find(row => String(row.component.id) === String(line.componentId))
    return { line, component, calculation, id: String(line.componentId), header: `${component?.name || 'Component ' + line.componentId} · Calculated [SALARY_CALC:${line.componentId}]` }
  })
  const indexes = new Map(fields.map((field, index) => [field.code, index]))
  const calculated = new Map(models.map((model, index) => [model.id, fields.length + index]))
  const selectedInput = new Map(inputFields.map(field => [field.code, field]))
  const warnings = new Map<string, string>()
  const codeToId = new Map(template.lines.map(line => [byId.get(String(line.componentId))?.code.toUpperCase() || '', String(line.componentId)]))
  const visiting = new Set<string>(), visited = new Set<string>()
  const visit = (id: string) => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw Error(`Circular salary formula dependency at ${byId.get(id)?.code || id}. Correct the saved template before downloading.`)
    visiting.add(id)
    const model = models.find(item => item.id === id)
    if (model) for (const token of (model.calculation?.source || '').toUpperCase().match(/\b[A-Z_][A-Z0-9_]*\b/g) || []) {
      const dependency = codeToId.get(token.replace(/_(?:MONTHLY|EARNED)$/, ''))
      if (dependency && calculated.has(dependency)) visit(dependency)
    }
    visiting.delete(id); visited.add(id)
  }
  models.forEach(model => visit(model.id))
  const expression = (model: typeof models[number], row: number) => {
    const ref = (code: string) => indexes.has(code) ? `$${columnLetter(indexes.get(code)!)}${row}` : undefined
    const tokens: Record<string, string> = {}, unavailable = new Map<string, string>()
    for (const line of template.lines) {
      const id = String(line.componentId), component = byId.get(id)
      if (!component?.active) continue
      const calculation = metadata.find(item => String(item.component.id) === id)
      let value: string
      if (calculated.has(id)) value = `$${columnLetter(calculated.get(id)!)}${row}`
      else {
        const input = ref(`SALARY_INPUT:${id}`), configured = calculation?.source || ''
        const literal = /^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)$/.test(configured) && Number.isFinite(Number(configured.replace(/,/g, ''))) && Number(configured.replace(/,/g, '')) >= 0 ? String(Number(configured.replace(/,/g, ''))) : undefined
        value = input ? `MAX(0,${excelCurrencyRound(`IF(${input}="",${literal ?? 'NA()'},${input})`, templateMoneyDigits(line, component))})` : 'NA()'
        if (!input) unavailable.set(component.code.toUpperCase(), 'Its editable input column was not selected; no employee amount was invented.')
        if (line.roundingMode?.trim() && !['TemplateRupee', 'TemplatePaise'].includes(line.roundingMode)) { value = 'NA()'; unavailable.set(component.code.toUpperCase(), 'Its input has a rounding override that needs native payroll calculation. Check it in the payroll simulator.') }
        if (calculation?.calculationType === 'Daily Rate' || selectedInput.get(`SALARY_INPUT:${id}`)?.description === 'Daily rate') {
          value = 'NA()'; unavailable.set(component.code.toUpperCase(), 'A daily rate needs payroll days to become a monthly amount. Check it in the payroll simulator.')
        }
      }
      for (const alias of [component.code.toUpperCase(), id]) { tokens[alias] = value; tokens[`${alias}_MONTHLY`] = value }
    }
    const annual = ref('AnnualCtc'), monthly = ref('MonthlyCtc')
    const monthlyValue = monthly ? `IF(${monthly}="",${annual ? `IF(${annual}="",NA(),${annual}/12)` : 'NA()'},${monthly})` : annual ? `IF(${annual}="",NA(),${annual}/12)` : 'NA()'
    tokens.CTC = monthlyValue; tokens.MONTHLY_CTC = monthlyValue
    tokens.ANNUAL_CTC = annual ? `IF(${annual}="",${monthly ? `IF(${monthly}="",NA(),${monthly}*12)` : 'NA()'},${annual})` : monthly ? `IF(${monthly}="",NA(),${monthly}*12)` : 'NA()'
    const position = metadata.findIndex(item => String(item.component.id) === model.id)
    const prior = metadata.slice(0, Math.max(0, position)).filter(item => ['Earning', 'Reimbursement'].includes(item.component.category) && item.component.componentRole !== 'Information')
    const priorValues = prior.map(item => tokens[item.component.code.toUpperCase()] || 'NA()')
    tokens.EARNINGS_BEFORE_THIS = sum(priorValues); tokens.MONTHLY_EARNINGS_BEFORE_THIS = tokens.EARNINGS_BEFORE_THIS
    tokens.FIXED_EARNINGS = sum(prior.filter(item => item.component.payType === 'Fixed Pay').map(item => tokens[item.component.code.toUpperCase()] || 'NA()')); tokens.FIXED_EARNINGS_BEFORE_THIS = tokens.FIXED_EARNINGS
    const source = model.calculation?.source || firstSalaryRuleText(model.line.formula, model.line.value, model.component?.formula, model.component?.value)
    let result = 'NA()'
    try {
      if (!model.component?.active || !model.calculation) throw Error('The configured component master is missing or inactive. Review the saved template.')
      if (model.line.roundingMode?.trim() && !['TemplateRupee', 'TemplatePaise'].includes(model.line.roundingMode)) throw Error('This component has a rounding override that needs native payroll calculation. Check it in the payroll simulator.')
      if (model.calculation.calculationType === 'Slab Based') throw Error('This slab needs native payroll context. Check it in the payroll simulator.')
      if (/\b(?:PAYROLL_DAYS|TOTAL_DAYS|WORKING_DAYS|PRESENT_DAYS|PAYABLE_DAYS|LOP_DAYS|GROSS|GROSS_EARNED|EARNED_EARNINGS_BEFORE_THIS|[A-Z_][A-Z0-9_]*_EARNED|LOCATION_[A-Z0-9_]+)\b/i.test(source))
        throw Error('Attendance, earned wages or location context is unavailable in Employee Master. Check this rule in the payroll simulator.')
      const missing = [...unavailable].find(([code]) => new RegExp(`\\b${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:_MONTHLY)?\\b`, 'i').test(source))
      if (missing) throw Error(missing[1])
      result = model.calculation.calculationType === 'Residual / Balancing' && !/SUM\s*\(/i.test(source)
        ? `MAX(0,${translatePayrollExcelFormula(model.line.baseComponent || model.component.baseComponent || 'MONTHLY_CTC', tokens)}-${tokens.EARNINGS_BEFORE_THIS})`
        : translatePayrollExcelFormula(source, tokens)
      if (annual && monthly && (/\b(?:CTC|MONTHLY_CTC|ANNUAL_CTC)\b/i.test(source) || model.calculation.calculationType === 'Residual / Balancing')) {
        const inconsistent = `IF(AND(${annual}<>"",${monthly}<>""),ABS(ROUND(${annual}/12,2)-${monthly})>0.000001,FALSE)`
        result = `IF(${inconsistent},NA(),${result})`
      }
    } catch (error) { warnings.set(model.id, error instanceof Error ? error.message : 'This rule needs the native payroll simulator; no result was guessed.') }
    const material = fields.filter(field => field.code !== 'SalaryTemplateId' && field.code !== 'SalaryEffectiveFrom').map(field => ref(field.code)!)
    const assignment = ref('SalaryTemplateId')
    const empty = material.length ? `NOT(OR(${material.map(cell => `LEN(${cell}&"")>0`).join(',')}))` : 'TRUE'
    const guard = [empty, ...(assignment ? [`AND((${assignment}&"")<>"",(${assignment}&"")<>"${template.id}")`] : [])]
    const formula = `IF(OR(${guard.join(',')}),"",MAX(0,${excelCurrencyRound(result, model.component && templateMoneyDigits(model.line, model.component))}))`
    if (formula.length > 8192) { warnings.set(model.id, 'This formula exceeds Excel’s supported formula length. Check it in the payroll simulator.'); return `IF(OR(${guard.join(',')}),"",NA())` }
    return formula
  }
  return { models, warnings, expression }
}

function selectedTemplate(options: DownloadOptions): Structure | undefined {
  const chosen = options.template
  if (!chosen) return undefined
  const allowed = (template: Structure) => template.active === true && Number.isSafeInteger(template.id) && template.id > 0 && template.lines.length > 0
  const current = scopeSalaryTemplates(options.templates, options.clientId).find(template => template.id === chosen.id)
  if (!allowed(chosen) || !scopeSalaryTemplates([chosen], options.clientId).length || !current || !allowed(current)
    || chosen.clientId !== current.clientId || JSON.stringify(chosen.lines) !== JSON.stringify(current.lines))
    throw Error('The selected salary template is no longer active or does not belong to this client. Refresh and select its saved template again.')
  return current
}

function savedInputs(employee: Employee): Record<string, unknown> {
  if (employee.salaryComponents && Object.keys(employee.salaryComponents).length) return employee.salaryComponents
  try {
    const values: unknown = JSON.parse(employee.salaryJson || '{}')
    if (values && typeof values === 'object' && !Array.isArray(values)) return values as Record<string, unknown>
  } catch { /* Missing and malformed saved inputs must never become defaults. */ }
  throw Error(`${employee.employeeCode}: saved salary inputs could not be read. Review the employee salary record before exporting.`)
}

function savedInput(employee: Employee, component: Component | undefined, values: Record<string, unknown>, id: string) {
  if (Object.hasOwn(values, id)) return String(values[id] ?? '')
  const aliases = component ? Object.keys(values).filter(key => key.toUpperCase() === component.code.toUpperCase()) : []
  if (new Set(aliases.map(key => String(values[key] ?? ''))).size > 1)
    throw Error(`${employee.employeeCode}: ${component?.name} has conflicting saved input aliases. Review its salary record before exporting.`)
  return aliases.length ? String(values[aliases[0]] ?? '') : ''
}

export function buildEmployeeTemplateDownload(options: DownloadOptions): { sheets: XlsxSheet[]; fieldCount: number } {
  if (!Number.isSafeInteger(options.clientId) || options.clientId <= 0) throw Error('Select a client before downloading the employee template.')
  const operation = options.operation === 'update' || options.operation === 'upsert' ? options.operation : 'insert'
  if (operation === 'update' || !options.template) {
    const template = selectedTemplate(options)
    const definition = employeeImportDefinition(options.exchange)
    const baseFields = operation === 'update' ? employeeMasterUpdateFields(definition.fields) : definition.fields
    const salaryInputs = template ? employeeMasterUpdateSalaryFields(template, options.components) : []
    const available = new Map([...baseFields, ...salaryInputs].map(field => [field.code, field]))
    const selected = options.selectedFieldCodes ?? employeeMasterUpdateDefaultFields
    const required = baseFields.filter(field => field.required && (!field.requiredForNew || operation !== 'update')).map(field => field.code)
    const codes = new Set(['EmployeeCode', ...selected, ...required])
    const includesInputs = [...codes].some(code => code.startsWith('SALARY_INPUT:') && available.has(code))
    if (includesInputs) codes.delete('EntryLevelCtc')
    const fields = [...codes].flatMap(code => available.get(code) ?? [])
    const headers = fields.map(field => masterColumnLabels[field.code] ?? field.header)
    if (includesInputs) headers.push('Salary Template Id')
    if (headers.length > 16384) throw Error('The employee template has too many columns for Excel. Select fewer fields.')

    const components = new Map(options.components.map(component => [String(component.id), component]))
    const rows = (operation === 'update' ? options.employees : []).filter(employee => employee.clientId === options.clientId && employee.isActive !== false).map(employee => {
      const matchesTemplate = template && String(employee.salaryStructureId) === String(template.id)
      const inputs = includesInputs && matchesTemplate ? savedInputs(employee) : {}
      const row: XlsxCell[] = fields.map(field => {
        if (field.code.startsWith('SALARY_INPUT:')) {
          const id = field.code.slice('SALARY_INPUT:'.length)
          return matchesTemplate ? savedInput(employee, components.get(id), inputs, id) : ''
        }
        const value = options.exchange.values[employee.id]?.[field.code]
          ?? employeeFieldValue(employee, field.code, options.locations, options.managers, options.templates)
        // Bank accounts and employee codes are identifiers. Preserve leading zeroes.
        return ['MonthlyCtc', 'EntryLevelCtc'].includes(field.code) && value && /^\d{1,12}(?:\.\d{1,2})?$/.test(value) ? Number(value) : value
      })
      if (includesInputs) row.push(matchesTemplate ? String(template.id) : '')
      return row
    })
    const skills = [...new Set([...defaultSkillCategories, ...(options.dropdowns ?? []).filter(item => item.type === 'Employee Category'
      && item.isActive && (!item.clientId || item.clientId === options.clientId)).map(item => item.value)])]
    return { fieldCount: headers.length, sheets: [{
      name: 'Employees', rows: [headers, ...rows], freezeRows: 1, styleHeaderRow: true,
      columnOptions: fields.flatMap((field, column) => flagField(field.code) ? [flagOptions(column)]
        : field.code === 'EmployeeCategory' ? [{ column, options: skills }] : field.code === 'TaxRegime' ? [{ column, options: ['Old', 'New'] }] : []),
      textColumns: fields.flatMap((field, index) => identifierColumns.has(field.code) || flagField(field.code) ? [index] : []),
      columnWidths: headers.map(header => Math.min(40, Math.max(17, header.length + 3))),
      ...(includesInputs ? { hiddenColumns: [headers.length - 1] } : {}),
    }] }
  }
  const template = selectedTemplate(options), base = employeeImportDefinition(options.exchange)
  const inputs = template ? employeeSalaryInputFields(template, options.components) : []
  const available = template ? [...base.fields.filter(field => !['SalaryJson', 'SalaryTemplate', 'EntryLevelCtc'].includes(field.code)), ...inputs] : base.fields
  const requested = options.selectedFieldCodes ? new Set(options.selectedFieldCodes) : undefined
  let fields = available.filter(field => !requested || requested.has(field.code) || field.required)
  const recurring = !!template
  if (template) fields = fields.filter(field => !['SalaryTemplateId', 'SalaryEffectiveFrom', 'SalaryApplyMode'].includes(field.code))
  if (recurring) {
    const id = base.fields.find(field => field.code === 'SalaryTemplateId')!
    fields = [...fields, id]
  }
  fields = fields.filter((field, index) => fields.findIndex(other => other.code === field.code) === index)
  const preview = template ? formulaPreview(template, options.components, fields, inputs) : undefined
  const previewFormulas = preview?.models.map(model => preview.expression(model, 2)) || []
  const headers = [...fields.map(field => field.header), ...(preview?.models.map(model => model.header) || [])]
  if (headers.length > 16384) throw Error('The employee template has too many columns for Excel. Select fewer editable fields.')
  const preparedRows: XlsxCell[][] = (preview?.models.length ? [fields.map(() => '')] : []).map((row, index) => [
    ...row, ...(preview?.models.map(model => ({ value: '', type: 'text' as const, style: 'currency' as const, formula: preview.expression(model, index + 2) })) || [])
  ])
  const instructions: XlsxSheet['rows'] = [
    ['Mode', operation],
    ['Rule', operation === 'insert' ? 'Only new Employee Codes are accepted.' : 'Existing Employee Codes update; new codes insert.'],
    ['Selected fields', fields.map(field => field.header).join(', ')], ['Client Id', String(options.clientId)],
    ...(template ? [['Salary Template Id', String(template.id)], ['Salary Template', template.name]] : []),
    ...(recurring ? [
      ['Salary inputs', 'Only saved employee monthly amounts or daily rates are editable. Blank keeps saved values; explicit 0 means zero. Calculated columns are monthly previews, never imported employee amounts.'],
      ['Basic Pay', 'Salary inputs become recurring amounts when imported. Retain each existing employee’s Salary Template Id.'],
      ['CTC', 'Edit Annual CTC or Monthly CTC and clear the other value. Preview derives the other frequency; supplied amounts must agree.'],
      ['Excel formulas', 'Fill an employee or salary input in the blank table row. Calculated columns recalculate and extend with the Excel table. Missing inputs or unavailable attendance/location context show #N/A; check those rules in the payroll simulator.'],
      ['References', 'Template formulas and original employee salary JSON are reference-only and are not imported.']
    ] : [])
  ]
  const sheets: XlsxSheet[] = [{ name: 'Employees', freezeRows: 1, freezeColumns: 2, headerRowHeight: 72, styleHeaderRow: true,
    columnOptions: fields.flatMap((field, column) => flagField(field.code) ? [flagOptions(column)] : []),
    textColumns: fields.flatMap((field, index) => identifierColumns.has(field.code) || flagField(field.code) ? [index] : []),
    columnWidths: headers.map(header => /\[SALARY_(?:INPUT|CALC|PREVIEW):/i.test(header) ? 36 : Math.min(40, Math.max(20, header.length + 3))), rows: [headers, ...preparedRows],
    ...(preview?.models.length ? { table: { name: 'EmployeeSalaryInputs', columns: headers.map((name, index) => ({ name, ...(index >= fields.length ? { formula: previewFormulas[index - fields.length] } : {}) })) } } : {})
  }, { name: 'Instructions', rows: instructions }]
  if (template) {
    const editable = new Set(inputs.map(field => field.code))
    const components = new Map(options.components.map(component => [String(component.id), component]))
    sheets.push({ name: 'References', rows: [
      ['Component ID', 'Component code', 'Component name', 'Template rule (reference only)', 'Employee input', 'Calculated preview note'],
      ...template.lines.map(line => {
        const component = components.get(String(line.componentId))
        return [String(line.componentId), component?.code ?? '', component?.name ?? '', firstSalaryRuleText(line.formula, line.value, component?.formula, component?.value),
          editable.has(`SALARY_INPUT:${line.componentId}`) ? inputs.find(field => field.code === `SALARY_INPUT:${line.componentId}`)?.description ?? '' : 'Calculated / reference only',
          preview?.warnings.get(String(line.componentId)) || '']
      })
    ] })
  }
  return { sheets, fieldCount: headers.length }
}

// An existing-data workbook contains active employees only. Never interpret its TRUE rows as rehire requests.
export async function prepareEmployeeDeactivations(file: File, clientId: number, employees: readonly Employee[]) {
  const sheets = await parseImportPreviewSheets(file)
  for (const source of sheets) {
    if (headerKey(source.name) !== 'references' || headerKey(source.headers[0] ?? '') !== 'referencetype') continue
    const client = source.rows.find(row => headerKey(row[0] ?? '') === 'client')
    if (client && Number(client[1]) !== clientId) throw Error('This workbook belongs to another client.')
  }
  const matches = sheets.filter(sheet => headerKey(sheet.name) === 'employees')
  if (matches.length !== 1) throw Error('Use the Employees sheet downloaded with Include existing data.')
  const sheet = matches[0]
  const column = (label: string) => {
    const indexes = sheet.headers.flatMap((header, i) => headerKey(header) === headerKey(label) ? [i] : [])
    if (indexes.length !== 1) throw Error(`Expected one ${label} column. Download with Include existing data.`)
    return indexes[0]
  }
  const id = column('Employee ID'), code = column('Employee Code'), active = column('Active')
  const byId = new Map(employees.filter(e => e.clientId === clientId).map(e => [String(e.id), e]))
  const seen = new Set<string>()
  const rows = [['Employee ID', 'Employee Code', 'Active']]
  for (const [i, row] of sheet.rows.entries()) {
    const flag = employeeFlag(row[active])
    if (!flag) continue
    const line = sheet.sourceRowNumbers?.[i] ?? i + 2
    if (!['TRUE', 'FALSE'].includes(flag)) throw Error(`Row ${line} · Active must be TRUE or FALSE.`)
    const key = row[id]?.trim(), employee = byId.get(key)
    if (!employee || !row[code]?.trim() || employee.employeeCode.trim().toUpperCase() !== row[code].trim().toUpperCase())
      throw Error(`Row ${line} · Check the employee ID and code against the selected client.`)
    if (seen.has(key)) throw Error(`Row ${line} · Duplicate employee. Keep only one row per employee.`)
    seen.add(key)
    if (employee.isActive && flag === 'FALSE') rows.push([key, employee.employeeCode, 'FALSE'])
  }
  if (rows.length === 1) throw Error('No active employees were marked FALSE. No changes to review.')
  return new File([buildXlsxBlob([{ name: 'Employees', rows }])], 'employee-deactivations.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/** Normalize employee bulk uploads to recurring Basic Pay, including old dated spreadsheet exports. */
export async function prepareEmployeeTemplateUpload(file: File, context?: { templateId: string }, operation: BulkImportOperation = 'update', existingEmployeeCodes: readonly string[] = [], updateEmployees: readonly Employee[] = []): Promise<File> {
  if (context && !/^[1-9]\d*$/.test(context.templateId))
    throw Error('Select a saved salary template before reviewing the HRMS template.')
  const sheets = await parseImportPreviewSheets(file), canonical = sheets.filter(sheet => sheet.name.trim().toLowerCase() === 'employees')
  if (!canonical.length && file.name.toLowerCase().endsWith('.csv') && sheets.length === 1) canonical.push(sheets[0])
  if (canonical.length !== 1) {
    if (!context) return file
    throw Error('Upload one canonical Employees worksheet, or use Map any spreadsheet for a different layout.')
  }
  const sheet = canonical[0], cleaned = stripEmployeeCalculatedColumns(sheet)
  const keep = cleaned.headers.map((header, index) => ['salaryeffectivefrom', 'salaryapplymode'].includes(headerKey(header)) ? -1 : index).filter(index => index >= 0)
  const canonicalHeaders: Record<string, string> = { salarytemplateid: 'Salary Template Id', annualctc: 'Annual CTC', monthlyctc: 'Monthly CTC',
    empname: 'Employee Name', uan: 'UAN Number', doj: 'Date Of Joining', dob: 'Date Of Birth', employeegrade: 'Grade', skillcategory: 'Employee Category',
    accountno: 'Bank Account No', ifsccode: 'IFSC', mobileno: 'Mobile', emailid: 'Work Email', ctcmonthly: 'Monthly CTC' }
  const headers = keep.map(index => canonicalHeaders[headerKey(cleaned.headers[index])] ?? cleaned.headers[index])
  const rows = cleaned.rows.map(row => keep.map(index => row[index] ?? ''))
  const index = (name: string) => headers.findIndex(header => headerKey(header) === headerKey(name))
  if (headers.filter(header => headerKey(header) === 'salarytemplateid').length > 1)
    throw Error('The Employees worksheet has duplicate Salary Template Id columns. Review its headers before importing.')
  const idColumn = index('Salary Template Id'), codeColumn = index('Employee Code'), employeeIdColumn = index('Employee ID')
  const flags = [index('Active'), index('Portal Access')].filter(column => column >= 0)
  const full = index('Employee Name'), first = index('First Name'), last = index('Last Name')
  const seenHeaders = new Set<string>()
  for (const header of headers) {
    const key = headerKey(header)
    if (key && seenHeaders.has(key)) throw Error(`The Employees worksheet has duplicate ${header} columns. Keep one column per field.`)
    seenHeaders.add(key)
  }
  const existing = new Set(existingEmployeeCodes.map(code => code.trim().toUpperCase()))
  const componentColumns = headers.flatMap((header, column) => /\[SALARY_INPUT:\d+\]$/i.test(header.trim()) ? [column] : [])
  const salaryColumns = headers.flatMap((header, column) => salaryHeader(header) ? [column] : [])
  const masterSheet = !componentColumns.length && idColumn < 0 && !cleaned.headers.some(header => ['salaryeffectivefrom','salaryapplymode'].includes(headerKey(header)))
    && ['Employee Name', 'Entry Level CTC', 'Tax Regime', 'Reporting Manager Name'].some(header => index(header) >= 0)
  const monthlyColumn = index('Monthly CTC'), annualColumn = index('Annual CTC')
  const currentEmployees = new Map(updateEmployees.map(employee => [employee.employeeCode.trim().toUpperCase(), employee]))
  let changed = cleaned !== sheet || keep.length !== cleaned.headers.length || keep.some((column, offset) => cleaned.headers[column] !== headers[offset])
  if (masterSheet && (monthlyColumn >= 0 || annualColumn >= 0) && index('Entry Level CTC') < 0) {
    headers.push('Entry Level CTC')
    changed = true
  }
  for (const [offset, row] of rows.entries()) {
    const rowNumber = cleaned.sourceRowNumbers?.[offset] ?? offset + 2
    const material = row.some((value, column) => value.trim() && column !== idColumn)
    if (!material) continue
    for (const column of flags) {
      const flag = employeeFlag(row[column])
      if (flag !== row[column]) { row[column] = flag; changed = true }
    }
    const employee = operation === 'insert' ? undefined : currentEmployees.get(row[codeColumn]?.trim().toUpperCase())
    if (employee && (!row[employeeIdColumn]?.trim() || row[employeeIdColumn].trim() === String(employee.id))) {
      // The full workbook exports both name formats. Keep the edited one when the other still mirrors the saved employee.
      if (full >= 0 && first >= 0 && last >= 0 && row[full]?.trim()) {
        const savedFirst = employee.firstName?.trim() ?? '', savedLast = employee.lastName?.trim() ?? ''
        const saved = `${savedFirst} ${savedLast}`.trim()
        const split = `${row[first].trim()} ${row[last].trim()}`.trim()
        if (saved && row[full].trim() !== split) {
          if (row[full].trim() === saved) { row[full] = ''; changed = true }
          else if (row[first].trim() === savedFirst && row[last].trim() === savedLast) {
            row[first] = ''; row[last] = ''; changed = true
          }
        }
      }
      if (monthlyColumn >= 0 && row[monthlyColumn]?.trim() && !row[annualColumn]?.trim()) {
        const incoming = resolveEmployeeCtc('', row[monthlyColumn], false)
        const currentMonthly = resolveEmployeeCtc(String(employee.annualCtc), '').monthly
        if (!incoming.issues.length && currentMonthly && resolveEmployeeCtc(incoming.annual, '').monthly === currentMonthly) {
          row[monthlyColumn] = ''
          changed = true
        }
      }
    }
    if (masterSheet) continue
    const explicit = row[idColumn]?.trim() || ''
    const hasComponentAmount = componentColumns.some(column => row[column]?.trim())
    const hasSalary = salaryColumns.some(column => row[column]?.trim())
    const isNew = operation === 'insert' || operation === 'upsert' && !row[employeeIdColumn]?.trim() && !existing.has(row[codeColumn]?.trim().toUpperCase() || '')
    const useTemplate = hasComponentAmount || isNew ? explicit || context?.templateId : undefined
    if (explicit && !useTemplate) { row[idColumn] = ''; changed = true }
    if (!hasSalary && (!isNew || !useTemplate)) {
      continue
    }
    if (!useTemplate && hasComponentAmount)
      throw Error(`Employees row ${rowNumber}: choose the saved salary template for these inputs.`)
    if (useTemplate && explicit && context && explicit !== context.templateId)
      throw Error(`Employees row ${rowNumber}: Salary Template Id ${explicit} differs from the selected template ${context.templateId}. Review that row’s saved assignment; it was not overwritten.`)
    if (useTemplate && index('Salary Template Id') < 0) headers.push('Salary Template Id')
    if (index('Salary Apply Mode') < 0) headers.push('Salary Apply Mode')
    if (useTemplate) row[index('Salary Template Id')] = useTemplate
    row[index('Salary Apply Mode')] = 'Recurring'
    changed = true
  }
  if (!changed) return file
  const output = sheets.map(source => ({ name: source === sheet ? 'Employees' : source.name, rows: source === sheet ? [headers, ...rows] : [source.headers, ...source.rows] }))
  const name = file.name.toLowerCase().endsWith('.xlsx') ? file.name : file.name.replace(/\.[^.]+$/, '') + '.xlsx'
  return new File([buildXlsxBlob(output)], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
