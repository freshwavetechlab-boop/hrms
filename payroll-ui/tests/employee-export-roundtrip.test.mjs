import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
function load(file, imports = {}) {
  const exports = {}
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, name => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected dependency ${name}`)
    return imports[name]
  })
  return exports
}
const xlsx = load('../src/utils/xlsx.ts')
const ctc = load('../src/utils/employeeCtc.ts')
const input = load('../src/utils/salaryTemplateInput.ts')
const salaryImport = load('../src/utils/employeeSalaryImport.ts', { './salaryTemplateInput': input, './employeeCtc': ctc })
const context = load('../src/utils/salaryTemplateContext.ts')
const templates = load('../src/utils/employeeSalaryTemplate.ts', { './salaryTemplateContext': context })
const definitions = load('../src/config/bulkImportDefinitions.ts')
const mapping = load('../src/utils/smartBulkImport.ts', { './xlsx': xlsx, './employeeCtc': ctc })
const dates = load('../src/utils/employeeImportDate.ts')
const preview = load('../src/utils/importPreview.ts')

test('clear optional cells removes both duplicates and invalid formats, while keeping keys, names, pay and source rows', () => {
  const issues = load('../src/utils/employeeImportIssues.ts', { './importPreview': preview, './xlsx': xlsx })
  const original = [['SYN001', 'One', '9876543210', 'BAD', '4', 'Central', '5000'],
    ['SYN002', 'Two', '9876543210', 'ABCDE1234Z', '3', 'South', '0'], ['SYN003', 'Three', '', '', '', '', '']]
  const before = structuredClone(original)
  const cleaned = issues.clearEmployeeConflictCells(original, [{ rowNumber: 2, clearableColumns: [2, 3, 4] },
    { rowNumber: 3, clearableColumns: [2] }, { rowNumber: 4, clearableColumns: null }])
  assert.equal(cleaned.count, 4)
  assert.deepEqual(cleaned.rows[0], ['SYN001', 'One', '', '', '', 'Central', '5000'])
  assert.deepEqual(cleaned.rows[1], ['SYN002', 'Two', '', 'ABCDE1234Z', '3', 'South', '0'])
  assert.equal(cleaned.rows[2], original[2])
  assert.deepEqual(original, before)
})

test('an exception after confirmation exports the original row once and puts every reason in Findings', () => {
  let sheets
  const issues = load('../src/utils/employeeImportIssues.ts', { './importPreview': preview, './xlsx': { downloadXlsx: (_, value) => { sheets = value } } })
  const headers = ['Employee Code', 'First Name', 'Work Location Id', 'Work Location', 'Skill Category']
  const source = ['SYN041', 'Forty One', '77', 'Central', 'Custom']
  const exceptions = issues.employeeJobExceptions(['Employees row 42: Work Location Id — The ID changed.',
    'Employees row 42: Employee Category — This value is inactive.', 'A service is unavailable.'])
  issues.downloadEmployeeIssueRows(headers, new Map([[42, source]]), exceptions)
  assert.deepEqual(sheets[0].rows, [headers, source])
  assert.deepEqual(sheets[1].rows.slice(1).map(row => row.map(cell => cell.value ?? cell)),
    [[2, 'Work Location Id', 'The ID changed.', 42], [2, 'Skill Category', 'This value is inactive.', 42]])
})
let downloaded
const fields = load('../src/utils/employeeFields.ts', {
  '../config/bulkImportDefinitions': definitions, '../services/apiClient': {}, './employeeCtc': ctc,
  './employeeSalaryTemplate': templates, './employeeSalaryImport': salaryImport,
  './xlsx': { ...xlsx, downloadXlsx: (_, sheets) => { downloaded = sheets } },
})
const component = (id, code, method = 'Fixed Amount') => ({ id, code, name: code, active: true, calculationType: method })
const components = [component(1, 'BASIC', 'Formula'), component(2, 'HRA'), component(3, 'PHONE'), component(4, 'RATE', 'Daily Rate'), component(5, 'PF', 'Formula'), component(6, 'MISSING')]
const template = { id: 81, clientId: '42', name: 'Synthetic Main', active: true, lines: [
  { componentId: '1', value: '0' }, { componentId: '2', value: '0' }, { componentId: '3', value: '100' },
  { componentId: '4', value: '0' }, { componentId: '5', formula: 'BASIC * 12%' }, { componentId: '6', value: '777' },
] }
const employee = { id: 15, clientId: 42, employeeCode: 'SYNTHETIC-015', firstName: 'Example', lastName: '',
  salaryStructureId: '81', annualCtc: 300000, salaryComponents: { '1': 13000, BASIC: 12000, '2': 5000, '3': 0, '4': 123.4567, '5': 1560 },
  salaryJson: '{"1":13000,"BASIC":12000,"2":5000,"3":0,"4":123.4567,"5":1560}', personalDetails: {}, paymentDetails: {}, isActive: true, portalAccess: false }

function pagePreview(parseImportPreviewSheets) {
  // Exercise the actual EmployeePage parse/validation/review-file functions,
  // without mounting the app, calling a server or importing an employee.
  const source = ts.createSourceFile('EmployeePage.tsx', read('../src/pages/EmployeePage.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const names = new Set(['parseEmployeePreviewData', 'previewCell', 'importNorm', 'employeeClientIdFromSheets',
    'validateEmployeePreviewSheet', 'employeeSheetPreviewRules', 'employeePreviewFile', 'previewDate'])
  const functions = source.statements.filter(statement => ts.isFunctionDeclaration(statement) && names.has(statement.name?.text)).map(statement => statement.getText(source))
  assert.equal(functions.length, names.size)
  const code = ts.transpileModule(functions.join('\n') + '\nexport { parseEmployeePreviewData, employeePreviewFile }',
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  // This legacy-export fixture has no calculated preview columns. Formula
  // template stripping is exercised with the real helper in its XLSX suite.
  const deps = { parseImportPreviewSheets, stripEmployeeCalculatedColumns: sheet => sheet, filterEmployeeSummaryRows: mapping.filterEmployeeSummaryRows, validateImportPreview: preview.validateImportPreview, ...ctc,
    employeeSalaryImportIssues: salaryImport.employeeSalaryImportIssues, ...dates, buildXlsxBlob: xlsx.buildXlsxBlob }
  const exports = {}
  new Function('exports', 'deps', `const {${Object.keys(deps).join(',')}}=deps;\n${code}`)(exports, deps)
  return exports
}
const fileOf = sheets => new File([xlsx.buildXlsxBlob(sheets)], 'synthetic-employee.xlsx')
const column = (headers, code) => headers.findIndex(header => header.endsWith(`[${code}]`))
const rowObject = sheet => Object.fromEntries(sheet.headers.map((header, index) => [header, sheet.rows[0][index]]))

test('employee findings identify each conflicting field and remap duplicate references to the downloaded sheet', async () => {
  const headers = ['Employee Code', 'Mobile', 'Work Email', 'Aadhaar', 'PAN', 'Bank Account No']
  const source = [
    { rowNumber: 1, values: headers },
    { rowNumber: 2, values: ['CLEAR'] },
    { rowNumber: 5, values: ['SYN005', '', 'wrong', '', '', '001234567890123456'] },
    { rowNumber: 9, values: ['SYN009', '', '', '', '', '0'] }
  ]
  let sheets
  const issues = load('../src/utils/employeeImportIssues.ts', {
    './importPreview': { parseImportSourceSheets: async () => [{ name: 'Employees', rows: source }] },
    './xlsx': { downloadXlsx: (_, result) => { sheets = result } }
  })
  const blocked = (rowNumber, ...blockingReasons) => ({ rowNumber, sheet: 'Employees', matchStatus: 'Blocked', blockingReasons })
  const review = { rows: [
    blocked(9, 'Aadhaar is also supplied on workbook row(s) 5. One person must not be inserted or updated twice.'),
    blocked(5, 'Aadhaar is also supplied on workbook row(s) 9. One person must not be inserted or updated twice.',
      'Identifiers point to different employees (SYN001: Mobile, Work email; SYN003: PAN).',
      'Bank Account belongs to employee SYN002, not SYN005.')
  ] }
  issues.includeEmployeePreviewIssues(review, [{ rowNumber: 5, column: 'Work Email', message: 'Work Email must be a valid email address.' }])
  await issues.downloadEmployeeIssues(new File([], 'source.xlsx'), review.rows)
  assert.deepEqual(sheets.map(sheet => sheet.name), ['Employees', 'Findings'])
  assert.deepEqual(sheets[0].rows, [headers, source[2].values, source[3].values])
  const findings = sheets[1].rows.slice(1).map(row => row.map(cell => cell.value ?? cell))
  assert.deepEqual(findings.map(row => row[1]), ['Aadhaar', 'Mobile', 'Work Email', 'PAN', 'Bank Account No', 'Work Email', 'Aadhaar'])
  assert.match(findings[0][2], /Employees row 3\b/)
  assert.match(findings.at(-1)[2], /Employees row 2\b/)
  assert.match(findings[2][2], /SYN001/)
  assert.match(findings[5][2], /name@example.com/)
  assert.deepEqual(findings.at(-1).filter(value => typeof value === 'number'), [3, 9])
  await assert.rejects(issues.downloadEmployeeIssues(new File([], 'missing.xlsx'), [blocked(8)]), /row 8/)
  const group = { rows: [{ rowNumber: 5 }, { rowNumber: 9 }] }
  source[2].values[1] = source[3].values[1] = '9000000001'
  await issues.downloadEmployeeIssues(new File([], 'duplicate.xlsx'), [{ ...blocked(9), duplicateGroup: group }])
  assert.equal(sheets[1].rows[1][1].value, 'Mobile')
  assert.match(sheets[1].rows[1][2].value, /original import row 5/)
})

test('actual employee page parser excludes canonical TOTAL but retains identity and zero without a browser or server', async () => {
  const source = { name: 'Employees', headers: ['Employee Code', 'First Name', 'Annual CTC'], rows: [['SYN001', 'Synthetic', '0'], ['', 'TOTAL', '1000']] }
  const before = structuredClone(source)
  const page = pagePreview(async () => [source])
  const result = await page.parseEmployeePreviewData(new File(['synthetic'], 'synthetic.xlsx'), 'upsert')
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0][result.headers.indexOf('Employee Code')], 'SYN001')
  assert.equal(result.rows[0][result.headers.indexOf('Annual CTC')], '0')
  assert.deepEqual(result.excludedEmployeeRows.map(row => row.label), ['TOTAL'])
  assert.deepEqual(result.issues, [])
  assert.deepEqual(source, before)
})

test('employee preview normalizes only date columns and leaves invalid dates for correction', async () => {
  const custom = 'Expiry [CUSTOM:0002:PROFILE:EXPIRES]'
  const notes = 'Date reference [CUSTOM:0002:PROFILE:REF]'
  const source = { name: 'Employees', headers: ['Employee Code', 'DOB', 'DOJ', custom, notes, 'Bank Account No'],
    rows: [['35431', '35431', '46127', '29/02/2024', '46127', '0035431'],
      ['SYN02', '35248', '46139.75', '', '01-01-2021', '0046127'], ['SYN03', '31-02-1997', '', '60', '', '']] }
  const original = structuredClone(source)
  const review = await pagePreview(async () => [source]).parseEmployeePreviewData(fileOf([]), 'insert', false, [
    { code: 'CUSTOM:0002:PROFILE:EXPIRES', field: { fieldTypeCode: 'DATE' } },
    { code: 'CUSTOM:0002:PROFILE:REF', field: { fieldTypeCode: 'TEXT' } },
  ])
  assert.deepEqual(review.sheets[0].dateHeaders, ['Date Of Birth', 'Date Of Joining', custom])
  assert.deepEqual(review.rows[0], ['35431', '1997-01-01', '2026-04-15', '2024-02-29', '46127', '0035431'])
  assert.deepEqual(review.rows[1], ['SYN02', '1996-07-02', '2026-04-27', '', '01-01-2021', '0046127'])
  assert.deepEqual(review.rows[2], source.rows[2])
  assert.deepEqual(review.issues.map(i => [i.rowNumber, i.column]), [[4, 'Date Of Birth'], [4, custom]])
  assert.deepEqual(original, source)
})

test('complete export → real XLSX parser → mapping → actual employee review payload preserves corrected inputs and explicit zero',
  { skip: !process.env.FREVO_PLAYWRIGHT_MODULE }, async t => {
    const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
    const browser = await chromium.launch({ headless: true, ...(process.env.FREVO_CHROMIUM_PATH ? { executablePath: process.env.FREVO_CHROMIUM_PATH } : {}) })
    try {
      const page = await browser.newPage(), requests = []
      await page.route('**/*', route => { requests.push(route.request().url()); return route.abort() })
      const parserCode = ts.transpileModule(read('../src/utils/importPreview.ts'), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
      const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(parserCode).toString('base64')
      const parse = async (file, method = 'parseImportPreviewSheets') => page.evaluate(async ({ moduleUrl, bytes, method }) => (await import(moduleUrl))[method](new File([new Uint8Array(bytes)], 'employee.xlsx')),
        { moduleUrl, method, bytes: [...new Uint8Array(await file.arrayBuffer())] })
      const { prepareEmployeeTemplateUpload, prepareEmployeeDeactivations } = load('../src/utils/employeeTemplateDownload.ts', {
        './employeeFields': fields, './employeeSalaryImport': salaryImport, './employeeSalaryTemplate': templates, './salaryTemplateContext': context,
        './salaryTemplateInput': input, './employeeCtc': ctc, './salary': {}, './payrollFormulaWorkbook': {}, './importPreview': { parseImportPreviewSheets: parse }, './xlsx': xlsx,
      })
      const pipeline = pagePreview(parse), original = structuredClone(employee)
      await t.test('Active-only preview is update-only and keeps HR, bank and pay fields out of the preflight file', async () => {
        const headers = ['Employee ID', 'Employee Code', 'Active', 'Portal Access', 'ESIC Number', 'Monthly CTC', 'Account No']
        const source = [{ name: 'Employees', rows: [headers, [String(employee.id), employee.employeeCode, ' false ', 'TRUE', 'legacy', 12000, '000012345678901234']] },
          { name: 'References', rows: [['Reference Type', 'Id'], ['Client', '42']] }]
        const file = fileOf(source)
        const status = await prepareEmployeeDeactivations(file, 42, [employee])
        const reviewed = await pipeline.parseEmployeePreviewData(status, 'update')
        assert.deepEqual(reviewed.issues, [])
        const [payload] = await parse(pipeline.employeePreviewFile(reviewed, reviewed.sourceSheets, status.name))
        assert.deepEqual(payload.headers, ['Employee ID', 'Employee Code', 'Active'])
        assert.deepEqual(payload.rows, [[String(employee.id), employee.employeeCode, 'FALSE']])
        const complete = await prepareEmployeeTemplateUpload(file, undefined, 'upsert', [employee.employeeCode], [employee])
        const full = await pipeline.parseEmployeePreviewData(complete, 'upsert')
        assert.equal(full.clientId, 42)
        const row = rowObject(full)
        assert.equal(row.Active, 'FALSE')
        assert.equal(row['Portal Access'], 'TRUE')
        assert.equal(row['Bank Account No'], '000012345678901234')
        source[1].rows[1][1] = '99'
        await assert.rejects(prepareEmployeeDeactivations(fileOf(source), 42, [employee]), /another client/)
      })
      await t.test('employee dates reach the preflight workbook as ISO calendar days', async () => {
        const file = fileOf([{ name: 'Employees', rows: [
          ['Employee Code', 'Date Of Birth', 'Date Of Joining', 'Salary Effective From', 'Salary Template Id', 'Basic [SALARY_INPUT:1]'],
          ['SYN001', 35431, 46127, '15.04.2026', '81', '46127'],
        ] }])
        const review = await pipeline.parseEmployeePreviewData(file, 'update')
        assert.deepEqual(review.issues, [])
        const [payload] = await parse(pipeline.employeePreviewFile(review, review.sourceSheets, file.name))
        assert.deepEqual(payload.rows[0], ['SYN001', '1997-01-01', '2026-04-15', '2026-04-15', '81', '46127'])
      })
      await t.test('download, correct and re-upload 2 issues from 400 rows without importing Findings or the 398 good rows', async () => {
        const headers = ['Employee Code', 'First Name', 'Work Email', 'Bank Account No', 'Custom Notes']
        const rows = Array.from({ length: 400 }, (_, index) => ['SYN' + index, 'Employee ' + index, 'user' + index + '@example.test', '000000' + index, '=1+1'])
        rows[99][2] = 'missing-domain'
        rows[399][2] = 'missing-domain'
        const file = fileOf([{ name: 'Employees', rows: [headers, ...rows] }])
        const preview = await pipeline.parseEmployeePreviewData(file, 'upsert')
        const review = { rows: [101, 401].map(rowNumber => ({ rowNumber, sheet: 'Employees', matchStatus: 'New', blockingReasons: [] })) }
        let exported
        const issues = load('../src/utils/employeeImportIssues.ts', {
          './importPreview': { parseImportSourceSheets: file => parse(file, 'parseImportSourceSheets') },
          './xlsx': { downloadXlsx: (_, sheets) => { exported = fileOf(sheets) } }
        })
        issues.includeEmployeePreviewIssues(review, preview.sheets[0].issues)
        assert.ok(review.rows.every(row => row.matchStatus === 'Blocked'))
        await issues.downloadEmployeeIssues(file, review.rows)
        const [employees, findings] = await parse(exported)
        assert.deepEqual(employees.headers, headers)
        assert.deepEqual(employees.rows, [rows[99], rows[399]])
        assert.deepEqual(findings.rows.map(row => [row[0], row[1], row[3]]), [['2', 'Work Email', '101'], ['3', 'Work Email', '401']])
        employees.rows[0][2] = 'fixed1@example.test'
        employees.rows[1][2] = 'fixed2@example.test'
        const corrected = fileOf([employees, findings].map(sheet => ({ name: sheet.name, rows: [sheet.headers, ...sheet.rows] })))
        const retry = await pipeline.parseEmployeePreviewData(await prepareEmployeeTemplateUpload(corrected, undefined, 'upsert'), 'upsert')
        assert.deepEqual(retry.issues, [])
        assert.deepEqual(retry.rows, employees.rows)
        const payload = await parse(pipeline.employeePreviewFile(retry, retry.sourceSheets, 'retry.xlsx'))
        assert.deepEqual(payload, [employees])
      })
      fields.exportCompleteEmployees([employee], fields.emptyEmployeeFields, [], [], [template], components)
      const baseline = structuredClone(downloaded), exported = (await parse(fileOf(downloaded)))[0]
      assert.equal(exported.rows[0][column(exported.headers, 'SALARY_INPUT:1')], '13000', 'stable ID takes priority over an alias; never sum them')
      assert.equal(exported.rows[0][column(exported.headers, 'SALARY_INPUT:3')], '0')
      assert.equal(exported.rows[0][column(exported.headers, 'SALARY_INPUT:6')], '', 'a missing saved input is not the template default')
      assert.equal(exported.headers.some(header => header.includes('SALARY_INPUT:5')), false, 'derived PF is not an employee input')
      assert.equal(exported.headers.includes('Salary Json'), false)

      await t.test('HRMS template route converts a legacy date and retains template ID, corrected Basic/CTC and explicit zero', async () => {
        const edited = structuredClone(baseline), [headers, row] = edited[0].rows
        row[column(headers, 'SALARY_INPUT:1')] = '14000'
        row[headers.indexOf('Monthly CTC')] = '26000'; row[headers.indexOf('Annual CTC')] = ''
        headers.push('Salary Effective From'); row.push('2030-01-01')
        const reviewed = await pipeline.parseEmployeePreviewData(await prepareEmployeeTemplateUpload(fileOf(edited)), 'update')
        assert.deepEqual(reviewed.issues, []); assert.equal(reviewed.sheets.length, 1)
        const payload = pipeline.employeePreviewFile(reviewed, reviewed.sourceSheets, 'employee.xlsx')
        const [sheet] = await parse(payload), values = rowObject(sheet)
        assert.equal(values['Annual CTC'], '312000'); assert.equal(values['Monthly CTC'], '26000')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:1')]], '14000')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:2')]], '5000')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:3')]], '0')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:4')]], '123.4567')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:6')]], '')
        assert.equal(values['Salary Template Id'], '81'); assert.equal(values['Salary Apply Mode'], 'Recurring')
        assert.equal(sheet.headers.includes('Salary Effective From'), false)
        assert.equal(values['Employee ID'], '15'); assert.equal(values['Employee Code'], employee.employeeCode)
        assert.equal((await parse(payload)).find(sheet => sheet.name === 'References').rows[0][3], employee.salaryJson)
      })
      await t.test('mapped route uses the selected template for recurring Basic Pay and derives monthly CTC from annual', async () => {
        const source = structuredClone(exported)
        source.rows[0][column(source.headers, 'SALARY_INPUT:1')] = '15000'
        source.rows[0][source.headers.indexOf('Annual CTC')] = '360000'; source.rows[0][source.headers.indexOf('Monthly CTC')] = ''
        const base = fields.employeeImportDefinition(fields.emptyEmployeeFields)
        const definition = { ...base, fields: [...base.fields.filter(field => !['SalaryJson', 'SalaryTemplate', 'SalaryTemplateId'].includes(field.code)), ...salaryImport.employeeSalaryInputFields(template, components)] }
        const mapped = mapping.autoMapBulkImportColumns(source, definition)
        assert.equal(mapped['SALARY_INPUT:1'], column(source.headers, 'SALARY_INPUT:1'))
        assert.equal(mapped.SalaryJson, undefined); assert.equal(mapped.SalaryTemplateId, undefined)
        const prepared = mapping.prepareMappedBulkImport(fileOf(baseline), source, definition, mapped,
          { operation: 'update', employeeSalaryContext: { templateId: '81' } })
        const reviewed = await pipeline.parseEmployeePreviewData(prepared.file, 'update')
        assert.deepEqual(reviewed.issues, [])
        const values = rowObject((await parse(pipeline.employeePreviewFile(reviewed, reviewed.sourceSheets, 'mapped.xlsx')))[0])
        assert.equal(values['Annual CTC'], '360000'); assert.equal(values['Monthly CTC'], '30000')
        assert.equal(values['Salary Template Id'], '81'); assert.equal(values['Salary Apply Mode'], 'Recurring')
        assert.equal(values['Salary Effective From'], undefined)
        assert.equal(values['BASIC · Monthly amount [SALARY_INPUT:1]'], '15000')
        assert.equal(values['PHONE · Monthly amount [SALARY_INPUT:3]'], '0')
        assert.equal(values['MISSING · Monthly amount [SALARY_INPUT:6]'], '')
      })
      await t.test('a stale conflicting CTC counterpart remains a review blocker in recurring mode', async () => {
        const edited = structuredClone(baseline), [headers, row] = edited[0].rows
        row[headers.indexOf('Monthly CTC')] = '26000'
        const reviewed = await pipeline.parseEmployeePreviewData(await prepareEmployeeTemplateUpload(fileOf(edited)), 'update')
        assert.ok(reviewed.issues.some(issue => issue.column === 'Monthly CTC'))
        assert.ok(!reviewed.issues.some(issue => issue.column === 'Salary Effective From'))
      })
      assert.deepEqual(employee, original); assert.deepEqual(downloaded, baseline); assert.deepEqual(requests, [])
    } finally { await browser.close() }
  })
