import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/monthlyAttendanceImport.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports)
const { prepareMonthlyAttendanceImport: prepare, resolveMonthlyAttendancePresent: resolve, hasCalculatedMonthlyPresent } = exports
const header = ['EmployeeCode','WorkingDays','PresentDays','PayableDays','LopDays','Remarks']
const roster = [{employeeId:11,employeeCode:'001',sourceType:'',presentDays:null}]
test('Payroll Days and the previous WorkingDays heading identify the same monthly column', () => {
  const fields = ['EmployeeCode', 'Payroll Days', 'PresentDays', 'PayableDays']
  const row = ['001', '26', '22.5', '23']
  assert.deepEqual(prepare([fields, row], roster, '2026-11'), prepare([header, row], roster, '2026-11'))
  assert.throws(() => prepare([[...fields, 'WorkingDays'], [...row, '30']], roster, '2026-11', 30), /unique/)
  assert.throws(() => prepare([fields, ['001', '30', '25', '27']], [{ ...roster[0], payrollDays: 26, overtimeShiftHours: 8 }], '2026-11', 30), /Payroll Days changed/)
})

test('only explicit extra PayableDays convert to reviewed shift hours, preserving Present and saved hours for comparison', () => {
  const employee = { ...roster[0], payrollDays: 31, overtimeShiftHours: 8, approvedOvertimeHours: 4 }
  const review = (payable, row = employee, present = '27') =>
    prepare([header, ['001', String(row.payrollDays), present, payable]], [row], '2026-11', 30)[0]
  for (const [days, hours] of [[32,8], [33,16], [31.5,4]]) {
    const row = review(String(days))
    assert.deepEqual([row.workingDays, row.presentDays, row.payableDays, row.lopDays], [31,27,31,0])
    assert.deepEqual(row.overtimeImport, { payableDays: days, convertedHours: hours, hours: 4 + hours, expectedHours: 4 })
  }
  assert.equal(review('31').overtimeImport, undefined)
  assert.equal(review('30').lopDays, 1)
  assert.equal(review('31.25', { ...employee, overtimeShiftHours: 8.5 }).overtimeImport.hours, 6.13)
  const saved = { ...employee, approvedOvertimeHours: 12, importedOvertimeHours: 8 }
  assert.equal(review('32', saved).overtimeImport.hours, 12)
  assert.equal(review('33', saved).overtimeImport.hours, 20)
  assert.equal(review('31', saved).overtimeImport, undefined)
  const short = { ...employee, payrollDays: 26, attendanceCycleDays: 31, overtimeShiftHours: 9 }
  assert.equal(review('27', short, '26').overtimeImport.hours, 13)
  assert.throws(() => review('', short), /PayableDays/)
  assert.throws(() => review('32', employee, '32'), /PresentDays/)
  assert.throws(() => review('32', { ...employee, overtimeShiftHours: null }), /shift duration/)
  assert.throws(() => review('32.001'), /two decimals/)
  assert.throws(() => review('122'), /overtime hours/)
  assert.throws(() => review('32', { ...employee, readOnlyReason: 'Payroll locked' }), /Payroll locked/)
  assert.throws(() => prepare([header, ['001', '31', '27', '32']], [employee], '2026-11'), /valid PayableDays/)
})

test('the same workbook respects each employee policy without a worksheet flag or a shift for direct pay', () => {
  const direct = { ...roster[0], payrollDays: 31, allowPayableAbovePayrollDays: true,
    presentCalculation: { paidNonWorkDays: 4, weeklyOffDays: 4, holidayDays: 0, paidLeaveDays: 0 } }
  const standard = { ...roster[0], employeeCode: '002', employeeId: 12, payrollDays: 31, overtimeShiftHours: 8, approvedOvertimeHours: 4 }
  const [one, two] = prepare([header, ['001','31','','33'], ['002','31','27','32']], [direct, standard], '2026-11', 30)
  assert.deepEqual([one.presentDays, one.payableDays, one.lopDays, one.overtimeImport], [27,33,0,undefined])
  assert.deepEqual([two.presentDays, two.payableDays, two.lopDays, two.overtimeImport.hours], [27,31,0,12])
  assert.throws(() => prepare([header, ['001','31','32','33']], [direct], '2026-11', 30), /PresentDays/)
  assert.throws(() => prepare([header, ['001','31','31','1000']], [direct], '2026-11', 30))
})

test('blank Present is calculated from the capped attendance only', () => {
  const employee = { ...roster[0], payrollDays: 31, overtimeShiftHours: 8,
    presentCalculation: { paidNonWorkDays: 4, weeklyOffDays: 4, holidayDays: 0, paidLeaveDays: 0 } }
  const [row] = prepare([header, ['001', '31', '', '32']], [employee], '2026-11', 30)
  assert.deepEqual([row.presentDays, row.payableDays, row.overtimeImport.hours], [27,31,8])
})

