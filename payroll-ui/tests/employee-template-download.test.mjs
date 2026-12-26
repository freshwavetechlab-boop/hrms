import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const read = name => readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8')
function load(name, imports = {}) {
  const exports = {}
  const text = ts.transpileModule(read(name), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', text)(exports, name => { assert.ok(Object.hasOwn(imports, name), name); return imports[name] })
  return exports
}
const xlsx = load('utils/xlsx'), ctc = load('utils/employeeCtc'), salaryContext = load('utils/salaryTemplateContext'), input = load('utils/salaryTemplateInput')
const salaryTemplates = load('utils/employeeSalaryTemplate', { './salaryTemplateContext': salaryContext })
const salaryImport = load('utils/employeeSalaryImport', { './salaryTemplateInput': input, './employeeCtc': ctc })
const payrollFormula = load('utils/payrollFormula'), salary = load('utils/salary', { './salaryTemplateInput': input, './payrollFormula': payrollFormula, './employeeSkillFormula': load('utils/employeeSkillFormula') }), formulaWorkbook = load('utils/payrollFormulaWorkbook')
const definitions = load('config/bulkImportDefinitions')
const fields = load('utils/employeeFields', { '../config/bulkImportDefinitions': definitions, './xlsx': xlsx, './employeeCtc': ctc, '../services/apiClient': {}, './employeeSalaryTemplate': salaryTemplates, './employeeSalaryImport': salaryImport })
function helper(parse = async () => [], blob = xlsx.buildXlsxBlob) {
  return load('utils/employeeTemplateDownload', { './employeeFields': fields, './employeeSalaryImport': salaryImport, './employeeSalaryTemplate': salaryTemplates,
    './salaryTemplateContext': salaryContext, './salaryTemplateInput': input, './salary': salary, './payrollFormulaWorkbook': formulaWorkbook,
    './employeeCtc': ctc, './importPreview': { parseImportPreviewSheets: parse }, './xlsx': { ...xlsx, buildXlsxBlob: blob } })
}
const component = (id, code, calculationType = 'Fixed Amount', active = true) => ({ id,code,name:code,calculationType,active,value:'0',formula:'' })
const components = [component(1,'BASIC','Formula'),component(2,'HRA','Formula'),component(3,'PHONE'),component(4,'RATE','Daily Rate'),component(5,'PF','Formula'),component(6,'OLD','Fixed Amount',false)]
const template = { id:81,clientId:'42',name:'Synthetic Main',active:true,annualCtc:'0',lines:[{componentId:'1',value:'0'},{componentId:'2',formula:'BASIC*10%'},{componentId:'3',value:'100'},
  {componentId:'4',value:'0'},{componentId:'5',formula:'BASIC*12%'},{componentId:'6',value:'0'}] }
const custom = { code:'CUSTOM:0002:PERSONAL:CLASS',header:'Class [CUSTOM:0002:PERSONAL:CLASS]',infotypeCode:'0002',formDefinitionId:1,
  field:{stableFieldCode:'CLASS',label:'Class',fieldTypeCode:'TEXT',isRequired:false,options:[]} }
const exchange = { forms:[],fields:[custom],values:{} }
const employee = (id=11,clientId=42,assignment='81') => ({ id,clientId,employeeCode:`SYN-${id}`,firstName:'Synthetic',lastName:'Employee',salaryStructureId:assignment,annualCtc:120000,
  salaryComponents:{'1':0,BASIC:9999,PHONE:0,RATE:123.4567},salaryJson:'{"1":0,"BASIC":9999,"PHONE":0,"RATE":123.4567}',personalDetails:{},paymentDetails:{},portalAccess:false,isActive:true })
const archived = { ...employee(90), isActive: false, lastWorkingDate: '2026-05-31' }
const scheduledExit = { ...employee(91), lastWorkingDate: '2026-12-31' }
const options = overrides => ({ exchange,clientId:42,operation:'insert',template,employees:[],locations:[],managers:[],templates:[template],components,...overrides })
const { buildEmployeeTemplateDownload: build, completeEmployeeWorkbookFields } = helper()
test('existing export protects identifiers and offers distinct Active and portal flags', () => {
  const [sheet] = build(options({ operation: 'update', template: undefined, employees: [employee()], selectedFieldCodes: completeEmployeeWorkbookFields(exchange, true) })).sheets
  const [headers, row] = sheet.rows
  for (const header of ['Employee ID', 'Account No', 'UAN', 'ESIC Number', 'Active', 'Portal Access']) assert.ok(sheet.textColumns.includes(headers.indexOf(header)), header)
  for (const header of ['Active', 'Portal Access']) assert.deepEqual(sheet.columnOptions.find(c => c.column === headers.indexOf(header)).options, ['TRUE', 'FALSE'])
  assert.equal(row[headers.indexOf('Active')], 'TRUE')
  assert.equal(row[headers.indexOf('Portal Access')], 'FALSE')
})

test('deactivation review keeps only explicit changes with matching client, ID and code', async () => {
  const headers = ['Employee Code', 'Employee ID', 'ESIC Number', 'Active', 'Portal Access']
  const rows = [['SYN-11', '11', 'legacy', ' false ', 'TRUE'], ['SYN-12', '12', '', 'TRUE', 'FALSE'], ['SYN-13', '13', '', '0', 'FALSE']]
  const people = [employee(11), employee(12), employee(13), employee(14, 43)]
  let output
  const run = data => helper(async () => [{ name: 'Employees', headers, rows: data }], sheets => { output = sheets[0].rows; return new Blob() })
    .prepareEmployeeDeactivations(new File([], 'fixture.xlsx'), 42, people)
  await run(rows)
  assert.deepEqual(output, [['Employee ID', 'Employee Code', 'Active'], ['11', 'SYN-11', 'FALSE'], ['13', 'SYN-13', 'FALSE']])
  await assert.rejects(run([rows[1]]), /No active employees/)
  await assert.rejects(run([rows[0], rows[0]]), /Duplicate/)
  await assert.rejects(run([['SYN-14', '14', '', 'FALSE']]), /selected client/)
  await assert.rejects(run([['SYN-12', '11', '', 'FALSE']]), /ID and code/)
  await assert.rejects(run([['SYN-11', '11', '', 'FASLE']]), /TRUE or FALSE/)
})
const smartImport = load('utils/smartBulkImport', { './xlsx': xlsx, './employeeCtc': ctc })
function salaryComponentsWorkbook(parse, write = xlsx.buildXlsxBlob) {
  return load('utils/employeeSalaryComponentsWorkbook', { './employeeSalaryImport': salaryImport, './employeeSalaryTemplate': salaryTemplates,
    './salaryTemplateInput': input, './employeeCtc': ctc, './smartBulkImport': smartImport,
    './importPreview': { parseImportPreviewSheets: parse }, './xlsx': { buildXlsxBlob: write } })
}

const salaryContextForSheet = {
  clientId: 42, employees: [employee(11), employee(12), employee(13,42,'82'), employee(14,42,'')],
  setup: { salaryComponents: components, salaryStructures: [template,
    { ...template, id: 82, lines: [{componentId:'3', calculationType:'Formula', formula:'CTC * 10%'}] }] },
  locationRules: {clientId:42, bindings:[], rules:[]},
}
const salaryPreviews = {
  11: { templateId:'81', annualCtc:120000, amounts:{1:8000,2:800,3:100,4:3000,5:960}, inputs:{3:100,4:100} },
  12: { templateId:'81', annualCtc:120000, amounts:{1:8000,2:800,3:0,4:0,5:960}, inputs:{3:0,4:0} },
  13: { templateId:'82', annualCtc:120000, amounts:{3:1000}, inputs:{} },
}
const allSalaryIds = ['1','2','3','4','5']
function salarySheetApi(parse, write = xlsx.buildXlsxBlob) {
  return load('utils/employeeSalarySheet', { './employeeSalaryComponentsWorkbook':salaryComponentsWorkbook(),
    './employeeCtc':ctc, './xlsx':{buildXlsxBlob:write}, './importPreview':{ ...load('utils/importPreview'), parseImportSourceSheets:parse } })
}
const newSalarySheet = (filled = true) => salarySheetApi().buildSalarySheet(salaryContextForSheet,allSalaryIds,filled,salaryPreviews).sheets
async function reviewSalaryRows(sheets, previews = salaryPreviews) {
  let sent
  const parse = async () => sheets.map(sheet => ({ name:sheet.name, rows:sheet.rows.map((row,i)=>({
    rowNumber:i+1, values:row.map(cell=>String(cell?.value ?? cell)) })) }))
  const review = await salarySheetApi(parse, data => { sent = data[0].rows; return new Blob() })
    .reviewSalarySheet(new File([],'employee.xlsx'),salaryContextForSheet,previews)
  return { ...review, sent }
}

test('full-month sheet uses employee-specific locks, saved zero, template defaults and separate daily rates',async()=>{
  const sheets = newSalarySheet(), [headers,first,second,other,unassigned] = sheets[0].rows
  assert.deepEqual(headers.slice(3),['Monthly CTC','BASIC','HRA','PHONE','RATE (daily rate)','RATE (monthly)','PF'])
  assert.deepEqual(first.slice(3).map(cell=>cell.value),[10000,8000,800,100,100,3000,960])
  assert.equal(first[6].style,'salaryInput')
  assert.equal(second[6].value,0)
  assert.equal(first[4].style,'salaryResult')
  assert.equal(first[8].style,'salaryResult')
  assert.equal(other[6].style,'salaryResult')
  assert.equal(other[4].style,'salaryNA')
  assert.equal(unassigned[3].style,'salaryInput')
  assert.equal(unassigned[4].style,'salaryNA')
  const blank = newSalarySheet(false)
  assert.ok(blank[0].rows[1].slice(3).every(cell=>cell.value===''))
  assert.ok(!JSON.stringify(blank[1].rows).includes('8000'))
  assert.equal((await reviewSalaryRows(sheets)).unchangedRows,4)
  assert.equal((await reviewSalaryRows(blank)).file,null)
  const xml = await xlsx.buildXlsxBlob(sheets).text()
  assert.match(xml,/<sheetProtection sheet="1"/)
  assert.match(xml,/<cellXfs count="20">/)
  assert.match(xml,/<xf fillId="5" [^>]*><protection locked="0"/)
  assert.match(xml,/<xf fillId="6" [^>]*><protection locked="1"/)
  assert.match(xml,/<c r="E2" s="16"><v>8000/)
  assert.match(xml,/<c r="G2" s="15"><v>100/)
})

test('only editable changes reach recurring import, with no pinning of template amounts or ignored formulas', async()=>{
  const sheets = newSalarySheet(), [,first,second,other] = sheets[0].rows
  first[3] = '10000.00'; first[4] = '50000'; first[5] = ''; first[6] = 0
  second[6] = ''; second[7] = '99.125'; other[6] = '=2+2'
  const result = await reviewSalaryRows(sheets)
  assert.equal(result.ignored,3)
  assert.equal(result.unchangedRows,2)
  assert.equal(result.issues.length,0)
  assert.deepEqual(result.sent, [
    ['Employee ID','Employee Code','Salary Template Id','Salary Apply Mode','PHONE · Monthly amount [SALARY_INPUT:3]','RATE · Daily rate [SALARY_INPUT:4]'],
    ['11','SYN-11','81','Recurring','0',''], ['12','SYN-12','81','Recurring','','99.125']])
  const repeated = await reviewSalaryRows(sheets,{...salaryPreviews,11:{...salaryPreviews[11],inputs:{3:0,4:100}},12:{...salaryPreviews[12],inputs:{3:0,4:99.125}}})
  assert.equal(repeated.file,null)
})

test('salary exceptions isolate invalid or stale rows, keep valid CTC changes and support correction and re-upload', async()=>{
  const sheets = newSalarySheet(), [,first,second,other,unassigned] = sheets[0].rows
  first[6] = -1; second[7] = '200'; other[4] = '50'; unassigned[3] = '12000'
  const result = await reviewSalaryRows(sheets,{...salaryPreviews,12:{...salaryPreviews[12],inputs:{3:0,4:110}}})
  assert.deepEqual(result.issues.map(issue=>issue.field),['PHONE','RATE (daily rate)','BASIC'])
  assert.deepEqual(result.sent[1],['14','SYN-14','','Recurring','12000'])
  assert.equal(result.exceptions[1].name,'Findings')
  assert.equal(result.exceptions[0].rows.length,4)
  result.exceptions[0].rows[1][6] = '55'
  result.exceptions[0].rows[2][7] = ''
  result.exceptions[0].rows[3][4] = ''
  const retry = await reviewSalaryRows(result.exceptions)
  assert.equal(retry.changedRows,1)
  assert.equal(retry.issues.length,0)
  sheets[0].rows.push([...unassigned])
  assert.equal((await reviewSalaryRows(sheets)).issues.filter(i=>i.message.includes('more than once')).length,2)
  sheets[1].rows[1][1] = '43'
  await assert.rejects(()=>reviewSalaryRows(sheets),/another client/)
})

test('Bulk employee workbook keeps master and custom columns with blank and data download options', async () => {
  const person = { ...employee(), department: 'Operations', personalDetails: { address: 'Old address' },
    paymentDetails: { bankName: 'Test bank', bankAccountNo: '00123' } }
  const saved = { ...exchange, values: { [person.id]: { [custom.code]: 'Class A' } } }
  const inputs = { exchange: saved, employees: [person, employee(12, 99)], template: undefined }
  const blank = build(options({ ...inputs, selectedFieldCodes: completeEmployeeWorkbookFields(saved, false) })).sheets[0]
  assert.equal(blank.rows.length, 1)
  assert.ok(blank.rows[0].includes('Salary Template Id'))
  const update = build(options({ ...inputs, operation: 'update', selectedFieldCodes: completeEmployeeWorkbookFields(saved, true) })).sheets[0]
  const [headers, row] = update.rows
  const value = name => row[headers.indexOf(name)]
  assert.equal(update.rows.length, 2)
  assert.equal(value('Employee ID'), '11')
  assert.equal(value('Department'), 'Operations')
  assert.equal(value('First Name'), 'Synthetic')
  assert.equal(value('Address'), 'Old address')
  assert.equal(value('Monthly CTC'), 10000)
  assert.equal(value('Bank Name'), 'Test bank')
  assert.equal(value('Account No'), '00123')
  assert.equal(value(custom.header), 'Class A')
  row[headers.indexOf('Address')] = 'New address'
  let normalized
  const parsed = [{ name: 'Employees', headers, rows: [row.map(String)] },
    { name: 'References', headers: ['DOCS'], rows: [['Protected attachment']] }]
  const loader = helper(async () => parsed, sheets => { normalized = sheets; return new Blob(['xlsx']) })
  await loader.prepareEmployeeTemplateUpload(new File(['fixture'], 'employees.xlsx'), undefined, 'upsert', [person.employeeCode], [person])
  assert.equal(normalized[0].rows[1][normalized[0].rows[0].indexOf('Address')], 'New address')
  assert.equal(normalized[1].name, 'References')
})

test('Bulk workbook document references keep current files for the selected client only', async () => {
  const person = employee(), requests = []
  const { employeeWorkbookReferences } = load('utils/employeeWorkbookDocuments', { '../services/attachmentService': {
    async getEffectiveAttachmentConfigurationsResult() { return { ok: true, data: [{ id: 1, fieldLabel: 'Photo ID', isRequired: true }] } },
    async getEntityAttachmentsResult(type, id) {
      requests.push([type, id])
      const current = { entityType: type, entityId: id, clientId: 42, fieldLabel: 'Photo ID', originalFileName: 'proof.pdf',
        verificationStatus: 'Verified', documentNumber: '001122' }
      return { ok: true, data: [current, { ...current, clientId: 99, originalFileName: 'foreign.pdf' }, { ...current, isCurrent: false }] }
    },
  } })
  const sheet = await employeeWorkbookReferences(42, [person, employee(12, 99)], [template])
  assert.equal(sheet.name, 'References')
  assert.deepEqual(sheet.rows.slice(0, 2), [['Reference Type', 'Id'], ['Client', '42']])
  assert.deepEqual(requests, [['EMPLOYEE', person.id]])
  assert.equal(sheet.rows.filter(row => row.includes('proof.pdf')).length, 1)
  assert.ok(!sheet.rows.some(row => row.includes('foreign.pdf')))
  assert.ok(sheet.rows.some(row => row.includes('001122')))
})

test('bulk salary component roundtrip sends only edited amounts and leaves untouched employees out of the job', async () => {
  const first = employee(11), second = employee(12)
  first.salaryComponents = { '1': 123.45, '4': 67.89 }
  second.salaryComponents = { '4': 40 }
  const context = { clientId: 42, employees: [first, archived, second], setup: { salaryStructures: [template], salaryComponents: components },
    locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const workbook = salaryComponentsWorkbook(async () => sheets, value => { output = value; return new Blob(['xlsx']) })
  const downloaded = workbook.buildEmployeeSalaryComponentsWorkbook(context)
  sheets = downloaded.map(({ name, rows: [headers, ...rows] }) => ({ name, headers, rows: rows.map(row => row.map(String)) }))
  const file = new File(['fixture'], 'employee-salary-components.xlsx')
  const prepare = () => workbook.prepareEmployeeSalaryComponentsUpload(file, context)
  const basicIndex = sheets[0].headers.indexOf('BASIC'), rateIndex = sheets[0].headers.indexOf('RATE')
  assert.equal(sheets[0].rows[1][basicIndex], '')
  assert.deepEqual(await prepare(), { file: null, unchangedRows: 2 })

  first.salaryComponents['4'] = 80 // An unrelated update made after download.
  sheets[0].rows[0][basicIndex] = '123.4500'
  sheets[0].rows[1][basicIndex] = '0'
  sheets[0].rows[1][rateIndex] = ''
  const edited = await prepare()
  assert.equal(edited.unchangedRows, 1)
  assert.ok(edited.file)
  assert.deepEqual(output[0].rows[0].slice(0, 4), ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode'])
  assert.deepEqual(output[0].rows.slice(1), [['12', 'SYN-12', '81', 'Recurring', '', '0', '']])

  sheets[0].rows[0][rateIndex] = '80'
  sheets[0].rows[1][rateIndex] = '40'
  const ctcIndex = sheets[0].headers.indexOf('Monthly CTC')
  sheets[0].headers.splice(ctcIndex, 1)
  sheets[0].rows.forEach(row => row.splice(ctcIndex, 1))
  sheets[1].rows = sheets[1].rows.filter(row => row[1] !== 'MONTHLY_CTC')
  sheets[1].headers = sheets[1].headers.slice(0, 3)
  sheets[1].rows = sheets[1].rows.map(row => row.slice(0, 3))
  sheets[1].rows.find(row => row[0] === 'Client')[2] = '1'
  assert.deepEqual(await prepare(), { file: null, unchangedRows: 2 }, 'legacy untouched values and their default zeros are skipped too')
})

test('bulk salary component download and re-upload use only the selected columns and their original amounts', async () => {
  const context = { clientId: 42, employees: [employee()], setup: { salaryStructures: [template], salaryComponents: components },
    locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const workbook = salaryComponentsWorkbook(async () => sheets, value => { output = value; return new Blob(['xlsx']) })
  const downloaded = workbook.buildEmployeeSalaryComponentsWorkbook(context, ['4'])
  assert.deepEqual(downloaded[0].rows[0], ['Employee ID', 'Employee Code', 'Employee Name', 'Monthly CTC', 'RATE'])
  assert.deepEqual(downloaded[1].rows.slice(2), [
    ['Employee', '11', '81', '{"4":123.4567,"MONTHLY_CTC":"10000"}'],
    ['Component', 'MONTHLY_CTC', 'Monthly CTC'],
    ['Component', '4', 'RATE'],
  ])
  assert.deepEqual(workbook.buildEmployeeSalaryComponentsWorkbook(context, [])[0].rows[0],
    ['Employee ID', 'Employee Code', 'Employee Name', 'Monthly CTC'])
  assert.throws(() => workbook.buildEmployeeSalaryComponentsWorkbook(context, ['2']), /no longer editable/)
  sheets = downloaded.map(({ name, rows: [headers, ...rows] }) => ({ name, headers, rows: rows.map(row => row.map(String)) }))
  const file = new File(['fixture'], 'employee-salary-components.xlsx')
  assert.deepEqual(await workbook.prepareEmployeeSalaryComponentsUpload(file, context), { file: null, unchangedRows: 1 })

  sheets[0].rows[0][sheets[0].headers.indexOf('RATE')] = '0'
  const prepared = await workbook.prepareEmployeeSalaryComponentsUpload(file, context)
  assert.ok(prepared.file)
  assert.deepEqual(output[0].rows, [
    ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode', 'Monthly CTC', 'RATE · Daily rate [SALARY_INPUT:4]'],
    ['11', 'SYN-11', '81', 'Recurring', '', '0'],
  ])
})

test('Monthly CTC-only bulk updates keep blank or unchanged values and review the exact monthly change', async () => {
  const first = { ...employee(11), annualCtc: 120000.01 }
  const second = employee(12, 42, '')
  const context = { clientId: 42, employees: [first, second], setup: { salaryStructures: [template], salaryComponents: components },
    locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const workbook = salaryComponentsWorkbook(async () => sheets, value => { output = value; return new Blob(['xlsx']) })
  sheets = workbook.buildEmployeeSalaryComponentsWorkbook(context, []).map(({ name, rows: [headers, ...rows] }) =>
    ({ name, headers, rows: rows.map(row => row.map(String)) }))
  assert.deepEqual(sheets[0].rows.map(row => row[3]), ['10000', '10000'])
  const prepare = () => workbook.prepareEmployeeSalaryComponentsUpload(new File(['fixture'], 'salary-components.xlsx'), context)
  sheets[0].rows[0][3] = '10000.00'
  sheets[0].rows[1][3] = ''
  assert.deepEqual(await prepare(), { file: null, unchangedRows: 2 })
  sheets[0].rows[1][3] = '1000.001'
  await assert.rejects(prepare, /Monthly CTC.*two decimal places/)
  sheets[0].rows[1][3] = '0'
  const prepared = await prepare()
  assert.equal(prepared.unchangedRows, 1)
  const [headers, ...rows] = output[0].rows
  assert.deepEqual(headers, ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode', 'Monthly CTC'])
  assert.deepEqual(rows, [['12', 'SYN-12', '', 'Recurring', '0']])

  const salaryReview = load('utils/employeeSalaryImportReview', { './employeeCtc': ctc })
  const changes = [{ field: 'annualCtc', oldValue: '120000', newValue: '0', payrollImpact: true }]
  const review = { canImport: true, totalRows: 1, reviewToken: 'review-token', rows: [{
    rowNumber: 2, sheet: 'Employees', matchedEmployeeId: 12, matchedEmployeeCode: 'SYN-12', matchStatus: 'MatchedByEmployeeId',
    blockingReasons: [], changes, candidateEmployees: [{ employeeId: 12, changes }],
  }] }
  const [comparison] = salaryReview.salaryInputPreviewComparisons(review, [{ name: 'Employees', headers, rows }])
  assert.equal(comparison.oldValues['Monthly CTC'], '10000')
  assert.equal(salaryReview.salaryInputPreviewChanged(comparison, headers, rows[0]), true)
  assert.deepEqual(salaryReview.reviewedEmployeeSalaryInputs(review, { headers, rows }), [{
    rowNumber: 2, sheet: 'Employees', action: 'update', employeeId: 12, fieldChoices: { annualCtc: 'useImported' },
  }])
  assert.equal(salaryReview.reviewedEmployeeSalaryInputs(review, { headers, rows: [[...rows[0].slice(0, -1), '1']] }), undefined)
})

test('a location-scoped salary workbook keeps its original roster and units during upload', async () => {
  const first = employee(11), other = employee(12, 42, '82')
  const otherTemplate = { ...template, id: 82, name: 'Monthly site', lines: [{ componentId: '4', calculationType: 'Fixed Amount', value: '0' }] }
  const context = { clientId: 42, employees: [first, other], setup: { salaryStructures: [template, otherTemplate], salaryComponents: components },
    locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const workbook = salaryComponentsWorkbook(async () => sheets, value => { output = value; return new Blob(['xlsx']) })
  assert.throws(() => workbook.buildEmployeeSalaryComponentsWorkbook(context), /both monthly amounts and daily rates/)
  const downloaded = workbook.buildEmployeeSalaryComponentsWorkbook({ ...context, employees: [first] }, ['4'])
  assert.deepEqual(downloaded[0].rows.map(row => row[0]), ['Employee ID', '11'])
  assert.deepEqual(downloaded[1].rows.filter(row => row[0] === 'Employee').map(row => row[1]), ['11'])
  sheets = downloaded.map(({ name, rows: [headers, ...rows] }) => ({ name, headers, rows: rows.map(row => row.map(String)) }))
  sheets[0].rows[0][sheets[0].headers.indexOf('RATE')] = '80'
  const file = new File(['fixture'], 'employee-salary-components.xlsx')
  await assert.rejects(workbook.prepareEmployeeSalaryComponentsUpload(file, context, new Set([12])), /outside the selected employees/)
  assert.ok((await workbook.prepareEmployeeSalaryComponentsUpload(file, context)).file)
  assert.equal(output[0].rows[0][5], 'RATE · Daily rate [SALARY_INPUT:4]')
  assert.deepEqual(output[0].rows[1], ['11', 'SYN-11', '81', 'Recurring', '', '80'])
  sheets[0].rows.push(['12', 'SYN-12', 'Synthetic Employee', '90'])
  await assert.rejects(workbook.prepareEmployeeSalaryComponentsUpload(file, context), /Employee ID and code must match/)
})

test('payroll upload and update templates keep core fields and round-trip only the selected salary inputs', async () => {
  const config = { clientId: 42, templateId: '81', employees: [employee(), archived, scheduledExit], locations: [], operation: 'update',
    setup: { salaryStructures: [template], salaryComponents: components }, locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const payroll = load('utils/employeePayrollDataWorkbook', {
    './employeeSalaryTemplate': salaryTemplates, './employeeSalaryComponentsWorkbook': salaryComponentsWorkbook(),
    './employeeCtc': ctc, './importPreview': { parseImportPreviewSheets: async () => sheets }, './smartBulkImport': smartImport,
    './xlsx': { buildXlsxBlob: value => { output = value; return new Blob(['xlsx']) } },
  })
  const core = ['Employee Code', 'Emp Name', 'Email', 'Mobile', 'Location', 'Monthly CTC']
  assert.deepEqual(payroll.employeePayrollDataColumns(config, '81').map(column => column.name), ['BASIC', 'RATE'])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook(config)[0].rows[0], [...core, 'BASIC', 'RATE'])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook(config)[0].rows.slice(1).map(row => row[0]), [employee().employeeCode, scheduledExit.employeeCode])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook({ ...config, operation: 'insert' }, ['4'])[0].rows, [[...core, 'RATE']])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook(config, [])[0].rows[0], core)
  const changed = { ...config, locationRules: { ...config.locationRules,
    rules: [{ active: true, componentId: '4', calculationType: 'Formula', formula: 'BASIC * 0.1' }] } }
  assert.deepEqual(payroll.employeePayrollDataColumns(changed, '81').map(column => column.name), ['BASIC'])
  assert.throws(() => payroll.buildEmployeePayrollDataWorkbook(changed, ['4']), /no longer editable/)

  const [{ name, rows: [headers, ...rows] }] = payroll.buildEmployeePayrollDataWorkbook(config, ['4'])
  sheets = [{ name, headers, rows: rows.map(row => row.map(String)) }]
  sheets[0].rows[0][core.length] = '0'
  await payroll.prepareEmployeePayrollDataUpload(new File(['fixture'], 'employee-payroll-update.xlsx'), config)
  assert.deepEqual(output[0].rows[0].filter(header => header.includes('[SALARY_INPUT:')), ['RATE · Daily rate [SALARY_INPUT:4]'])
  assert.deepEqual(output[0].rows[1].slice(-4), ['', '81', 'Recurring', '0'])
})

const salaryColumn = (headers,id) => headers.findIndex(header => header.endsWith(`[SALARY_INPUT:${id}]`))
const calculatedColumn = (headers,id) => headers.findIndex(header => header.endsWith(`[SALARY_CALC:${id}]`))
test('zero-employee clients download all core/custom and configured editable input headers without inventing rows', () => {
  for(const operation of ['insert','upsert']) {
    const {sheets,fieldCount}=build(options({operation,employees:[employee()]})),[header]=sheets[0].rows
    assert.equal(sheets[0].rows.length,2); assert.equal(fieldCount,header.length)
    assert.ok(sheets[0].rows[1].every(cell=>typeof cell==='object' ? cell.value==='' : cell===''),'the scaffold contains no fabricated employee or amount')
    assert.equal(sheets[0].table.name,'EmployeeSalaryInputs')
    assert.ok(header.includes(custom.header)); assert.ok(header.includes('Employee Code')); assert.ok(header.includes('Annual CTC')); assert.ok(header.includes('Monthly CTC'))
    assert.match(header[salaryColumn(header,1)],/Monthly amount/); assert.match(header[salaryColumn(header,4)],/Daily rate/)
    assert.equal(salaryColumn(header,2),-1); assert.equal(salaryColumn(header,5),-1); assert.equal(salaryColumn(header,6),-1)
    assert.ok(!header.includes('Salary Json')); assert.ok(!header.includes('Salary Template')); assert.ok(header.includes('Salary Template Id')); assert.ok(!header.includes('Salary Effective From'))
    assert.deepEqual(sheets[1].rows[0],['Mode',operation]); assert.ok(sheets[1].rows.some(row=>row[0]==='Client Id'&&row[1]==='42'))
    const reference=sheets.find(sheet=>sheet.name==='References')
    assert.ok(reference.rows.some(row=>row[1]==='PF'&&row[3]==='BASIC*12%'&&row[4]==='Calculated / reference only'))
  }
})

test('master updates download a plain single sheet with saved profile details and monthly CTC only by default', async () => {
  const own = { ...employee(), workLocationId: 9, personalDetails: { state: 'Punjab', district: 'Amritsar' },
    paymentDetails: { bankAccountNo: '00123456', ifscCode: 'TEST0000042' } }
  const { sheets } = build(options({ operation: 'update', employees: [own, employee(12, 99), archived, scheduledExit],
    locations: [{ id: 9, name: 'Ajnala' }] }))
  assert.equal(sheets.length, 1)
  const [sheet] = sheets
  const [headers, ...rows] = sheet.rows
  assert.equal(sheet.name, 'Employees')
  assert.equal(sheet.table, undefined)
  assert.equal(sheet.styleHeaderRow, true)
  assert.deepEqual(headers, ['Employee Code', 'Emp Name', 'UAN', 'ESIC Number', 'DOJ', 'Work Location', 'State', 'Designation', 'Gender',
    'DOB', 'Employee Grade', 'Skill Category', 'Employee Type', 'Entry Level CTC', 'Monthly CTC', 'Account No', 'IFSC Code',
    'Mobile No', 'Email ID', 'PAN', 'Aadhaar', 'Reporting Manager Name', 'Reporting Manager Email', 'Reporting Manager Phone', 'Tax Regime', 'Tax Financial Year'])
  assert.deepEqual(rows.map(row => row[0]), [own.employeeCode, scheduledExit.employeeCode])
  assert.deepEqual(['Emp Name', 'Work Location', 'State', 'Account No', 'IFSC Code', 'Monthly CTC'].map(header => rows[0][headers.indexOf(header)]),
    ['Synthetic Employee', 'Ajnala', 'Punjab', '00123456', 'TEST0000042', 10000])
  assert.ok(sheet.textColumns.includes(headers.indexOf('Account No')))
  const create = build(options({ operation: 'insert', template: undefined, employees: [own] }))
  assert.deepEqual(create.sheets.map(sheet => sheet.name), ['Employees'])
  assert.deepEqual(create.sheets[0].rows, [headers])
  const xml = new TextDecoder().decode(await xlsx.buildXlsxBlob(sheets).arrayBuffer())
  assert.doesNotMatch(xml, /<f[ >]|<calculatedColumnFormula>|xl\/tables\/table1.xml/)
})

test('master updates offer only selected literal zero inputs and preserve saved zero, blank and rate precision', () => {
  const own = employee(), missing = employee(12), foreign = employee(13, 99)
  missing.salaryComponents = {}; missing.salaryJson = '{}'
  const selectedFieldCodes = ['SALARY_INPUT:1', 'SALARY_INPUT:2', 'SALARY_INPUT:3', 'SALARY_INPUT:4', 'SALARY_INPUT:6']
  const original = JSON.stringify([own, missing, foreign])
  const { sheets } = build(options({ operation: 'update', selectedFieldCodes, employees: [own, missing, foreign] }))
  const [{ rows: [headers, ...rows], hiddenColumns }] = sheets
  assert.deepEqual(headers, ['Employee Code', 'BASIC [SALARY_INPUT:1]', 'RATE [SALARY_INPUT:4]', 'Salary Template Id'])
  assert.deepEqual(hiddenColumns, [3])
  assert.deepEqual(rows.map(row => row.slice(1)), [['0', '123.4567', '81'], ['', '', '81']])
  assert.equal(JSON.stringify([own, missing, foreign]), original)
})

test('an update does not switch another assigned template or label incompatible input units as the chosen units', () => {
  const other={...template,id:82,name:'Other template',lines:[{componentId:'1',value:'0'},{componentId:'4',value:'0',calculationType:'Fixed Amount'}]}
  const {sheets}=build(options({operation:'update',selectedFieldCodes:['SALARY_INPUT:1','SALARY_INPUT:4'],
    employees:[employee(12,42,'82')],templates:[template,other]})),[headers,row]=sheets[0].rows
  assert.equal(row[headers.indexOf('Salary Template Id')],''); assert.equal(row[salaryColumn(headers,1)],''); assert.equal(row[salaryColumn(headers,4)],'')
})

test('explicit field selection preserves required identity and includes a template reference only for salary inputs or onboarding', () => {
  const profile=build(options({operation:'update',selectedFieldCodes:['FirstName']})).sheets[0].rows[0]
  assert.deepEqual(profile,['Employee Code','First Name'])
  const basic=build(options({operation:'update',selectedFieldCodes:['SALARY_INPUT:1']})).sheets[0].rows[0]
  assert.deepEqual(basic, ['Employee Code', 'BASIC [SALARY_INPUT:1]', 'Salary Template Id'])
  assert.equal(salaryColumn(basic,3),-1); assert.ok(!basic.includes('Annual CTC'))
  const onboarding=build(options({selectedFieldCodes:['FirstName']})).sheets[0].rows[0]
  assert.deepEqual(onboarding.filter(header=>!header.includes('[SALARY_CALC:')),['Employee Code','First Name','Salary Template Id'])
  const ctcOnly=build(options({operation:'update',selectedFieldCodes:['MonthlyCtc']})).sheets[0].rows[0]
  assert.ok(ctcOnly.includes('Monthly CTC')); assert.ok(!ctcOnly.includes('Salary Effective From')); assert.equal(salaryColumn(ctcOnly,1),-1)
})

test('a master update needs no salary template and omits internal salary controls from selected profile fields', () => {
  const {sheets}=build(options({template:undefined,operation:'update',selectedFieldCodes:['FirstName','SalaryJson','AnnualCtc'],employees:[employee()]})),[headers,row]=sheets[0].rows
  assert.deepEqual(headers,['Employee Code','First Name']); assert.deepEqual(row,['SYN-11','Synthetic'])
  assert.equal(sheets.length,1)
})

test('foreign, inactive, missing and stale template selections fail; valid shared/multi-client selections are supported', () => {
  for(const bad of [{...template,clientId:'99'},{...template,active:false},{...template,id:99},{...template,lines:[]},{...template,lines:[{componentId:'1',value:'99'}]}])
    assert.throws(()=>build(options({template:bad})),/no longer active|does not belong/)
  assert.throws(()=>build(options({templates:[]})),/select its saved template/)
  for(const clientId of ['0','42:Client A;99:Client B']) {
    const allowed={...template,clientId}; assert.ok(build(options({template:allowed,templates:[allowed]})).fieldCount>0)
  }
})

test('conflicting code aliases are rejected only if no stable saved ID exists', () => {
  const row=employee();row.salaryComponents={basic:1,BASIC:2}
  const buildUpdate = () => build(options({ operation: 'update', selectedFieldCodes: ['SALARY_INPUT:1'], employees: [row] }))
  assert.throws(buildUpdate,/conflicting saved input aliases/)
  row.salaryComponents['1']=0
  const [header,values]=buildUpdate().sheets[0].rows
  assert.equal(values[salaryColumn(header,1)],'0')
})

test('derived columns contain row-local live formulas and matching table autofill rules at high-column addresses',async()=>{
  const {sheets}=build(options()),[header,row]=sheets[0].rows,hra=calculatedColumn(header,2),pf=calculatedColumn(header,5)
  assert.ok(hra>=26);assert.ok(pf>=26);assert.equal(row[hra].value,'');assert.equal(row[hra].type,'text')
  assert.match(row[hra].formula,/\*10%/);assert.match(row[hra].formula,/\$[A-Z]{2}2/);assert.match(row[hra].formula,/LEN\(/)
  assert.equal(sheets[0].table.columns[hra].formula,row[hra].formula);assert.equal(sheets[0].table.columns[salaryColumn(header,1)].formula,undefined)
  const xml=new TextDecoder().decode(await xlsx.buildXlsxBlob(sheets).arrayBuffer())
  assert.match(xml,/<f>/);assert.match(xml,/<calculatedColumnFormula>/);assert.match(xml,/EmployeeSalaryInputs/);assert.match(xml,/xl\/tables\/table1.xml/)
  assert.match(xml,/calcMode="auto" fullCalcOnLoad="1"/)
})

test('forward formula dependencies use the later calculated cell; circular dependencies fail clearly',()=>{
  const a=component(21,'ALLOW_A','Formula'),b=component(22,'ALLOW_B','Formula'),cs=[...components,a,b]
  const t={...template,lines:[{componentId:'21',formula:'ALLOW_B*10%'},{componentId:'22',formula:'BASIC*2'},{componentId:'1',value:'0'}]}
  const [header,row]=build(options({template:t,templates:[t],components:cs})).sheets[0].rows,bIndex=calculatedColumn(header,22)
  const letter=index=>{let result='';for(let n=index+1;n;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result}
  assert.ok(row[calculatedColumn(header,21)].formula.includes(`$${letter(bIndex)}2`))
  const circular={...t,lines:[{componentId:'21',formula:'ALLOW_B+1'},{componentId:'22',formula:'ALLOW_A+1'}]}
  assert.throws(()=>build(options({template:circular,templates:[circular],components:cs})),/Circular salary formula/)
})

test('IF/MIN/MAX/ROUND/percent rules remain formulas; unsupported earned/location/slab/rounding context emits NA with an explanation',()=>{
  const cases=[
    [31,'SUPPORTED','Formula','IF(BASIC>=25000,125,ROUND(MIN(MAX(BASIC,0),25000)*0.5%,0))',undefined],
    [32,'EARNED','Formula','BASIC_EARNED*12%',undefined],[33,'LOC','Formula','BASIC*LOCATION_HRA_RATE',undefined],
    [34,'SLAB','Slab Based','0-10000:5;10000+:10',undefined],[35,'OVERRIDE','Formula','BASIC*10%','Nearest rupee'],
  ]
  const cs=[components[0],...cases.map(([id,code,type])=>component(id,code,type))],t={...template,lines:[{componentId:'1',value:'0'},...cases.map(([id,,,formula,roundingMode])=>({componentId:String(id),formula,roundingMode}))]}
  const {sheets}=build(options({template:t,templates:[t],components:cs})),[headers,row]=sheets[0].rows,reference=sheets.find(sheet=>sheet.name==='References')
  assert.match(row[calculatedColumn(headers,31)].formula,/MIN\(MAX\(/);assert.equal(reference.rows.find(r=>r[1]==='SUPPORTED')[5],'')
  for(const [id,code] of cases.slice(1)) { assert.match(row[calculatedColumn(headers,id)].formula,/NA\(\)/);assert.match(reference.rows.find(r=>r[1]===code)[5],/context|simulator|rounding|slab/i) }
})

test('foreign template guards are part of the actual cell and table formulas for future new rows',()=>{
  const {sheets}=build(options()),[headers,row]=sheets[0].rows,column=calculatedColumn(headers,2)
  assert.match(row[column].formula,/<>"81"/);assert.equal(sheets[0].table.columns[column].formula,row[column].formula)
})

test('a CTC-dependent formula guards inconsistent annual/monthly values without changing those input cells',()=>{
  const c=component(36,'FROM_CTC','Formula'),t={...template,lines:[{componentId:'36',formula:'MONTHLY_CTC*10%'}]}
  const {sheets}=build(options({template:t,templates:[t],components:[c]})),[headers,row]=sheets[0].rows
  assert.equal(row[headers.indexOf('Annual CTC')],'');assert.equal(row[headers.indexOf('Monthly CTC')],'')
  assert.match(row[calculatedColumn(headers,36)].formula,/ABS\(ROUND\(/);assert.match(row[calculatedColumn(headers,36)].formula,/>0\.000001/)
})

test('calculated/previews are stripped with source row numbers, including cached/control-only scaffold rows; ordinary sheets remain unchanged',()=>{
  const {stripEmployeeCalculatedColumns:strip}=helper(),sheet={name:'Employees',headerRow:1,sourceRowNumbers:[2,4,7,8],headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Effective From','HRA [SALARY_CALC:2]','Days [SALARY_PREVIEW:PAYROLL_DAYS]'],
    rows:[['','','81','2026-11-01','999','31'],['SYN-0','0','81','','999','31'],['SYN-1','123.4567','','','100','31'],['','','','','','']]}
  const before=structuredClone(sheet),clean=strip(sheet)
  assert.deepEqual(clean.headers,sheet.headers.slice(0,4));assert.deepEqual(clean.rows,[['SYN-0','0','81',''],['SYN-1','123.4567','','']]);assert.deepEqual(clean.sourceRowNumbers,[4,7]);assert.equal(clean.headerRow,1);assert.deepEqual(sheet,before)
  const ordinary={name:'Employees',headers:['Employee Code'],rows:[['']]};assert.equal(strip(ordinary),ordinary)
})

test('a single edited name format is retained, and duplicate aliases cannot silently replace employee inputs', async () => {
  const headers = ['Employee Code', 'Employee ID', 'Emp Name', 'First Name', 'Last Name', 'Active', 'Portal Access']
  const rows = [
    ['SYN-11', '11', 'Synthetic Employee', 'New', 'Employee', ' 0 ', '1'],
    ['SYN-12', '12', 'Updated Person', 'Synthetic', 'Employee', 'TRUE', 'false '],
    ['SYN-13', '13', 'Other Example', 'Changed', 'Person', 'TRUE', 'FALSE'],
  ]
  let output
  const api = helper(async () => [{ name: 'Employees', headers, rows }], sheets => { output = sheets[0].rows; return new Blob() })
  const prepare = () => api.prepareEmployeeTemplateUpload(new File([], 'example.xlsx'), undefined, 'upsert', [], [employee(), employee(12), employee(13)])
  await prepare()
  assert.deepEqual(output[1].slice(2), ['', 'New', 'Employee', 'FALSE', 'TRUE'])
  assert.deepEqual(output[2].slice(2), ['Updated Person', '', '', 'TRUE', 'FALSE'])
  assert.deepEqual(output[3], rows[2]) // Both edited differently. Keep both for the server's conflict review.
  headers.push('Employee Name')
  await assert.rejects(prepare(), /duplicate Employee Name/)
})

test('template upload strips cached calculated amounts and uses an explicit row template without a picker choice',async()=>{
  let output;const api=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id','HRA [SALARY_CALC:2]'],rows:[['','','','999'],['SYN-1','0','81','999']]},
    {name:'References',headers:['HRA [SALARY_CALC:2]'],rows:[['do not strip this reference sheet']]}],value=>{output=value;return new Blob(['xlsx'])})
  await api.prepareEmployeeTemplateUpload(new File(['fixture'],'template.xlsx'))
  assert.deepEqual(output[0].rows,[['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Apply Mode'],['SYN-1','0','81','Recurring']]);assert.deepEqual(output[1].rows,[['HRA [SALARY_CALC:2]'],['do not strip this reference sheet']])
})

test('canonical upload replaces old dates with recurring mode and retains zero, precision and other sheets',async()=>{
  const sheets=[{name:'Employees',headers:['Employee Code','First Name','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Effective From'],
    rows:[['00017','Example','0','',''],['00018','Other','123.456789','81','2026-07-01'],['','','','','']]},
    {name:'References',headers:['Original'],rows:[['Private backup text remains untouched']]}, {name:'Instructions',headers:['Mode','insert'],rows:[['Rule','Review every row']]}]
  let output;const original=structuredClone(sheets),api=helper(async()=>sheets,value=>{output=value;return new Blob(['xlsx'])}),file=new File(['fixture'],'template.xlsx')
  const result=await api.prepareEmployeeTemplateUpload(file,{templateId:'81'},'update')
  assert.notEqual(result,file);assert.equal(result.name,'template.xlsx')
  assert.deepEqual(output[0].rows[0],['Employee Code','First Name','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Apply Mode'])
  assert.deepEqual(output[0].rows[1],['00017','Example','0','81','Recurring'])
  assert.deepEqual(output[0].rows[2],['00018','Other','123.456789','81','Recurring'])
  assert.deepEqual(output[0].rows[3],['','','','']);assert.deepEqual(output[1].rows,[sheets[1].headers,...sheets[1].rows]);assert.deepEqual(output[2].rows,[sheets[2].headers,...sheets[2].rows])
  assert.deepEqual(sheets,original)
})

test('onboarding profile-only rows receive explicit assignment context; sparse update rows do not',async()=>{
  let output;const sheets=[{name:'Employees',headers:['Employee Code','First Name'],rows:[['NEW-1','Example'],['','']]}]
  const api=helper(async()=>structuredClone(sheets),value=>{output=value;return new Blob(['xlsx'])}),file=new File(['fixture'],'template.xlsx'),context={templateId:'81'}
  assert.equal(await api.prepareEmployeeTemplateUpload(file,context,'update'),file)
  await api.prepareEmployeeTemplateUpload(file,context,'insert')
  assert.deepEqual(output[0].rows[0],['Employee Code','First Name','Salary Template Id','Salary Apply Mode']);assert.deepEqual(output[0].rows[1],['NEW-1','Example','81','Recurring']);assert.deepEqual(output[0].rows[2],['',''])
  assert.equal(await api.prepareEmployeeTemplateUpload(file,context,'upsert',['NEW-1']),file)
  let parsed=false;const noContext=helper(async()=>{parsed=true;return[]})
  assert.equal(await noContext.prepareEmployeeTemplateUpload(file),file);assert.equal(parsed,true)
})

test('profile-only updates ignore the auto-selected template and recurring salary inputs work without a date',async()=>{
  const file=new File(['fixture'],'template.xlsx'),context={templateId:'81'}
  const profile=helper(async()=>[{name:'Employees',headers:['Employee Code','First Name'],rows:[['SYN-1','Example']]}])
  assert.equal(await profile.prepareEmployeeTemplateUpload(file,context,'update'),file)
  let output;const salary=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Effective From'],rows:[['SYN-1','0','2026-07-01']]}],value=>{output=value;return new Blob(['xlsx'])})
  await salary.prepareEmployeeTemplateUpload(file,context,'update')
  assert.deepEqual(output[0].rows[1],['SYN-1','0','81','Recurring'])
  const missingDate=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]'],rows:[['SYN-1','0']]}])
  await assert.doesNotReject(()=>missingDate.prepareEmployeeTemplateUpload(file,context,'update'))
})

test('CTC-only updates are recurring and keep the existing template', async () => {
  const file = new File(['fixture'], 'template.xlsx')
  const sheet = { name: 'Employees', headers: ['Employee Code', 'Monthly CTC', 'Salary Template Id', 'Salary Effective From'],
    rows: [['SYN-1', '0', '81', '2026-07-01'], ['SYN-2', '', '', '']] }
  let output
  const capture = sheets => { output = sheets; return new Blob(['xlsx']) }
  const api = helper(async () => [sheet], capture)
  const unchangedAnnual = { ...employee(), employeeCode: 'SYN-1', annualCtc: 120000.01 }
  const untouchedDownload = helper(async () => [{
    name: 'Employees', headers: ['Employee ID', 'Employee Code', 'Monthly CTC'],
    rows: [['11', 'SYN-1', '10000']],
  }], capture)
  await untouchedDownload.prepareEmployeeTemplateUpload(file, undefined, 'update', ['SYN-1'], [unchangedAnnual])
  assert.deepEqual(output[0].rows, [['Employee ID', 'Employee Code', 'Monthly CTC'], ['11', 'SYN-1', '']])
  await api.prepareEmployeeTemplateUpload(file, { templateId: '81' }, 'update')
  assert.deepEqual(output[0].rows[0], ['Employee Code', 'Monthly CTC', 'Salary Template Id', 'Salary Apply Mode'])
  assert.deepEqual(output[0].rows.slice(1), [['SYN-1', '0', '', 'Recurring'], ['SYN-2', '', '']])
  const mapper = load('utils/smartBulkImport', { './xlsx': { buildXlsxBlob: capture }, './employeeCtc': ctc })
  mapper.prepareMappedBulkImport(file, sheet, fields.employeeImportDefinition(exchange), { EmployeeCode: 0, MonthlyCtc: 1 },
    { operation: 'update', employeeSalaryContext: { templateId: '81' } })
  const [headers, changed, unchanged] = output[0].rows
  assert.ok(!headers.includes('Salary Template Id'))
  assert.equal(changed[headers.indexOf('Annual CTC')], '0')
  assert.equal(changed[headers.indexOf('Salary Apply Mode')], 'Recurring')
  assert.equal(unchanged[headers.indexOf('Salary Apply Mode')], '')
  assert.deepEqual(salaryImport.employeeSalaryImportIssues(headers, Object.fromEntries(headers.map((header, index) => [header, changed[index]])), 2), [])
})

test('upload refuses a conflicting explicit template instead of overwriting it; invalid context and duplicate controls also fail',async()=>{
  const file=new File(['fixture'],'template.xlsx'),context={templateId:'81'}
  const conflicting=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id'],rows:[['SYN-1','0','82']]}])
  await assert.rejects(()=>conflicting.prepareEmployeeTemplateUpload(file,context,'update'),/row 2.*82.*81.*not overwritten/)
  await assert.rejects(()=>conflicting.prepareEmployeeTemplateUpload(file,{templateId:'invalid'}),/saved salary template/)
  const duplicate=helper(async()=>[{name:'Employees',headers:['Employee Code','Salary Template Id','SalaryTemplateId'],rows:[['SYN-1','81','81']]}])
  await assert.rejects(()=>duplicate.prepareEmployeeTemplateUpload(file,context),/duplicate Salary Template Id/)
})

test('a canonical single-sheet CSV remains supported and gains an Employees XLSX sheet after context stamping',async()=>{
  let output;const api=helper(async()=>[{name:'CSV',headers:['Employee Code','First Name'],rows:[['00017','Example']]}],value=>{output=value;return new Blob(['xlsx'])})
  const result=await api.prepareEmployeeTemplateUpload(new File(['code,name\n00017,Example'],'template.csv'),{templateId:'81'},'insert')
  assert.equal(result.name,'template.xlsx');assert.equal(output[0].name,'Employees');assert.equal(output[0].rows[1][0],'00017')
  await assert.rejects(()=>helper(async()=>[{name:'Other',headers:[],rows:[]}]).prepareEmployeeTemplateUpload(new File(['fixture'],'other.xlsx'),{templateId:'81'}),/canonical Employees/)
})

test('actual blank template XLSX → real parser → context-stamped upload preserves input headers, 0, precision and reference sheets',
  {skip:!process.env.FREVO_PLAYWRIGHT_MODULE},async()=>{
    const {chromium}=await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href),browser=await chromium.launch({headless:true,...(process.env.FREVO_CHROMIUM_PATH?{executablePath:process.env.FREVO_CHROMIUM_PATH}:{})})
    try {
      const page=await browser.newPage(),requests=[];await page.route('**/*',route=>{requests.push(route.request().url());return route.abort()})
      const parser=ts.transpileModule(read('utils/importPreview'),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText,moduleUrl='data:text/javascript;base64,'+Buffer.from(parser).toString('base64')
      const parse=async file=>page.evaluate(async({moduleUrl,bytes,name})=>(await import(moduleUrl)).parseImportPreviewSheets(new File([new Uint8Array(bytes)],name)),{moduleUrl,bytes:[...new Uint8Array(await file.arrayBuffer())],name:file.name})
      const parseSources=async file=>page.evaluate(async({moduleUrl,bytes,name})=>(await import(moduleUrl)).parseImportSourceSheets(new File([new Uint8Array(bytes)],name),true),{moduleUrl,bytes:[...new Uint8Array(await file.arrayBuffer())],name:file.name})
      const salarySheets = newSalarySheet()
      salarySheets[0].rows[1][4] = {value:9000, formula:'9000'}
      salarySheets[0].rows[1][6] = 55
      salarySheets[0].rows[2][6] = {value:500,formula:'250+250'}
      const salaries = await salarySheetApi(parseSources).reviewSalarySheet(new File([xlsx.buildXlsxBlob(salarySheets)],'salaries.xlsx'),salaryContextForSheet,salaryPreviews)
      assert.equal(salaries.ignored,1)
      assert.equal(salaries.issues.length,1)
      assert.equal(salaries.issues[0].row,3)
      assert.deepEqual((await parse(salaries.file))[0].rows,[['11','SYN-11','81','Recurring','55']])
      const simple = build(options({ operation:'insert', template:undefined })).sheets
      const simpleHeader = simple[0].rows[0]
      const source = { 'Emp Name':'Synthetic Worker', 'DOJ':'2026-07-01', 'Work Location':'Site', 'State':'Punjab', 'Skill Category':'Skilled',
        'Entry Level CTC':15000, 'Monthly CTC':20000, 'Account No':'00009123456', 'IFSC Code':'TEST0000001',
        'Mobile No':'0123456789', 'Tax Regime':'Old', 'Tax Financial Year':'2026-27' }
      simple[0].rows.push(simpleHeader.map(header => source[header] ?? ''))
      const actual = new File([xlsx.buildXlsxBlob(simple)],'client-employee-insert.xlsx')
      const reviewed = await parse(await helper(parse).prepareEmployeeTemplateUpload(actual, undefined, 'insert'))
      assert.deepEqual(reviewed.map(sheet => sheet.name), ['Employees'])
      const payload = Object.fromEntries(reviewed[0].headers.map((header,index) => [header,reviewed[0].rows[0][index]]))
      assert.equal(payload['Employee Name'],'Synthetic Worker'); assert.equal(payload['Entry Level CTC'],'15000')
      assert.equal(payload['Monthly CTC'],'20000'); assert.equal(payload['Bank Account No'],'00009123456')
      assert.equal(payload['Employee Code'],''); assert.equal(payload['Tax Regime'],'Old')
      assert.equal(payload['Employee Category'],'Skilled'); assert.equal(payload['Date Of Joining'],'2026-07-01')
      assert.ok(!('Salary Apply Mode' in payload) && !('Salary Template Id' in payload))
      const {sheets}=build(options()),blank=new File([xlsx.buildXlsxBlob(sheets)],'blank-template.xlsx'),[empty]=await parse(blank)
      assert.equal(empty.rows.length,0);assert.ok(empty.headers.includes(custom.header));assert.ok(salaryColumn(empty.headers,1)>=0);assert.equal(salaryColumn(empty.headers,5),-1)
      const header=sheets[0].rows[0],row=header.map(()=>''),index=name=>header.indexOf(name)
      row[index('Employee Code')]='00017';row[index('First Name')]='Example';row[salaryColumn(header,1)]='0';row[salaryColumn(header,4)]='123.456789'
      sheets[0].rows.push(row)
      const original=new File([xlsx.buildXlsxBlob(sheets)],'completed-template.xlsx'),api=helper(parse)
      const prepared=await api.prepareEmployeeTemplateUpload(original,{templateId:'81'},'insert'),result=await parse(prepared),employees=result.find(sheet=>sheet.name==='Employees')
      assert.equal(employees.rows[0][salaryColumn(employees.headers,1)],'0');assert.equal(employees.rows[0][salaryColumn(employees.headers,4)],'123.456789')
      assert.equal(employees.rows[0][employees.headers.indexOf('Salary Template Id')],'81');assert.equal(employees.rows[0][employees.headers.indexOf('Salary Apply Mode')],'Recurring');assert.ok(!employees.headers.includes('Salary Effective From'))
      assert.deepEqual(result.find(sheet=>sheet.name==='References'),(await parse(original)).find(sheet=>sheet.name==='References'));assert.deepEqual(requests,[])
    }finally{await browser.close()}
  })
