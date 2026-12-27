import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const read = name => readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8')
const load = (name, dependencies = {}) => {
  const exports = {}
  new Function('exports', 'require', ts.transpileModule(read(name), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports, key => dependencies[key])
  return exports
}
const monthly = load('monthlyAttendanceWorkbook')
const { buildMonthlyAttendanceWorkbook: workbook } = monthly
const { pendingAttendanceWorkbook, monthlyInputRules, pendingSalaryDivisors } = load('monthlyAttendanceTemplate', {
  './monthlyAttendanceWorkbook': monthly, './attendanceCycle': load('attendanceCycle'),
})
const { buildXlsxBlob } = load('xlsx')
const { prepareMonthlyAttendanceImport: prepare } = load('monthlyAttendanceImport')
const employee = (id, code, present, payable) => ({ employeeId:id,employeeCode:code,employeeName:`Synthetic ${id}`,workLocationId:42,workLocationName:'North location',
  department:'',month:'2026-10',workingDays:31,presentDays:present,payableDays:payable,lopDays:31-payable,sourceType:'Monthly',remarks:'' })
const value = cell => typeof cell === 'object' ? cell.value : cell

test('pending cycle details use the scoped monthly divisor before any employees are ready', () => {
  const roster = [1, 2, 3].map(id => ({ id, clientId: 7, employeeCode: 'E' + id }))
  const rows = roster.map(({ id }) => ({ employeeId: id, payrollDays: 31, monthlyPayrollDays: id === 3 ? 26 : 30 }))
  const context = { month: '2026-07', clientId: 7, rows }
  assert.deepEqual(pendingSalaryDivisors(roster.slice(0, 2), [], context), [30])
  assert.deepEqual(pendingSalaryDivisors(roster, [], context), [26, 30])
  assert.deepEqual(pendingSalaryDivisors([], [], context), [])
  assert.deepEqual(pendingSalaryDivisors(roster, [], { ...context, clientId: 8 }), [])
})

test('an actual 26th to 25th cycle can use 31 days in November while a fixed divisor remains 30', () => {
  const month = '2026-11'
  const context = { month, clientId: 7, rows: [{ employeeId: 1, payrollDays: 31 }] }
  const roster = [{ id: 1, clientId: 7 }]
  const cycle = { ...employee(1, 'E1', null, 0), month, workingDays: 0, attendanceCycleStartDay: 26, attendanceCycleEndDay: 25 }
  assert.deepEqual(pendingSalaryDivisors(roster, [cycle], context), [31])
  assert.deepEqual(pendingSalaryDivisors(roster, [{ ...cycle, payrollDays: 30 }], context), [30])
})

test('pending payroll export round-trips through Monthly Inputs with the same cycle, override and fixed days', () => {
  const month = '2026-11'
  const pending = [11, 12, 13].map(id => ({ id, clientId: 7, employeeCode: '00' + id }))
  const context = { month, clientId: 7, rows: pending.map(e => ({ employeeId: e.id, workLocationId: 42, workLocationName: 'North location' })) }
  const locations = [{ id: 42, clientId: 7, state: 'Delhi' }, { id: 42, clientId: 8, state: 'Elsewhere' }]
  const rows = [
    { ...employee(12, '0012', null, 0), month, workingDays: 0, payrollDays: 26 },
    { ...employee(11, '0011', null, 0), month, workingDays: 0, attendanceCycleStartDay: 21, attendanceCycleEndDay: 20 },
    { ...employee(13, '0013', 0, 0), month, payrollDays: 30, payrollDaysOverride: 25 },
    { ...employee(14, '0014', 30, 30), month },
    employee(11, '0011', 5, 5),
  ]
  const before = JSON.stringify({ rows, pending })
  assert.deepEqual(pendingSalaryDivisors(pending, rows, context), [25, 26, 31])
  const [sheet] = pendingAttendanceWorkbook(pending, rows, context, locations)
  const cells = sheet.rows.map(row => row.map(cell => String(value(cell))))
  assert.deepEqual(cells.slice(1).map(r => [r[1], ...r.slice(5, 9)]), [
    ['0011', 'Delhi', '31', '', ''], ['0012', 'Delhi', '26', '', ''], ['0013', 'Delhi', '25', '0', '0'],
  ])
  const rules = monthlyInputRules(month, context.rows)
  const roster = rows.slice(0, 3).map(r => ({ ...r, payrollDays: rules.payrollDaysForRow(r), workLocationName: rules.locationName(r) }))
  cells[1][7] = '29.5'
  cells[2][7] = '24'; cells[2][8] = '25'
  const result = prepare(cells, roster, month, 30)
  assert.deepEqual(result.map(r => [r.employeeId, r.presentDays, r.payableDays, r.lopDays]), [[11, 29.5, 29.5, 1.5], [12, 24, 25, 1], [13, 0, 0, 25]])
  assert.equal(JSON.stringify({ rows, pending }), before)
  assert.throws(() => pendingAttendanceWorkbook(pending, rows, { ...context, clientId: 8 }, locations), /scope changed/)
  context.rows[0].monthlyPayrollDays = 31
  context.rows[0].employeeName = 'Synthetic 11'
  const [missing] = pendingAttendanceWorkbook(pending.slice(0, 1), [], context, locations)
  assert.deepEqual(missing.rows[1].map(value), ['11', '0011', 'Synthetic 11', '42', 'North location', 'Delhi', 31, '', '', ''])
  context.rows[1].nativePart = true
  const [editable, review] = pendingAttendanceWorkbook(pending, rows, context, locations)
  assert.equal(value(editable.rows[0][6]), 'Payroll Days')
  assert.equal(review.rows[0][2], 'Payroll Days')
  assert.equal(editable.rows.length, 3)
  assert.equal(review.rows[1][0], '0012')
  assert.match(review.rows[1][3], /Location calendar/)
})

test('monthly export includes stable readable locations, links ordinary Payable to Present and preserves explicit paid differences', () => {
  const rows=[{...employee(11,'00017',20.5,20.5),workLocationState:'Delhi'},employee(12,'SYN-002',18,22),employee(13,'SYN-003',10,0),{...employee(14,'SYN-004',null,0),hasRecordedAttendance:false}]
  const before=JSON.stringify(rows),[sheet]=workbook(rows,'2026-10'), headers=sheet.rows[0].map(value)
  assert.deepEqual(headers,['EmployeeId','EmployeeCode','EmployeeName','WorkLocationId','WorkLocation','State','Payroll Days','PresentDays','PayableDays','Remarks'])
  assert.equal(headers.includes('LopDays'),false); assert.equal(sheet.freezeRows,1); assert.equal(sheet.freezeColumns,3)
  assert.equal(value(sheet.rows[1][1]),'00017'); assert.equal(value(sheet.rows[1][3]),'42'); assert.equal(value(sheet.rows[1][4]),'North location')
  assert.equal(value(sheet.rows[1][5]),'Delhi'); assert.equal(value(sheet.rows[2][5]),'')
  assert.equal(sheet.rows[1][8].formula,'IF(H2="","",H2)'); assert.equal(value(sheet.rows[1][8]),20.5)
  assert.equal(sheet.rows[2][8].formula,undefined); assert.equal(value(sheet.rows[2][8]),22)
  assert.equal(sheet.rows[3][8].formula,undefined); assert.equal(value(sheet.rows[3][8]),0)
  assert.equal(value(sheet.rows[4][7]),''); assert.equal(value(sheet.rows[4][8]),''); assert.equal(sheet.rows[4][8].type,'text')
  assert.equal(JSON.stringify(rows),before)
  assert.throws(()=>workbook(rows,'2026-13'),/valid payroll month/)
})

test('saved payable-only totals retain known paid units and zero while unknown actual presence stays blank', () => {
  const rows=[employee(11,'SYN-PAID',null,31),employee(12,'SYN-ZERO',null,0),{...employee(13,'SYN-MISSING',null,0),workingDays:0}]
  const [sheet]=workbook(rows,'2026-10')
  for(const [index,paid] of [[1,31],[2,0]]) {
    assert.equal(value(sheet.rows[index][7]),''); assert.equal(value(sheet.rows[index][8]),paid); assert.equal(sheet.rows[index][8].formula,undefined)
  }
  assert.equal(value(sheet.rows[3][8]),''); assert.equal(sheet.rows[3][8].formula,'IF(H4="","",H4)')
})

test('blank roster templates keep identity and payroll days, and only entered rows reach review', () => {
  const roster = [
    { ...employee(11, '00017', 18, 22), payrollDays: 26, remarks: 'Paid leave', workLocationState: 'Delhi' },
    { ...employee(12, 'SYN-2', null, 31), sourceType: 'ManualLocation' },
    employee(13, 'SYN-3', 15, 15),
  ]
  const [sheet] = workbook(roster, '2026-10', false)
  const cells = sheet.rows.map(row => row.map(cell => String(value(cell))))
  assert.deepEqual(cells[1], ['11', '00017', 'Synthetic 11', '42', 'North location', 'Delhi', '26', '', '', ''])
  assert.equal(sheet.rows[1][8].formula, 'IF(H2="","",H2)')
  assert.equal(sheet.rows[1][8].type, 'text')
  assert.throws(() => prepare(cells, roster, '2026-10', 31), /at least one employee/)
  cells[1][7] = '0'
  cells[3][7] = '21.5'
  const reviewed = prepare(cells, roster, '2026-10', 31)
  assert.deepEqual(reviewed.map(row => [row.employeeCode, row.presentDays, row.payableDays, row.lopDays]),
    [['00017', 0, 0, 26], ['SYN-3', 21.5, 21.5, 9.5]])
  cells[2][3] = '99'
  assert.throws(() => prepare(cells, roster, '2026-10', 31), /WorkLocationId does not match/)
  cells[2][3] = '42'
  cells[2][7] = '12'
  assert.throws(() => prepare(cells, roster, '2026-10', 31), /Location calendar/)
})

test('monthly workbook uses employee cycle days for pending rows and preserves protected divisors', () => {
  const [sheet] = workbook([
    { ...employee(11,'SYN-NORMAL',19,23), workingDays: 30 },
    { ...employee(12,'SYN-PROTECTED',19,23), workingDays: 30, payrollDays: 25, useRecordedDivisor: true },
    { ...employee(13,'SYN-PENDING',null,0), workingDays: 0 },
    { ...employee(14,'SYN-CYCLE',null,0), workingDays: 0, payrollDays: 25 },
  ], '2028-02')
  assert.deepEqual(sheet.rows.slice(1).map(row => value(row[6])), [29, 30, 29, 25])
  assert.equal(value(sheet.rows[1][8]), 23)
  assert.equal(value(sheet.rows[3][8]), '')
})

test('generated monthly XLSX → real browser parser → reviewed payload retains identity, location, fractions and paid differences',
  { skip: !process.env.FREVO_PLAYWRIGHT_MODULE }, async t => {
    const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
    const browser=await chromium.launch({headless:true,...(process.env.FREVO_CHROMIUM_PATH ? {executablePath:process.env.FREVO_CHROMIUM_PATH} : {})})
    try {
      const page=await browser.newPage(),requests=[]
      await page.route('**/*',route=>{requests.push(route.request().url());return route.abort()})
      const parser=ts.transpileModule(read('importPreview'),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText
      const moduleUrl='data:text/javascript;base64,'+Buffer.from(parser).toString('base64')
      const parse=async sheets=>page.evaluate(async({moduleUrl,bytes})=>(await import(moduleUrl)).parseImportPreviewSheets(new File([new Uint8Array(bytes)],'monthly-attendance.xlsx')),
        {moduleUrl,bytes:[...new Uint8Array(await buildXlsxBlob(sheets).arrayBuffer())]})
      const roster=[{...employee(11,'00017',20.5,20.5),workLocationState:'Delhi'},employee(12,'SYN-002',18,22),employee(13,'SYN-003',10,0)],sheets=workbook(roster,'2026-10')
      const importSheets=async file=>{const [sheet]=await parse(file);return prepare([sheet.headers,...sheet.rows],roster,'2026-10')}
      const reviewed=await importSheets(sheets)
      assert.equal(reviewed[0].employeeCode,'00017'); assert.equal(reviewed[0].workLocationId,42); assert.equal(reviewed[0].presentDays,20.5); assert.equal(reviewed[0].payableDays,20.5); assert.equal(reviewed[0].lopDays,10.5)
      assert.equal(reviewed[1].presentDays,18); assert.equal(reviewed[1].payableDays,22); assert.equal(reviewed[1].lopDays,9)
      assert.equal(reviewed[2].payableDays,0); assert.equal(reviewed[2].lopDays,31)
      await t.test('Payroll pending XLSX accepts excess payable days in Monthly Inputs without a new column', async () => {
        const month = '2026-11'
        const pending = [{ id: 11, clientId: 7, employeeCode: '00017' }]
        const context = { month, clientId: 7, rows: [{ employeeId: 11, workLocationId: 42, workLocationName: 'North location' }] }
        const employees = [{ ...roster[0], month, presentDays: null, payableDays: 0, workingDays: 0,
          attendanceCycleStartDay: 26, attendanceCycleEndDay: 25, payrollDays: 31, overtimeShiftHours: 8 }]
        const exported = pendingAttendanceWorkbook(pending, employees, context, [{ id: 42, clientId: 7, state: 'Delhi' }])
        assert.equal(value(exported[0].rows[1][6]), 31)
        exported[0].rows[1][7] = 27
        exported[0].rows[1][8] = 32
        const [sheet] = await parse(exported)
        const [row] = prepare([sheet.headers, ...sheet.rows], employees, month, 30)
        assert.deepEqual([row.presentDays, row.payableDays, row.lopDays], [27,31,0])
        assert.deepEqual(row.overtimeImport, { payableDays: 32, convertedHours: 8, hours: 8, expectedHours: 0 })
      })
      await t.test('State is informational and does not become an employee or location master update',async()=>{
        const edited=structuredClone(sheets); edited[0].rows[1][5]='Another state'
        const [row]=await importSheets(edited)
        assert.equal(row.workLocationState,'Delhi'); assert.equal(row.workLocationId,42); assert.equal(row.presentDays,20.5)
      })
      await t.test('Excel-recalculated Present/Payable cache and optional blank Payable both follow the entered Present',async()=>{
        const edited=structuredClone(sheets); edited[0].rows[1][7].value=19.25; edited[0].rows[1][8].value=19.25
        const [row]=await importSheets(edited); assert.equal(row.presentDays,19.25); assert.equal(row.payableDays,19.25); assert.equal(row.lopDays,11.75)
        edited[0].rows[1][8]={value:'',style:'input'}
        assert.equal((await importSheets(edited))[0].payableDays,19.25)
      })
      await t.test('foreign or stale location identities and blank Present are rejected before any save',async()=>{
        for (const [column,changed] of [[0,'999'],[3,'43'],[4,'Other location'],[7,'']]) {
          const invalid=structuredClone(sheets); invalid[0].rows[1][column]={value:changed,type:'text'}
          await assert.rejects(()=>importSheets(invalid),/does not match|explicit valid PresentDays/)
        }
      })
      assert.deepEqual(requests,[])
    } finally {await browser.close()}
  })