test('monthly totals preserve reviewed fractional days and roster identity without creating dates', () => {
  const before=JSON.stringify(roster)
  const [row]=prepare([header,['001','26','20.5','20.5','5.5','Owner-reviewed totals']],roster,'2026-09')
  assert.equal(row.employeeId,11); assert.equal(row.employeeCode,'001'); assert.equal(row.presentDays,20.5); assert.equal(row.payableDays,20.5); assert.equal(row.month,'2026-09'); assert.equal(row.actualPresenceKnown,true)
  assert.equal(JSON.stringify(roster),before); assert.equal(row.attendanceDate,undefined)
  assert.equal(prepare([header,['001','26','0','0','26']],roster,'2026-09')[0].presentDays,0)
})
test('missing presence, duplicates, foreign codes and invalid day inputs are rejected', () => {
  for(const row of [['001','26','','20','6'],['001','26','27','27','0'],['unknown','26','20','20','6'],['001','26','NaN','20','6'],['001','26','20.555','20.555','5.445'],['001','26.5','20','20','6.5'],['001','26','20','27','0']]) assert.throws(()=>prepare([header,row],roster,'2026-09'))
  assert.throws(()=>prepare([header,['001','26','20','20','6'],['001','26','20','20','6']],roster,'2026-09'),/duplicated/)
  assert.throws(()=>prepare([header,['001','26','20','20','6']],[...roster,...roster],'2026-09'),/outside/)
  assert.throws(()=>prepare([['EmployeeCode'],['001']],roster,'2026-09'),/requires/)
})

test('Present defaults Payable when the field is absent or blank; LOP is always derived', () => {
  for (const cells of [
    [['EmployeeCode','WorkingDays','PresentDays'], ['001','31','19.25']],
    [header, ['001','31','19.25','','bad or stale LOP']],
    [header, ['001','31','19.25','19.25','0']],
  ]) {
    const [row] = prepare(cells, roster, '2026-10')
    assert.equal(row.presentDays,19.25); assert.equal(row.payableDays,19.25); assert.equal(row.lopDays,11.75)
  }
  const [zero] = prepare([['EmployeeCode','WorkingDays','PresentDays'],['001','31','0']],roster,'2026-10')
  assert.equal(zero.payableDays,0); assert.equal(zero.lopDays,31)
})

test('older explicit Payable preserves paid leave/WO differences and explicit zero instead of copying Present', () => {
  const [paid] = prepare([header,['001','31','19','23','0']],roster,'2026-10')
  assert.equal(paid.presentDays,19); assert.equal(paid.payableDays,23); assert.equal(paid.lopDays,8)
  const [zero] = prepare([header,['001','31','19','0','0']],roster,'2026-10')
  assert.equal(zero.payableDays,0); assert.equal(zero.lopDays,31)
})

test('optional stable IDs and location columns validate existing ownership without changing the master', () => {
  const owned = [{...roster[0],workLocationId:42,workLocationName:'North location'}], before=JSON.stringify(owned)
  const fields=['EmployeeId','EmployeeCode','WorkLocationId','WorkLocation','WorkingDays','PresentDays','PayableDays']
  const values=['11','001','42','North location','31','20','']
  const [row]=prepare([fields,values],owned,'2026-10')
  assert.equal(row.employeeId,11); assert.equal(row.workLocationId,42); assert.equal(row.workLocationName,'North location'); assert.equal(row.payableDays,20)
  assert.equal(JSON.stringify(owned),before)
  for(const [column,value] of [[0,'12'],[2,'43'],[2,''],[3,'Other location']]) {
    const wrong=[...values]; wrong[column]=value
    assert.throws(()=>prepare([fields,wrong],owned,'2026-10'),/does not match/)
  }
  assert.throws(()=>prepare([fields,values],[], '2026-10'),/outside/)
})

test('legacy code-only files and unassigned primary locations remain supported', () => {
  const [legacy] = prepare([header,['001','26','20','21','999']], [{...roster[0],workLocationId:42,workLocationName:'North'}], '2026-09')
  assert.equal(legacy.workLocationId,42); assert.equal(legacy.payableDays,21); assert.equal(legacy.lopDays,5)
  const [unassigned] = prepare([['EmployeeId','EmployeeCode','WorkLocationId','WorkLocation','WorkingDays','PresentDays'],['11','001','0','','31','0']], [{...roster[0],workLocationId:0}], '2026-10')
  assert.equal(unassigned.workLocationId,0); assert.equal(unassigned.presentDays,0)
})

test('location-part totals cannot overwrite the location calendar and duplicate employee parts are never summed', () => {
  assert.throws(()=>prepare([header,['001','31','15','15','16']],[{...roster[0],sourceType:'ManualLocation'}],'2026-10'),/Location calendar/)
  assert.throws(()=>prepare([header,['001','31','15','15','16'],['001','31','16','16','15']],roster,'2026-10'),/one row per employee/)
})

test('repeated headings are rejected and common spacing variants retain the same identity', () => {
  const fields=['Employee Code','Working Days','Present Days','Payable Days']
  assert.equal(prepare([fields,['001','31','0','']],roster,'2026-10')[0].payableDays,0)
  assert.throws(()=>prepare([[...fields,'PayableDays'],['001','31','20','20','21']],roster,'2026-10'),/unique/)
})

