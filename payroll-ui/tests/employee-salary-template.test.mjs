import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const scope = {}
new Function('exports', compile(read('../src/utils/salaryTemplateContext.ts')))(scope)
const helpers = {}
new Function('exports', 'require', compile(read('../src/utils/employeeSalaryTemplate.ts')))(helpers, () => scope)

const foreign = { id: 316748801016, clientId: '33', name: 'Other client salary setup / 3', active: true, annualCtc: '900000', lines: [] }
const owned = { id: 271, clientId: '55', name: 'Selected client template', active: true, annualCtc: '', lines: [] }
const sample = () => ({ id: 5225, clientId: 55, employeeCode: 'SYN-000205', salaryStructureId: '', annualCtc: 436800, salaryJson: '{"11":"28000","12":"8400"}', salaryComponents: { 11: 28000, 12: 8400 } })

test('test payroll cleanup requires an opted-in review matching the payslips listed, including on an already assigned employee', () => {
  const employee = sample()
  const row = { rowNumber: 2, sheet: 'Employees', matchedEmployeeId: employee.id, matchedEmployeeCode: employee.employeeCode,
    matchStatus: 'MatchedByEmployeeId', blockingReasons: [], changes: [{ field: 'removeTestPayslips', oldValue: '2', newValue: '0' }],
    testPayslips: [{ runId: 10, paid: true }, { runId: 11, paid: false }] }
  const review = { reviewToken: 'fixture', totalRows: 1, canImport: true, rows: [row] }
  assert.equal(helpers.reviewedSalaryAssignment(review, [employee], '271').ready, 0)
  const result = helpers.reviewedSalaryAssignment(review, [employee], '271', true)
  assert.equal(result.ready, 1)
  assert.deepEqual(result.decisions[0].fieldChoices, { removeTestPayslips: 'useImported' })
  row.testPayslips.pop()
  assert.equal(helpers.reviewedSalaryAssignment(review, [employee], '271', true).ready, 0)
})

test('employee choices never fall back to a foreign client and support shared/multi-client definitions', () => {
  assert.deepEqual(helpers.employeeSalaryTemplates([foreign], 55), [])
  const shared = { ...owned, id: 272, clientId: '0' }
  const emptyShared = { ...owned, id: 273, clientId: '' }
  const multi = { ...owned, id: 274, clientId: '17:Other;55:Selected|208' }
  const inactive = { ...owned, id: 275, active: false }
  assert.deepEqual(helpers.employeeSalaryTemplates([foreign, owned, shared, emptyShared, multi, inactive], 55).map(row => row.id), [271, 272, 273, 274])
  assert.equal(helpers.assignedEmployeeSalaryTemplate([foreign, owned], 55, ''), undefined)
  assert.equal(helpers.assignedEmployeeSalaryTemplate([foreign, owned], 55, foreign.id), undefined)
  assert.equal(helpers.assignedEmployeeSalaryTemplate([owned], 55, '271:legacy label'), owned)
  assert.equal(helpers.assignedEmployeeSalaryTemplate([owned], 0, owned.id), undefined)
})

test('the salary workspace retains global zero-string and authorized multi-client definitions', () => {
  const rows = [foreign, { ...owned, clientId: '0' }, { ...owned, id: 272, clientId: '' }, { ...owned, id: 273, clientId: '17;55' }, { ...owned, id: 274, clientId: '208|33' }]
  assert.deepEqual(helpers.salaryTemplatesForVisibleClients(rows, new Set(['55'])).map(row => row.id), [271, 272, 273])
})

test('the directory distinguishes an unassigned template from a saved ID awaiting a label', () => {
  for (const id of [undefined, '', '0', '0:legacy']) assert.equal(helpers.currentSalaryTemplateLabel({ salaryStructureId: id }), 'Without salary template')
  assert.equal(helpers.currentSalaryTemplateLabel({ salaryStructureId: '271:legacy' }), 'Template #271')
  assert.equal(helpers.currentSalaryTemplateLabel({ salaryStructureId: '271', salaryTemplateName: 'Main' }), 'Main')
  const mapped = { salaryStructureId: '271', salaryTemplatePolicyId: '271', salaryTemplateName: 'Main',
    latestBulkSalaryAssignment: { salaryTemplateId: '17', salaryTemplateName: 'Older payroll template' } }
  assert.equal(helpers.currentSalaryTemplateLabel(mapped), 'Main')
  assert.notEqual(helpers.employeeSalaryAssignmentKey(mapped), helpers.employeeSalaryAssignmentKey({ ...mapped, salaryTemplatePolicyId: null }))
})

const source = read('../src/pages/EmployeePage.tsx')
const ast = ts.createSourceFile('EmployeePage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const page = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'EmployeePage')
const variables = page.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
const actual = name => {
  const declaration = variables.find(node => ts.isIdentifier(node.name) && node.name.text === name)
  assert.ok(declaration, `actual employee handler ${name} exists`)
  return `var ${declaration.getText(ast)};`
}
const selectedHandlers = ['normalizeEmployeeSalary', 'empLine', 'applyStructure', 'applyCtc', 'applyClient', 'newEmployee', 'editEmployee', 'saveEmployee']
const handlerCode = compile(selectedHandlers.map(actual).join('\n'))

test('employee import opens one progress view after the API confirms a job', async () => {
  const events = []
  let respond
  const context = vm.createContext({
    currentDataScope: { current: 'scope' }, dataScope: 'scope', currentClientFilter: { current: 55 },
    submittingImport: { current: false },
    startEmployeeImport: () => new Promise(resolve => { respond = resolve }),
    Event, window: { dispatchEvent: event => events.push(event.type) },
    setUploadError: value => assert.equal(value, undefined),
    setTrackedJob: job => events.push(job.id),
    setJobOpen: open => events.push(open ? 'progress opened' : 'progress closed'),
  })
  vm.runInContext(compile(actual('runEmployeeImport')), context)
  const start = () => context.runEmployeeImport({}, 55, 'update', 'review', [], () => events.push('review closed'))

  const rejected = start()
  assert.deepEqual(events, [], 'the pending request leaves the review in view')
  respond({ ok: false, data: { errors: ['Review expired.'] } })
  await assert.rejects(rejected, /Review expired/)
  assert.deepEqual(events, [], 'a rejected enqueue must not open a progress popup')

  const accepted = start()
  await start()
  assert.deepEqual(events, [])
  respond({ ok: true, data: { jobId: 'job-123', state: 'Queued' } })
  await accepted
  assert.deepEqual(events, ['hrms:actions-changed', 'review closed', 'job-123', 'progress opened'])
})

function harness(overrides = {}) {
  const calls = { calc: [], saved: [], notices: [], history: [], closed: 0 }
  let context
  context = vm.createContext({
    JSON, String, Number, Error, Object, ...helpers,
    employee: sample(), setup: { salaryStructures: [foreign], salaryComponents: [] }, salaryOverrides: {}, chosenStructure: undefined,
    employee0: { ...sample(), id: 0, clientId: 0, employeeCode: '', annualCtc: 0, salaryJson: '{}', salaryComponents: {} },
    editorGeneration: { current: 0 }, currentClientFilter: { current: 55 }, clientFilter: 55,
    rosterRef: { current: [] }, editorRosterTemplate: { current: '' }, updatedSalary: undefined,
    dataScope: 'test', currentDataScope: { current: 'test' }, saveInFlight: { current: false },
    savedEmployee: null, editedCode: false, editKind: 'none', setSavingEmployee() {}, notifyEmployeeMasterSaved() {},
    setSavedEmployee: value => { context.savedEmployee = value }, setSaveError: value => { context.saveError = value },
    normalizeEmployeeDetails: row => ({ ...row }), inferSalaryOverrides: () => ({}),
    hasDailyRateComponents: () => false, dailyRateSalary: false,
    calcSalary: (ctc, structure) => { calls.calc.push([ctc, structure?.id]); return '{"11":"30000","12":"9000"}' },
    withSalary: (row, salaryJson) => ({ ...row, salaryJson, salaryComponents: Object.fromEntries(Object.entries(JSON.parse(salaryJson)).map(([key, value]) => [key, Number(value)])) }),
    salaryRecord: row => Object.fromEntries(Object.entries(row.salaryComponents).map(([key, value]) => [key, String(value)])),
    notify: (...args) => calls.notices.push(args),
    setEmployee: row => { context.employee = row; context.chosenStructure = helpers.assignedEmployeeSalaryTemplate(context.setup.salaryStructures, row.clientId, row.salaryStructureId) },
    setSalaryOverrides: value => { context.salaryOverrides = value },
    editorReferences: async () => ({ setup: context.setup }),
    setEmployeeInfotype: value => { context.employeeInfotype = value }, employeeInfotype: '0008', changeReason: '',
    setChangeReason() {}, setModalOpen: value => { context.modalOpen = value },
    loadEmployeeHistory: async id => calls.history.push(id),
    calculateSalaryDetails: () => [], toEmployeePayload: row => JSON.parse(JSON.stringify(row)),
    persistEmployee: async payload => { calls.saved.push(payload); return { ok: true, data: { id: payload.id || 99 } } },
    closeModal: () => { calls.closed++ }, load: async () => {},
    ...overrides,
  })
  context.chosenStructure = helpers.assignedEmployeeSalaryTemplate(context.setup.salaryStructures, context.employee.clientId, context.employee.salaryStructureId)
  vm.runInContext(handlerCode, context)
  return { context, calls }
}

test('Edit 0001 changes only Active through the status endpoint and refreshes eligibility', async () => {
  for (const active of [true, false]) {
    const savedEmployee = { ...sample(), isActive: !active }
    const events = []
    const h = harness({
      savedEmployee, employee: { ...savedEmployee, isActive: active }, employeeInfotype: '0001', editKind: 'details',
      updatedSalary: { ...savedEmployee, annualCtc: 500000 }, changeReason: 'Status review',
      setEmployeeActiveStatus: async (...args) => { events.push(args); return { ok: true, data: { isActive: active } } },
      notifyEmployeeMasterSaved: (clientId, change) => events.push([clientId, change.payrollEligibilityChanged]),
      load: async () => events.push('refresh')
    })
    await h.context.saveEmployee()
    assert.deepEqual(events, [[5225, 55, active, 'Status review'], [55, true], 'refresh'])
    assert.equal(h.calls.closed, 1)
    assert.deepEqual(h.calls.saved, [])
    assert.deepEqual(h.calls.calc, [])
  }
})

test('a rejected or unconfirmed activation keeps the edit open and never retries as a master save', async () => {
  for (const response of [{ ok: false, error: 'Use Rehire' }, { ok: true, data: { isActive: false } }]) {
    const savedEmployee = { ...sample(), isActive: false }
    const h = harness({ savedEmployee, employee: { ...savedEmployee, isActive: true }, employeeInfotype: '0001',
      setEmployeeActiveStatus: async () => response })
    await h.context.saveEmployee()
    assert.match(h.context.saveError, /Rehire|not be confirmed/)
    assert.equal(h.calls.closed, 0)
    assert.deepEqual(h.calls.saved, [])
    assert.equal(h.context.saveInFlight.current, false)
  }
})

test('activation plus a designation edit submits one guarded master update', async () => {
  const savedEmployee = { ...sample(), isActive: false, designation: 'Junior' }
  const calls = []
  const h = harness({ savedEmployee, employee: { ...savedEmployee, isActive: true, designation: 'Senior' },
    employeeInfotype: '0001', editKind: 'details',
    persistEmployee: async (row, code, reason, before) => {
      calls.push([row.id, row.isActive, row.designation, code, before])
      return { ok: true, data: { id: row.id } }
    },
    notifyEmployeeMasterSaved: (id, detail) => calls.push([id, detail.payrollEligibilityChanged])
  })
  await h.context.saveEmployee()
  assert.deepEqual(calls, [[5225, true, 'Senior', '0001', false], [55, true]])
  assert.equal(h.calls.closed, 1)
})

test('opening and saving unassigned, unavailable or foreign-bound employees retains the stored pay and assignment', async () => {
  for (const assignment of ['', '0', 'missing', String(foreign.id)]) {
    const employee = { ...sample(), salaryStructureId: assignment }
    const before = JSON.stringify(employee)
    const h = harness({ employee })
    await h.context.editEmployee(employee, '0008')
    assert.equal(JSON.stringify(h.context.employee), before)
    assert.equal(h.context.modalOpen, true)
    assert.equal(h.calls.saved.length, 0, 'opening never posts or assigns a template')
    await h.context.saveEmployee()
    assert.equal(JSON.stringify(h.calls.saved[0]), before)
    assert.equal(h.calls.calc.length, 0, 'unrelated save does not run any template salary formula')
    assert.equal(JSON.stringify(employee), before, 'source directory record is not mutated')
  }
})

test('even an available client default is not automatically selected on opening or creating an employee', async () => {
  const h = harness({ setup: { salaryStructures: [foreign, owned], salaryComponents: [] } })
  const before = JSON.stringify(h.context.employee)
  await h.context.editEmployee(h.context.employee)
  assert.equal(JSON.stringify(h.context.employee), before)
  await h.context.newEmployee()
  assert.equal(h.context.employee.salaryStructureId, '')
  assert.equal(h.context.employee.annualCtc, 0)
  assert.equal(h.context.employee.clientId, 55)
  assert.equal(h.calls.calc.length, 0)
})

test('clearing a loaded personal or bank field stays blank through salary recalculation and save', async () => {
  const employee = {
    ...sample(), salaryStructureId: String(owned.id),
    personalDetails: {}, paymentDetails: {},
    personalJson: '{"aadhaar":"123456789000","pan":"ABCDE1234F","address":"Saved address"}',
    paymentJson: '{"account":"000123456789"}',
  }
  const h = harness({
    employee, setup: { salaryStructures: [owned], salaryComponents: [] },
    personal0: {}, payment0: {}, safeJsonRecord: value => JSON.parse(value || '{}'),
  })
  const detailFunctions = ast.statements.filter(node => ts.isFunctionDeclaration(node)
    && ['normalizeEmployeeDetails', 'numberRecord', 'toEmployeePayload'].includes(node.name?.text))
  vm.runInContext(compile(detailFunctions.map(node => node.getText(ast)).join('\n')), h.context)
  await h.context.editEmployee(employee, '0002')
  const loaded = h.context.employee
  assert.equal(loaded.personalDetails.aadhaarNumber, '123456789000')
  assert.equal(loaded.paymentDetails.bankAccountNo, '000123456789')

  const cleared = h.context.normalizeEmployeeSalary({
    ...loaded,
    personalDetails: { ...loaded.personalDetails, aadhaarNumber: '' },
    paymentDetails: { ...loaded.paymentDetails, bankAccountNo: '' },
  })
  assert.equal(cleared.personalDetails.aadhaarNumber, '')
  assert.equal(cleared.paymentDetails.bankAccountNo, '')
  h.context.setEmployee(cleared)
  await h.context.saveEmployee()
  const saved = h.calls.saved[0]
  assert.equal(saved.personalDetails.aadhaarNumber, '')
  assert.equal(saved.paymentDetails.bankAccountNo, '')
  assert.equal(JSON.parse(saved.personalJson).aadhaar, '')
  assert.equal(JSON.parse(saved.paymentJson).account, '')
  assert.equal(saved.personalDetails.address, 'Saved address')
})

test('changing CTC without a binding or changing client does not invent salary components or a new binding', () => {
  const h = harness({ setup: { salaryStructures: [foreign, owned], salaryComponents: [] } })
  const stored = h.context.employee.salaryJson
  h.context.applyCtc(480000)
  assert.equal(h.context.employee.salaryStructureId, '')
  assert.equal(h.context.employee.annualCtc, 480000)
  assert.equal(h.context.employee.salaryJson, stored)
  h.context.applyClient('33:Other client')
  assert.equal(h.context.employee.clientId, 33)
  assert.equal(h.context.employee.salaryStructureId, '')
  assert.equal(h.context.employee.annualCtc, 480000)
  assert.equal(h.context.employee.salaryJson, stored)
  assert.equal(h.calls.calc.length, 0)
})

test('only an explicit active scoped selection calculates pay; clearing it retains amounts', () => {
  const h = harness({ setup: { salaryStructures: [foreign, owned, { ...owned, id: 272, active: false }], salaryComponents: [] } })
  const before = JSON.stringify(h.context.employee)
  h.context.applyStructure(String(foreign.id)); h.context.applyStructure('272'); h.context.applyStructure('999')
  assert.equal(JSON.stringify(h.context.employee), before)
  assert.equal(h.calls.calc.length, 0)
  h.context.applyStructure(String(owned.id))
  assert.equal(h.context.employee.salaryStructureId, String(owned.id))
  assert.equal(h.calls.calc.length, 1)
  h.context.applyClient('55:Selected client')
  assert.equal(h.context.employee.salaryStructureId, String(owned.id), 'reselecting the same client does not clear its valid assignment')
  const selectedPay = h.context.employee.salaryJson
  const selectedCtc = h.context.employee.annualCtc
  h.context.applyStructure('')
  assert.equal(h.context.employee.salaryStructureId, '')
  assert.equal(h.context.employee.salaryJson, selectedPay)
  assert.equal(h.context.employee.annualCtc, selectedCtc)
  assert.equal(h.calls.calc.length, 1)
})

test('manual Basic Pay edits while unassigned change only the selected stored component', () => {
  const h = harness()
  h.context.empLine('11', '29000')
  assert.equal(h.context.employee.salaryStructureId, '')
  assert.equal(h.context.employee.annualCtc, 436800)
  assert.equal(h.context.employee.salaryComponents[11], 29000)
  assert.equal(h.context.employee.salaryComponents[12], 8400)
  assert.equal(h.calls.calc.length, 0)
})

test('Basic Pay adds and edits Initial CTC independently of current CTC and other inputs', async () => {
  const setup = { salaryStructures: [owned], salaryComponents: [{ id: 91, code: 'INITIAL_CTC' }] }
  const employee = { ...sample(), personalDetails: {}, salaryStructureId: '271', usesDatedSalaryInputs: true }
  const h = harness({ employee, setup, salaryValidationInputs: template => ({ template, components: setup.salaryComponents }) })
  for (const value of ['54000', '84000', '0']) {
    h.context.empLine('91', value)
    assert.equal(h.context.salaryOverrides['91'], value)
    await h.context.saveEmployee()
    const saved = h.calls.saved.at(-1)
    assert.equal(saved.annualCtc, employee.annualCtc)
    assert.deepEqual(saved.salaryComponents, { ...employee.salaryComponents, 91: Number(value) })
  }
})

test('Basic Pay keeps mapped employee inputs and CTC when it opens or the user changes the policy', async () => {
  const other = { ...owned, id: 272, annualCtc: '960000' }
  const employee = { ...sample(), salaryStructureId: '271', salaryTemplatePolicyId: '271',
    salaryComponents: { 11: 0 }, salaryJson: '{"11":0}' }
  const h = harness({ employee, setup: { salaryStructures: [owned, other], salaryComponents: [] } })
  await h.context.editEmployee(employee, '0008')
  assert.equal(h.context.employee.salaryStructureId, '271')
  h.context.applyStructure('272')
  assert.equal(h.context.employee.annualCtc, employee.annualCtc)
  assert.deepEqual({ ...h.context.employee.salaryComponents }, { 11: 0 })
  assert.equal(h.context.employee.salaryStructureId, '272')
  assert.equal(h.context.employee.salaryTemplatePolicyId, '271', 'the save still identifies the assignment that was edited')
  assert.equal(h.calls.calc.length, 0)
})

test('a policy maps Basic Pay inputs by ID or code and leaves derived values to its own formulas', () => {
  const components = [
    { id: 11, code: 'BASIC' }, { id: 12, code: 'PHONE' }, { id: 13, code: 'HRA' }, { id: 14, code: 'UNUSED' }
  ]
  const h = harness({ setup: { salaryStructures: [owned], salaryComponents: components },
    employeeSalaryInputFields: () => [{ code: 'SALARY_INPUT:11' }, { code: 'SALARY_INPUT:12' }] })
  vm.runInContext(compile(actual('inferSalaryOverrides')), h.context)
  const result = h.context.inferSalaryOverrides({ ...sample(), salaryTemplatePolicyId: '271', salaryStructureId: '271',
    salaryComponents: { basic: 20000, 12: 0, HRA: 999, 14: 77 } }, owned)
  assert.deepEqual({ ...result }, { 11: '20000', 12: '0' })
})

test('a template with no positive CTC preset retains the employee CTC during explicit selection', () => {
  for (const annualCtc of ['0', '', '-1', 'NaN', 'Infinity']) {
    const template = { ...owned, annualCtc }
    const h = harness({ setup: { salaryStructures: [foreign, template], salaryComponents: [] } })
    h.context.applyStructure(String(template.id))
    assert.equal(h.context.employee.salaryStructureId, String(template.id))
    assert.equal(h.context.employee.annualCtc, 436800)
    assert.deepEqual(h.calls.calc, [[436800, template.id]])
  }
  const h = harness({ setup: { salaryStructures: [{ ...owned, annualCtc: '600000' }], salaryComponents: [] } })
  h.context.applyStructure(String(owned.id))
  assert.equal(h.context.employee.annualCtc, 600000, 'an explicit positive preset is still applied')
  assert.deepEqual(h.calls.calc, [[600000, owned.id]])
})