test('calendar-month imports calculate missing Present using the resolved paid non-work total', () => {
  const fields = ['Employee Code', 'Payable Days', 'Remarks']
  const employee = { ...roster[0], presentCalculation: { paidNonWorkDays: 9.5, weeklyOffDays: 8, holidayDays: 1, paidLeaveDays: .5 } }
  const [row] = prepare([fields, ['001', '28', 'October review']], [employee], '2026-10', 31)
  assert.equal(row.presentDays, 18.5)
  assert.equal(row.payableDays, 28)
  assert.equal(row.lopDays, 3)
  assert.equal(row.autoPresentSource, 'calculated')
  assert.match(row.autoPresentExplanation, /8 weekly off, 1 holiday, 0\.5 paid leave/)
  assert.ok(hasCalculatedMonthlyPresent(row.remarks))
  assert.equal(resolve(row, 31, 20).presentDays, 10.5)
  assert.throws(() => prepare([fields, ['001', '28', 'October review']], [employee], '2026-10'), /requires/)
})

test('explicit, saved, and verified dated Present take precedence over inference, including zero', () => {
  const calculation = { paidNonWorkDays: 8, weeklyOffDays: 8, holidayDays: 0, paidLeaveDays: 0, actualPresentDays: 22 }
  const employee = { ...roster[0], sourceType: 'Monthly', presentDays: 24, actualPresenceKnown: true, presentCalculation: calculation }
  const saved = resolve(employee, 31, 20)
  assert.equal(saved.presentDays, 24)
  assert.equal(saved.autoPresentSource, 'saved')
  const dated = resolve({ ...employee, sourceType: 'Date-wise', presentDays: 1 }, 31, 20)
  assert.equal(dated.presentDays, 22)
  assert.equal(dated.autoPresentSource, 'attendance')
  assert.equal(resolve({ ...employee, presentDays: 0 }, 31, 0).presentDays, 0)
  const [explicit] = prepare([header, ['001', '', '0', '20']], [employee], '2026-10', 31)
  assert.equal(explicit.presentDays, 0)
  assert.equal(explicit.autoPresentSource, undefined)
})

test('unavailable and impossible calculations stay in review with a row error', () => {
  const missing = { ...roster[0], presentCalculation: { paidNonWorkDays: 0, weeklyOffDays: 0, holidayDays: 0, paidLeaveDays: 0, unavailableReason: 'Daily attendance is incomplete.' } }
  const excessive = { ...roster[0], employeeId: 12, employeeCode: '002', presentCalculation: { paidNonWorkDays: 8, weeklyOffDays: 8, holidayDays: 0, paidLeaveDays: 0 } }
  const [pending, impossible, explicit] = prepare([header, ['001', '', '', '21'], ['002', '', '', '7'], ['003', '', '24', '28']], [missing, excessive, { ...roster[0], employeeId: 13, employeeCode: '003' }], '2026-10', 31)
  assert.equal(pending.presentDays, null)
  assert.equal(pending.actualPresenceKnown, false)
  assert.match(pending.presentError, /Daily attendance is incomplete/)
  assert.equal(impossible.presentDays, null)
  assert.match(impossible.presentError, /below the 8 paid non-work days/)
  assert.equal(explicit.presentDays, 24)
  assert.equal(explicit.presentError, undefined)
})

test('older exports retain the calculation marker and refresh generated Present if Payable changes', () => {
  const employee = { ...roster[0], sourceType: 'Monthly', presentDays: 20, payableDays: 28, remarks: '[Calculated Present] Prior review',
    presentCalculation: { paidNonWorkDays: 8, weeklyOffDays: 8, holidayDays: 0, paidLeaveDays: 0 } }
  const [unchanged, edited] = ['20','19'].map(present => prepare([header, ['001', '', present, '28', '', employee.remarks]], [employee], '2026-10', 31)[0])
  assert.ok(hasCalculatedMonthlyPresent(unchanged.remarks))
  assert.equal(edited.remarks, 'Prior review')
  const [refreshed] = prepare([header, ['001', '', '20', '29', '', employee.remarks]], [employee], '2026-10', 31)
  assert.equal(refreshed.presentDays, 21)
  assert.ok(hasCalculatedMonthlyPresent(refreshed.remarks))
})

test('monthly import validates and calculates LOP against each employee’s resolved cycle', () => {
  const employees = [{ ...roster[0], payrollDays: 25 }, { ...roster[0], employeeId: 12, employeeCode: '002', payrollDays: 31 }]
  const reviewed = prepare([header, ['001', '31', '19', '22'], ['002', '25', '23', '28']], employees, '2026-10', 31)
  assert.deepEqual(reviewed.map(row => [row.workingDays, row.lopDays]), [[25, 3], [31, 3]])
  assert.throws(() => prepare([header, ['001', '31', '20', '26']], employees, '2026-10', 31), /within the 25 payroll days/)
  const [shortCycle] = prepare([header, ['001', '31', '18', '22']], roster, '2026-10', 24)
  assert.equal(shortCycle.lopDays, 2)
})
