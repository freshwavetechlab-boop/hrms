import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const panelFile = resolve(src, 'components/PayRunsPanel.tsx')
const compile = file => ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const employee = (id, clientId = 7, workLocationId = id === 2 ? 20 : 10) => ({ id, clientId, employeeCode: `EMP${id}`, firstName: `Employee ${id}`, lastName: 'Synthetic', isActive: true, workLocationId, annualCtc: 120000 })
const group = (id, clientId, policyBatchId, employeeIds, workLocationId = 0) => ({ id, clientId, policyBatchId, name: `Policy ${policyBatchId} - Group ${id}`, employeeIds, employeeCount: employeeIds.length, isActive: true, workLocationId, workLocationName: 'All locations', workWeek: '', attendanceMode: 'Monthly' })
const savedRun = (id = 17, selectedIds = [1], extra = {}) => ({ id, clientId: 7, clientName: 'Client 7', payPeriod: '2026-10', payDate: '2026-10-28', totalWorkingDays: 31, runType: 'Regular', status: 'Approved', attendancePolicyBatchId: 'P1', runCode: `REG-B-TEST-E-${id}`, runName: 'Saved payroll', employeeCount: selectedIds.length, payrollCost: 100, netPay: 90, requestJson: JSON.stringify({ includedEmployeeIds: selectedIds }), employees: selectedIds.map(employeeId => ({ employeeId, employeeCode: `EMP${employeeId}`, employeeName: `Employee ${employeeId}`, isSkipped: false, grossPay: 100, netPay: 90, detailsJson: '[]' })), ...extra })
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'notice', 'message', 'description'].map(key => text(node.props[key])).join(' ') : ''

// Actual PayRunsPanel hooks and command construction; API services are synthetic
// transports and no application, payroll worker or database is started.
function mount({ runs = [], adjustments = [], bonusOptions = [], reconciliationResults = [], searchParams = '', auth = { user: { id: 9, clientId: null, isActive: true, roles: ['super_admin'], permissions: ['payroll.run', 'security.manage'] } }, extraPolicy = false, missingAttendance = [], missingAttendanceByPeriod = {}, attendanceOverrides = {}, employeeOverrides = {}, locationIssues = {}, savedPayrollByEmployee = {}, workspaceResult, attendanceResult, defaultOnly = false, defaultReadError = '', actionResult, registerResult, deleteResult } = {}) {
  const slots = [], effects = [], detailRequests = [], creates = [], retries = [], forbiddenWrites = [], locationReads = [], confirmations = []
  const navigations = []
  const employees = [employee(1), employee(2), employee(3, 8, 30), ...(extraPolicy ? [employee(4, 7, 20)] : [])]
    .map(row => ({ ...row, ...employeeOverrides[row.id] }))
  const groups = [...(defaultOnly ? [] : [group(11, 7, 'P1', [1, 2])]), group(21, 8, 'P3', [3]), ...(extraPolicy ? [group(12, 7, 'P2', [4])] : [])]
  const clients = [{ id: 7, name: 'Client 7', code: 'C007', isActive: true }, { id: 8, name: 'Client 8', code: 'C008', isActive: true }]
  const locations = [{ id: 10, clientId: 7, name: 'HQ', isActive: true }, { id: 20, clientId: 7, name: 'Site', isActive: true }, { id: 30, clientId: 8, name: 'Other client HQ', isActive: true }]
  const attendanceRows = (clientId, month) => employees.filter(row => row.clientId === clientId && !(missingAttendanceByPeriod[month] ?? missingAttendance).includes(row.id)).map(row => ({ employeeId: row.id, employeeCode: row.employeeCode, employeeName: `${row.firstName} ${row.lastName}`, month, workingDays: 31, presentDays: 31, payableDays: 31, lopDays: 0, remarks: '', sourceType: 'Monthly', ...attendanceOverrides[row.id] }))
  const cache = new Map()
  const bonusPreferences = new Map()
  let cursor = 0, dirty = true, tree
  const search = new URLSearchParams(searchParams)
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const value = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(value, slots[index])) { slots[index] = value; dirty = true } }] },
    useRef: initial => { const index = cursor++; return slots[index] ||= { current: initial } },
    useMemo: (build, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: build() }; return slots[index].value },
    useEffect: (effect, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) { const previous = slots[index]; slots[index] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[index].cleanup?.(); slots[index].cleanup = effect() }) } },
  }
  const noWrite = name => (...args) => { forbiddenWrites.push([name, ...args]); throw Error(`Unexpected ${name} operation`) }
  const registerFiles = [], registerErrors = []
  const services = {
    getClients: async () => clients,
    getPayrollEmployeeOptions: async () => employees,
    getPayRuns: async () => runs,
    getPayrollAdjustments: async () => adjustments,
    getPayrollBonusOptions: async () => bonusOptions,
    getPayrollEmployeeMonthlyGross: async clientId => ({ ok: true, data: Object.fromEntries(employees.filter(row => row.clientId === clientId).map(row => [row.id, 9000 + row.id])) }),
    getPayRun: id => { const pending = deferred(); detailRequests.push({ id, ...pending }); return pending.promise },
    getPayRunDiagnostics: async id => ({ payRunId: id, stepLogs: [], validationIssues: [], exceptions: [], calculationTraces: [], reconciliationResults }),
    createPayRun: body => { const pending = deferred(); creates.push({ body: structuredClone(body), ...pending }); return pending.promise },
    retryPayRun: (...args) => { const pending = deferred(); retries.push({ args, ...pending }); return pending.promise },
    createSelectedPayRunDraft: noWrite('held draft'), cancelPayrollAdjustment: noWrite('cancel adjustment'), deletePayRun: deleteResult ?? noWrite('delete payroll'),
    runPayRunAction: actionResult ?? noWrite('payroll action'), savePayrollAdjustment: noWrite('save adjustment'), getPayRunRegister: registerResult ?? noWrite('unexpected register request'),
  }
  const defaults = {
    tax: {}, schedule: { salaryDays: 'Actual days', fixedDays: '' }, statutory: {}, salaryComponents: [], salaryStructures: [], payslipTemplates: [],
  }
  function dependency(request, owner) {
    if (request === 'react') return react
    if (request === 'react/jsx-runtime') return jsx
    if (request === 'antd' || request === '@ant-design/icons') return new Proxy({}, { get: (_, name) => name === 'Modal' ? { confirm: options => confirmations.push(options) } : String(name) })
    if (request === 'react-router-dom') return { Link: 'Link', useNavigate: () => path => navigations.push(path), useSearchParams: () => [search, () => { throw Error('Unexpected route write') }] }
    if (request.endsWith('.css')) return {}
    if (request === '../services/payrollService') return services
    if (request === '../services/employeeMasterChanges') return { onEmployeeMasterSaved: () => () => {} }
    if (request === '../services/payrollWorkspaceService') return { getPayrollWorkspaceResult: async (_locations, forceRefresh) => workspaceResult ? workspaceResult(forceRefresh, { clients, employees, runs, setup: defaults, adjustments, groups, locations }) : ({ ok: true, data: { clients, employees, runs, setup: defaults, adjustments, groups, locations } }) }
    if (request === '../services/settingsService') return { getSetup: async () => defaults, getWorkLocations: async () => locations }
    if (request === '../services/leaveAttendanceService') return {
      getAttendanceGroups: async () => groups,
      getDefaultPayrollAttendancePolicyResult: async clientId => defaultReadError ? { ok: false, error: defaultReadError } : ({ ok: true, data: {
        clientId, isConfigured: true, workWeek: 'Saturday-Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31,
      } }),
      getMonthlyAttendance: async (clientId, month) => attendanceRows(clientId, month),
      getMonthlyAttendanceResult: async (clientId, month) => attendanceResult ? attendanceResult({ ok: true, data: attendanceRows(clientId, month) }) : ({ ok: true, data: attendanceRows(clientId, month) }),
    }
    if (request === '../services/payrollLocationService') return { getPayrollLocationAttendance: async (clientId, month, policyBatchId, groupIds) => {
      locationReads.push({ clientId, month, policyBatchId, groupIds })
      const isDefault = policyBatchId === `default:${clientId}` && !groupIds.length
      const scopedIds = new Set(groups.filter(row => row.clientId === clientId && row.isActive).flatMap(row => row.employeeIds))
      const ids = new Set(isDefault ? employees.filter(row => row.clientId === clientId && !scopedIds.has(row.id)).map(row => row.id)
        : groups.filter(row => groupIds.includes(row.id) && row.clientId === clientId).flatMap(row => row.employeeIds))
      return { ok: true, data: { clientId, month, policyBatchId, groupIds, storageAvailable: false, version: `scope-${clientId}-${policyBatchId}`, rows: employees.filter(row => ids.has(row.id) && row.clientId === clientId).map(row => ({ key: `employee:${row.id}`, employeeId: row.id, workLocationId: row.workLocationId, workLocationName: locations.find(location => location.id === row.workLocationId)?.name, nativePart: false, recorded: true, issue: locationIssues[row.id] || '', savedPayRunId: savedPayrollByEmployee[row.id] })) } }
    } }
    if (request === './AuthGate') return { useAuthSession: () => auth }
    if (request === './agentic/PayrollAgenticBridge') return { usePayrollNativeTool: () => null, usePayrollNativeState() {}, usePayrollAgenticPage() {} }
    if (request === '../hooks/useRecruitmentPreferences') return { useSessionPreference: (key, initial) => {
      if (key.startsWith('payroll.bonus:')) {
        const [, refresh] = react.useState(0)
        return [bonusPreferences.get(key) ?? initial, value => { bonusPreferences.set(key, value); refresh(count => count + 1) }]
      }
      return react.useState(key.startsWith('payroll.context.client:') ? 7 : key.startsWith('payroll.context.period:') ? '2026-10' : initial)
    } }
    if (request === '../data/payrollDefaults') return { setup0: defaults }
    if (request === './ClientOption') return { clientChoice: row => ({ value: row.id, label: row.name, code: row.code }) }
    if (request === '../utils/salary') return { money: value => `INR ${Number(value || 0)}` }
    if (request === '../utils/payrollFormulaWorkbook') return { preparePayrollFormulaWorkbookRequest: (clientId, period, policy, ids) => {
      if (!clientId || !policy || !ids.length) throw Error('Choose employees')
      return { clientId, period, ids }
    }, buildPayrollFormulaWorkbook: noWrite('formula download') }
    if (request === '../services/payrollCalculationService') return { getPayrollFormulaWorkbook: noWrite('formula request') }
    if (request === '../features/payroll/adjustmentImport') return { componentToAdjustmentType: () => 'Earning', prepareAdjustmentImports: noWrite('adjustment import') }
    if (request === '../utils/xlsx') return { downloadXlsx: noWrite('download'), downloadOfficeBlob: (...args) => registerFiles.push(args) }
    if (request === './ToastProvider') return { useToast: () => () => {}, toast: { error: message => registerErrors.push(message) } }
    if (request.startsWith('../utils/') || request === './attendanceCycle' || request === './monthlyAttendanceWorkbook') return load(resolve(dirname(owner), request + '.ts'))
    return { default: request.replace(/^.*\//, ''), PageHeaderPortal: 'PageHeaderPortal' }
  }
  function load(file) {
    if (cache.has(file)) return cache.get(file)
    if (!existsSync(file)) throw Error(`Missing test dependency ${file}`)
    const exports = {}; cache.set(file, exports)
    new Function('exports', 'require', 'window', compile(file))(exports, request => dependency(request, file), globalThis.window ?? new EventTarget())
    return exports
  }
  const panel = load(panelFile).default
  const all = (predicate, node) => {
    if (Array.isArray(node)) return node.flatMap(child => all(predicate, child))
    if (!node?.props) return []
    return [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'action', 'notice', 'footer', 'message', 'description', 'leading', 'employeeSelection', 'monthlyProgress'].flatMap(key => all(predicate, node.props[key]))]
  }
  const render = () => {
    let iterations = 0
    do { dirty = false; cursor = 0; tree = panel({}); const current = effects.splice(0); current.forEach(effect => effect()); if (++iterations > 40) throw Error('PayRunsPanel hooks did not settle') } while (dirty)
  }
  render()
  const one = predicate => all(predicate, tree)[0]
  return { render, creates, retries, detailRequests, forbiddenWrites, locationReads, confirmations, registerFiles, registerErrors, navigations, one, text: () => text(tree),
    review: props => {
      const view = load(panelFile).PayRunReview({ busy: false, materialVarianceCount: 0, action: noWrite('payroll action'), diagnostics: null, ...props })
      return { one: predicate => all(predicate, view)[0], text: () => text(view) }
    },
    checklist: (content, predicate) => all(predicate, content)[0],
    picker: () => one(props => Array.isArray(props.includedIds) && typeof props.onChange === 'function' && props.clientId !== undefined),
    action: () => one(props => props['data-testid'] === 'regular-run-payroll'),
    journey: () => one(props => typeof props.preparation === 'boolean' && Array.isArray(props.steps)),
    progress: () => one(props => props.progress?.total !== undefined)?.progress,
    client: () => one(props => props.ariaLabel === 'Client'), location: () => one(props => props.ariaLabel === 'Working locations'),
    policy: () => one(props => props.optionFilterProp === 'label' && props.options?.some(option => option.value === 'P1' || option.value === 'P2' || option.value === 'default:7')),
    nav: label => one(props => props.type === 'button' && text(props.children) === label),
    retry: () => one(props => props['data-testid'] === 'retry-failed-payroll'),
    unmount: () => slots.forEach(slot => slot?.cleanup?.()) }
}
const flush = async h => { for (let i = 0; i < 12; i++) { await Promise.resolve(); h.render() } }

test('monthly progress opens scoped attendance and Basic Pay with the selected payroll month', async () => {
  const h = mount({ searchParams: 'source=attendance-review&clientId=7&period=2026-11&policyBatchId=P1&groupIds=11&employeeIds=&step=run',
    missingAttendance: [1], employeeOverrides: { 2: { annualCtc: 0 } },
    auth: { user: { id: 9, clientId: null, isActive: true, roles: ['super_admin'], permissions: ['payroll.run', 'attendance.manage', 'employees.manage'] } } })
  await flush(h)
  const progress = h.one(props => typeof props.onOpenAttendance === 'function')
  assert.ok(progress)
  const editor = progress.renderAttendanceEditor([1], 'upload', () => {})
  assert.equal(editor.props.reviewMonth, '2026-11')
  assert.equal(editor.props.embeddedAction, 'upload')
  assert.deepEqual(editor.props.metadata.map(row => row.employeeId), [1])
  const ctc = new URL(progress.employeeCtcLink(employee(2)), 'http://localhost')
  assert.equal(ctc.pathname, '/employees/master')
  assert.deepEqual(Object.fromEntries(ctc.searchParams), { clientId: '7', employeeId: '2', edit: '0008', payPeriod: '2026-11' })
  progress.onOpenAttendance([1])
  const attendance = new URL(h.navigations[0], 'http://localhost')
  assert.equal(attendance.pathname, '/attendance')
  assert.equal(attendance.searchParams.get('period'), '2026-11')
  assert.equal(attendance.searchParams.get('clientId'), '7')
  assert.equal(attendance.searchParams.get('employeeIds'), '1')
  progress.onOpenEmployees([2], true)
  const review = new URL(h.navigations[1], 'http://localhost')
  assert.equal(review.pathname, '/employees/master')
  assert.deepEqual(Object.fromEntries(review.searchParams), { source: 'payroll-review', clientId: '7', payPeriod: '2026-11', employeeIds: '2', upload: 'update' })
})

test('Continue from Attendance reopens the one matching Draft at its blocker while a different selection stays in preparation', async () => {
  const draft = savedRun(17, [1, 2], { status: 'Draft', attendancePolicyBatchId: 'default:7', requestJson: '{"IncludedEmployeeIds":[1,2]}' })
  const other = savedRun(19, [2], { status: 'Draft', attendancePolicyBatchId: 'default:7' })
  const summaries = [other, draft].map(run => ({ ...run, employees: [] }))
  const source = 'source=attendance-review&clientId=7&period=2026-10&policyBatchId=default%3A7'
  const h = mount({ defaultOnly: true, searchParams: `${source}&employeeIds=2,1&step=run`, runs: summaries,
    reconciliationResults: [{ checkName: 'GL debit equals GL credit', status: 'Failed', differenceAmount: 9124.09 }],
  })
  await flush(h)
  assert.deepEqual(h.detailRequests.map(request => request.id), [17])
  assert.match(h.text(), /Opening saved draft #\s*17/)
  assert.equal(h.action(), undefined)
  h.detailRequests[0].resolve(draft); await flush(h)
  assert.equal(h.journey().preparation, false)
  assert.deepEqual(h.journey().resumeAt, { runId: 17, stepId: 'validation' })
  assert.equal(h.forbiddenWrites.length, 0)
  assert.equal(h.creates.length, 0)

  for (const query of ['employeeIds=1&step=run', 'employeeIds=1,2&step=employees']) {
    const otherScope = mount({ defaultOnly: true, searchParams: `${source}&${query}`, runs: summaries })
    await flush(otherScope)
    assert.equal(otherScope.detailRequests.length, 0)
    assert.equal(otherScope.forbiddenWrites.length, 0)
  }
})

test('a draft that changed during the Attendance return does not replace preparation', async () => {
  const draft = savedRun(17, [1, 2], { status: 'Draft', attendancePolicyBatchId: 'default:7' })
  const searchParams = 'source=attendance-review&clientId=7&period=2026-10&policyBatchId=default%3A7&employeeIds=1,2&step=run'
  const h = mount({ defaultOnly: true, searchParams, runs: [{ ...draft, employees: [] }] })
  await flush(h)
  h.detailRequests[0].resolve({ ...draft, status: 'Approved' }); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.match(h.text(), /Saved draft #17 could not be restored/)
  assert.equal(h.forbiddenWrites.length, 0)
})

test('changing month while reopening a saved Draft ignores the late result', async () => {
  const draft = savedRun(17, [1, 2], { status: 'Draft', attendancePolicyBatchId: 'default:7' })
  const searchParams = 'source=attendance-review&clientId=7&period=2026-10&policyBatchId=default%3A7&employeeIds=1,2'
  const h = mount({ defaultOnly: true, searchParams, runs: [{ ...draft, employees: [] }] })
  await flush(h)
  h.one(props => props.type === 'month').onChange({ target: { value: '2026-09' } }); await flush(h)
  h.detailRequests[0].resolve(draft); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.equal(h.journey().resumeAt, undefined)
  assert.equal(h.forbiddenWrites.length, 0)
})

test('employees with missing attendance remain visible in progress and cannot enter the next selection', async () => {
  const message = 'Review the effective salary template; no template was guessed.'
  const h = mount({ missingAttendance: [1], locationIssues: { 1: message } })
  await flush(h)
  h.picker().onChange([1]); await flush(h)
  assert.deepEqual(h.progress().attendancePending.map(row => row.employeeCode), ['EMP1'])
  assert.deepEqual(h.picker().includedIds, [2])
  assert.match(text(h.journey().steps.find(step => step.id === 'attendance').content), /Open attendance review/)
  assert.equal(h.creates.length, 0)
})

test('Run payroll shows reconciliation contributors in the checklist and Next opens the same run without locking it', async () => {
  const selected = savedRun(17, [1, 2], { status: 'Draft' })
  const h = mount({ runs: [selected], reconciliationResults: [
    { checkName: 'GL debit equals GL credit', status: 'Failed', differenceAmount: 1849.68, affectedEmployees: [
      { employeeId: 2, employeeCode: 'EMP2', employeeName: 'Employee 2', differenceAmount: 1849.68, unit: 'Amount', reason: 'Deductions exceed gross earnings.' },
    ] },
  ] })
  await flush(h)
  h.detailRequests[0].resolve(selected); await flush(h)
  const validation = h.journey().steps.find(step => step.id === 'validation')
  const summary = h.checklist(validation.content, props => Array.isArray(props.blockers))
  assert.equal(summary.blockers[0].reconciliation.affectedEmployees[0].employeeCode, 'EMP2')
  assert.equal(typeof summary.onChanged, 'function')
  assert.match(text(validation.content), /View employee calculations & diagnostics/)
  for (const label of ['Run payroll', 'Review & correct', 'Run history']) assert.ok(h.nav(label))
  const quickLock = h.checklist(h.journey().action, props => props.className === 'lock-action')
  assert.equal(quickLock.disabled, true)
  assert.ok(text(h.journey().action).includes(quickLock.title))
  const lock = h.journey().steps.find(step => step.id === 'lock')
  h.checklist(lock.content, props => text(props.children) === 'Next · Review & correct' && typeof props.onClick === 'function').onClick()
  await flush(h)
  assert.equal(h.nav('Review & correct')['aria-current'], 'page')
  assert.equal(h.one(props => props.selected?.id === selected.id && !!props.diagnostics).selected.status, 'Draft')
  h.nav('Run history').onClick(); await flush(h)
  const opened = h.one(props => typeof props.openRun === 'function').openRun(selected)
  h.detailRequests.at(-1).resolve(selected); await opened; await flush(h)
  assert.deepEqual(h.journey().resumeAt, { runId: 17, stepId: 'validation' })
  assert.equal(h.forbiddenWrites.length, 0)
})

test('Run payroll checks a timed-out lock without resending it and can then approve the same run', async () => {
  const selected = savedRun(17, [1, 2], { status: 'Draft' })
  const pending = { ...selected, status: 'Pending Approval' }
  const writes = []
  const h = mount({ runs: [selected], auth: { user: { id: 9, clientId: 7, isActive: true, roles: ['payroll_approver'], permissions: ['payroll.run', 'payroll.approve'] } },
    actionResult: async (id, action) => {
      writes.push({ id, action })
      return action === 'submit' ? { ok: false, status: 408, error: 'Request timed out.' }
        : { ok: true, data: { ...pending, status: 'Approved' } }
    },
  })
  await flush(h)
  h.detailRequests[0].resolve(selected); await flush(h)
  const action = event => h.checklist(h.journey().action, props => props['data-mail-event'] === event)
  assert.equal(action('PAYRUN.SUBMIT').disabled, false)
  assert.equal(action('PAYRUN.SUBMIT')['data-lock-state'], 'open')
  assert.equal(action('PAYRUN.SUBMIT').className, 'regular-launch-button')
  assert.equal(action('PAYRUN.SUBMIT')['data-mail-resource-id'], 17)
  assert.match(text(h.one(props => props.className === 'regular-review-payroll').children), /Review payroll/)
  assert.equal(action('PAYRUN.APPROVED').disabled, true)
  action('PAYRUN.SUBMIT').onClick(); await flush(h)
  assert.equal(action('PAYRUN.SUBMIT')['data-lock-state'], 'locking')
  assert.equal(action('PAYRUN.SUBMIT').disabled, true)
  assert.deepEqual(writes, [{ id: 17, action: 'submit' }])
  assert.deepEqual(h.detailRequests.map(request => request.id), [17, 17])
  assert.equal(action('PAYRUN.APPROVED').disabled, true)
  h.detailRequests[1].resolve(pending); await flush(h)
  assert.equal(h.nav('Run payroll')['aria-current'], 'page')
  assert.match(h.text(), /Saved run #17 is now Pending Approval/)
  assert.equal(action('PAYRUN.SUBMIT').disabled, true)
  assert.equal(action('PAYRUN.SUBMIT')['data-lock-state'], 'locked')
  assert.match(text(action('PAYRUN.SUBMIT').children), /Payroll locked/)
  assert.equal(action('PAYRUN.APPROVED').disabled, false)
  action('PAYRUN.APPROVED').onClick(); await flush(h)
  assert.deepEqual(writes, [{ id: 17, action: 'submit' }, { id: 17, action: 'approve' }])
  assert.equal(h.journey().status, 'approved')
  assert.equal(h.forbiddenWrites.length, 0)
})

test('a rejected lock stays open and Review payroll remains read-only', async () => {
  const draft = savedRun(17, [1, 2], { status: 'Draft' })
  const writes = []
  const h = mount({ runs: [draft], actionResult: async (id, path) => {
    writes.push([id, path])
    return { ok: false, status: 400, error: 'Sample lock rejection' }
  } })
  await flush(h)
  h.detailRequests[0].resolve(draft); await flush(h)
  const lock = () => h.one(props => props['data-mail-event'] === 'PAYRUN.SUBMIT')
  lock().onClick(); await flush(h)
  assert.equal(lock()['data-lock-state'], 'open')
  assert.equal(lock().disabled, false)
  assert.match(h.text(), /Sample lock rejection/)
  h.one(props => props.className === 'regular-review-payroll').onClick(); await flush(h)
  assert.equal(h.nav('Review & correct')['aria-current'], 'page')
  assert.deepEqual(writes, [[17, 'submit']])
})

test('profile warnings identify affected employees once and keep the draft ready to lock', () => {
  const h = mount()
  const selected = savedRun(17, [1, 2, 3], { status: 'Draft' })
  const stepName = 'Employee Master Validation'
  const validationIssues = ['Gender is missing.', 'Date of birth is missing.'].map((message, i) =>
    ({ employeeId: i + 1, issueType: 'MissingPersonalData', stepName, message, isBlocking: false }))
  const diagnostics = { payRunId: 17, validationIssues, exceptions: [], reconciliationResults: [], calculationTraces: [],
    stepLogs: [{ stepName, status: 'Success', warning: validationIssues.map(row => row.message).join(' | ') }] }
  const review = h.review({ selected, diagnostics })
  assert.match(review.text(), /2 warnings to review/)
  assert.equal(review.one(props => props.className === 'lock-action').disabled, false)
  const table = review.one(props => props.rowLabel === 'Employees')
  const render = table.columns.find(column => column.key === 'employeeName').render
  assert.match(text(render(table.rows[0])), /Employee 1.*Gender is missing/)
  assert.match(text(render(table.rows[1])), /Employee 2.*Date of birth is missing/)
  assert.doesNotMatch(text(render(table.rows[2])), /missing/)
  const other = h.review({ selected, diagnostics: { ...diagnostics, payRunId: 18 } })
  assert.doesNotMatch(other.text(), /warnings to review/)
})

test('a saved reconciliation failure highlights the affected employee first and blocks locking the draft', () => {
  const h = mount()
  const selected = savedRun(17, [1, 2], { status: 'Draft' })
  const diagnostics = { payRunId: selected.id, stepLogs: [], validationIssues: [], exceptions: [], calculationTraces: [], reconciliationResults: [
    { id: 1, checkName: 'GL debit equals GL credit', status: 'Failed', differenceAmount: 1849.68, affectedEmployees: [
      { employeeId: 2, employeeCode: 'EMP2', expectedAmount: 0, actualAmount: 1849.68, differenceAmount: 1849.68, unit: 'Amount', reason: 'Saved deductions exceed gross earnings.' },
    ] },
  ] }
  const review = h.review({ selected, diagnostics })
  assert.match(review.text(), /Payroll needs attention · 1 affected employee/)
  assert.match(review.text(), /GL debit equals GL credit failed\. Difference ₹1,849\.68/)
  const table = review.one(props => props.rowLabel === 'Employees')
  assert.deepEqual(table.rows.map(row => row.employeeId), [2, 1])
  assert.equal(table.rowClassName(table.rows[0]), 'payroll-review-blocking-row')
  assert.equal(table.rowClassName(table.rows[1]), '')
  assert.match(text(table.columns.find(column => column.key === 'blockingIssue').render(table.rows[0])), /Saved deductions exceed gross earnings/)
  const lock = review.one(props => props.className === 'lock-action')
  assert.equal(lock.disabled, true)
  assert.match(lock.title, /Resolve the blocking checks/)
  assert.ok(review.text().includes(lock.title))
  assert.equal(review.one(props => props.className === 'approve-action'), undefined)
  assert.equal(review.one(props => props.className === 'secondary recall-action'), undefined)
  const otherRunReport = h.review({ selected, diagnostics: { ...diagnostics, payRunId: 18 } })
  const lockWithoutReport = otherRunReport.one(props => props.className === 'lock-action')
  assert.equal(lockWithoutReport.disabled, true)
  assert.match(lockWithoutReport.title, /check|diagnostic/i)
  assert.ok(otherRunReport.text().includes(lockWithoutReport.title))
  assert.deepEqual(otherRunReport.one(props => props.rowLabel === 'Employees').rows.map(row => row.employeeId), [1, 2])
  const cleared = h.review({ selected, diagnostics: { ...diagnostics, reconciliationResults: [] } })
  assert.equal(cleared.one(props => props.className === 'lock-action').disabled, false)
  assert.equal(h.forbiddenWrites.length, 0)
})

test('an approver can recall an unpaid pending run with a blocker and cannot approve or recall past the allowed state', () => {
  const approver = { user: { id: 9, clientId: 7, isActive: true, roles: ['payroll_approver'], permissions: ['payroll.approve'] } }
  const h = mount({ auth: approver })
  const selected = savedRun(17, [1], { status: 'Pending Approval' })
  const diagnostics = { payRunId: 17, stepLogs: [], validationIssues: [], exceptions: [], calculationTraces: [], reconciliationResults: [
    { id: 1, checkName: 'GL debit equals GL credit', status: 'Failed', differenceAmount: 1849.68 },
  ] }
  const approve = review => review.one(props => props.className === 'approve-action')
  const recall = review => review.one(props => props.className === 'secondary recall-action')
  const unchecked = h.review({ selected })
  assert.equal(approve(unchecked).disabled, true)
  assert.match(approve(unchecked).title, /check|diagnostic/i)
  assert.ok(unchecked.text().includes(approve(unchecked).title))
  assert.equal(approve(h.review({ selected, diagnostics: { ...diagnostics, reconciliationResults: [] } })).disabled, false)
  const blocked = h.review({ selected, diagnostics })
  assert.equal(approve(blocked).disabled, true)
  assert.equal(recall(blocked).disabled, false)
  const paidEmployee = { ...selected.employees[0], paymentStatus: 'Paid' }
  assert.equal(recall(h.review({ selected: { ...selected, employees: [paidEmployee] } })), undefined)
  const withoutPermission = mount().review({ selected, diagnostics: { ...diagnostics, reconciliationResults: [] } })
  assert.equal(approve(withoutPermission).disabled, true)
  assert.ok(withoutPermission.text().includes(approve(withoutPermission).title))
  assert.equal(h.forbiddenWrites.length, 0)
})

test('Regular Run loads the Default Policy for another month and queues the exact unassigned selection', async () => {
  const h = mount({ defaultOnly: true })
  await flush(h)
  assert.equal(h.policy().value, 'default:7')
  assert.deepEqual(h.picker().employees.map(row => row.id), [1, 2])
  h.one(props => props.type === 'month').onChange({ target: { value: '2026-08' } }); h.render(); await flush(h)
  assert.deepEqual(h.locationReads.at(-1), { clientId: 7, month: '2026-08', policyBatchId: 'default:7', groupIds: [] })
  assert.equal(h.creates.length, 0)
  h.picker().onChange([2]); h.render(); await flush(h)
  assert.equal(h.action().disabled, false)
  h.action().onClick(); await flush(h)
  assert.equal(h.creates.length, 1)
  const { clientId, payPeriod, attendancePolicyBatchId, attendanceGroupIds, includedEmployeeIds, excludedEmployeeIds } = h.creates[0].body
  assert.deepEqual({ clientId, payPeriod, attendancePolicyBatchId, attendanceGroupIds, includedEmployeeIds, excludedEmployeeIds }, {
    clientId: 7, payPeriod: '2026-08', attendancePolicyBatchId: 'default:7', attendanceGroupIds: [], includedEmployeeIds: [2], excludedEmployeeIds: [],
  })
})

test('a failed Default Policy read is distinct from an empty payroll policy list', async () => {
  const h = mount({ defaultOnly: true, defaultReadError: 'Default policy read timed out.' })
  await flush(h)
  assert.match(h.text(), /Default policy read timed out/)
  assert.doesNotMatch(h.text(), /No policy configured/)
  assert.equal(h.creates.length, 0)
})

test('the employee roster shows gross for the active client alongside its current CTC inputs', async () => {
  const h = mount(); await flush(h)
  const roster = () => h.one(props => props.selectionScope && Array.isArray(props.employees))
  assert.equal(h.nav('Employees'), undefined)
  assert.equal(h.nav('Locations'), undefined)
  const openSelection = () => h.checklist(h.journey().steps.find(step => step.id === 'scope').content, props => !!props.onClick).onClick()
  openSelection(); await flush(h)
  assert.equal(h.picker().open, true)
  assert.deepEqual(roster().monthlyGross, { 1: 9001, 2: 9002 })
  assert.equal(roster().employees[0].annualCtc, 120000)
  h.client().onChange(8); h.render(); await flush(h)
  assert.equal(roster(), undefined)
  openSelection(); await flush(h)
  assert.deepEqual(roster().monthlyGross, { 3: 9003 })
  assert.equal(h.creates.length, 0)
})

test('reviewing a location opens the entire saved run without putting saved employees back in the picker', async () => {
  const draft = savedRun(137, [1, 2], { status: 'Draft' })
  const h = mount({ runs: [draft], savedPayrollByEmployee: { 1: 137, 2: 137 } })
  await flush(h)
  h.detailRequests.at(-1).resolve(draft); await flush(h)
  h.location().onChange(20); await flush(h)
  h.detailRequests.at(-1).resolve(draft); await flush(h)
  const progress = h.one(props => props.onOpenRegister)
  assert.equal(progress.progress.total, 1)
  assert.deepEqual(progress.savedRun.employees.map(e => e.employeeId), [1, 2])
  assert.equal(h.picker(), undefined)
  progress.onOpenRegister(); await flush(h)
  const modal = h.one(props => props.title?.startsWith?.('Full payroll register'))
  assert.equal(modal.children.props.run.id, 137)
  modal.onCancel(); await flush(h)
  const scope = h.journey().steps.find(step => step.id === 'scope')
  assert.match(text(scope.content), /View calculated employees \(2\)/)
  h.checklist(scope.content, props => !!props.onClick).onClick(); await flush(h)
  const reviewed = h.one(props => props.selected?.id === 137)
  assert.equal(reviewed.selected.employees.length, 2)
  assert.equal(reviewed.showBilling, true)
  assert.deepEqual(h.creates, [])
  assert.deepEqual(h.forbiddenWrites, [])
})

test('location table stays available from tools and All locations returns to payroll', async () => {
  const h = mount()
  await flush(h)
  const tools = h.one(props => props.menu?.items?.some(item => item.key === 'locations'))
  tools.menu.items.find(item => item.key === 'locations').onClick()
  await flush(h)
  const table = h.one(props => props.exportFileName?.startsWith('payroll-locations-'))
  assert.equal(table.rows.length, 2)
  table.actions(table.rows[0]).props.onClick(); await flush(h)
  assert.equal(h.progress().total, 1)
  h.location().onChange(0); await flush(h)
  assert.equal(h.progress().total, 2)
  assert.equal(h.nav('Run payroll')['aria-current'], 'page')
  assert.equal(h.creates.length, 0)
})

test('Location payslips and employer review both dismiss the More actions popover', async () => {
  const draft = savedRun(137, [1, 2], { status: 'Draft' })
  const h = mount({ runs: [draft], savedPayrollByEmployee: { 1: 137, 2: 137 } })
  await flush(h); h.detailRequests.at(-1).resolve(draft); await flush(h)
  h.nav('Review & correct').onClick(); await flush(h)
  const menu = () => h.review(h.one(p => p.selected?.id === 137)).one(p => p.content?.props?.className === 'payroll-review-tools')
  for (const event of ['onOpen', 'onReview']) {
    const closed = menu()
    assert.equal(closed.open, false)
    closed.onOpenChange(true)
    await flush(h)
    const open = menu()
    assert.equal(open.open, true)
    h.checklist(open.content, p => p.run?.id === 137 && typeof p[event] === 'function')[event]()
    await flush(h)
  }
  assert.equal(menu().open, false)
})

test('More actions and Tools use the same scoped CSV request without navigating to the API', async () => {
  const draft = savedRun(137, [1, 2], { status: 'Draft' })
  const blob = new Blob(['Employee,Net Pay'], { type: 'text/csv; charset=utf-8' })
  const ids = []
  const h = mount({ runs: [draft], savedPayrollByEmployee: { 1: 137, 2: 137 }, registerResult: async (id, signal) => {
    assert.equal(signal.aborted, false)
    ids.push(id)
    return { ok: true, data: blob }
  } })
  await flush(h); h.detailRequests.at(-1).resolve(draft); await flush(h)
  h.nav('Review & correct').onClick(); await flush(h)
  const props = h.one(p => p.selected?.id === 137)
  const popover = h.review(props).one(p => p.content?.props?.className === 'payroll-review-tools')
  const button = h.checklist(popover.content, p => p.children === 'Download payroll file')
  assert.equal(button.href, undefined)
  await button.onClick(); await flush(h)
  const tools = h.one(p => p.menu?.items?.some(item => item.key === 'export'))
  tools.menu.items.find(item => item.key === 'export').onClick()
  await flush(h)
  assert.deepEqual(ids, [137, 137])
  assert.deepEqual(h.registerFiles, [['pay-register-2026-10.csv', blob], ['pay-register-2026-10.csv', blob]])
  assert.deepEqual(h.registerErrors, [])
})

test('register rejects failed and non-CSV responses and discards a download after a client switch', async () => {
  const draft = savedRun(137, [1, 2], { status: 'Draft' })
  const pending = deferred()
  const replies = [{ ok: false, data: null, error: 'Authentication is required.' },
    { ok: true, data: new Blob(['{}'], { type: 'application/json' }) }, pending.promise]
  const h = mount({ runs: [draft], registerResult: async () => replies.shift() })
  await flush(h); h.detailRequests.at(-1).resolve(draft); await flush(h)
  const click = () => h.one(p => p.menu?.items?.some(item => item.key === 'export')).menu.items.find(item => item.key === 'export').onClick()
  click(); await flush(h)
  click(); await flush(h)
  assert.equal(h.registerErrors[0], 'Authentication is required.')
  assert.match(h.registerErrors[1], /CSV/)
  click(); h.client().onChange(8); await flush(h)
  pending.resolve({ ok: true, data: new Blob(['Employee'], { type: 'text/csv' }) })
  await flush(h)
  assert.deepEqual(h.registerFiles, [])
})

test('billing review tab follows the existing report permissions', () => {
  for (const [permission, visible] of [['reports.view', true], ['reports.billing.view', true], ['reports.payroll.view', false], ['payroll.run', false]]) {
    const h = mount({ auth: { user: { id: 9, isActive: true, permissions: ['payroll.run', permission], roles: [] } } })
    const view = h.review({ selected: savedRun(), showBilling: true })
    const tabs = view.one(props => props.label === 'Payroll review sections')
    assert.equal(tabs.items.includes('Client billing'), visible)
    const other = h.review({ selected: savedRun() })
    assert.equal(other.one(props => props.label === 'Payroll review sections').items.includes('Client billing'), false)
  }
})

test('excluding an employee queues the remaining selection with the automatic calculation date', async () => {
  const h = mount(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [1, 2])
  assert.equal(h.one(props => props.type === 'date'), undefined)
  h.picker().onChange([1]); h.render(); await flush(h)
  assert.equal(h.action().disabled, false)
  h.action().onClick(); await flush(h)
  assert.equal(h.creates.length, 1)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [1])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [2])
  assert.equal(h.creates[0].body.clientId, 7)
  assert.equal(h.creates[0].body.payPeriod, '2026-10')
  assert.equal(h.creates[0].body.payDate, '2026-10-28')
  assert.deepEqual(h.forbiddenWrites, [])
})

test('monthly formula bonus remains off in a new period and queues with the selected employee only when opted in', async () => {
  const bonus = { id: 1791277117578, name: 'Performance Bonus' }
  const h = mount({ bonusOptions: [bonus] }); await flush(h)
  const bonusToggle = () => h.one(props => typeof props.checked === 'boolean' && /Apply Statutory Bonus this month/.test(text(props.children)))
  assert.equal(bonusToggle().checked, false)
  bonusToggle().onChange({ target: { checked: true } }); h.render(); await flush(h)
  assert.equal(h.creates.length, 0)
  assert.match(h.journey().steps.find(step => step.id === 'adjustments').detail, /Performance Bonus selected/)
  const month = () => h.one(props => props.type === 'month')
  month().onChange({ target: { value: '2026-11' } }); h.render(); await flush(h)
  assert.equal(bonusToggle().checked, false)
  month().onChange({ target: { value: '2026-10' } }); h.render(); await flush(h)
  assert.equal(bonusToggle().checked, true)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  assert.equal(h.creates[0].body.bonusComponentId, bonus.id)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
})

test('a payroll data failure cannot display false empty roster/policy facts and Retry restores the existing employee picker', async () => {
  const h = mount({ workspaceResult: (forceRefresh, data) => forceRefresh ? { ok: true, data } : { ok: false, data: null, error: 'Attendance policies could not be loaded. Synthetic timeout.' } })
  await flush(h)
  assert.match(h.text(), /Payroll data unavailable.*Synthetic timeout/)
  assert.doesNotMatch(h.text(), /No policy configured|0 employees/)
  assert.equal(h.picker(), undefined); assert.equal(h.action(), undefined)
  const retry = h.one(props => typeof props.onClick === 'function' && text(props.children) === 'Retry payroll data')
  assert.ok(retry); retry.onClick(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [1, 2])
  assert.doesNotMatch(h.text(), /Payroll data unavailable/)
  assert.equal(h.creates.length, 0); assert.deepEqual(h.forbiddenWrites, [])
})

test('clearing the first-screen selection never queues the whole roster', async () => {
  const h = mount(); await flush(h)
  h.picker().onChange([]); h.render(); await flush(h)
  assert.deepEqual(h.picker().includedIds, [])
  assert.ok(!h.action() || h.action().disabled)
  h.action()?.onClick(); await flush(h)
  assert.equal(h.creates.length, 0)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('Cycle details shows pending employee divisors without selecting them for payroll', async () => {
  const pending = { workingDays: 0, presentDays: null, payableDays: 0 }
  const h = mount({ defaultOnly: true, attendanceOverrides: {
    1: { ...pending, payrollDays: 30 }, 2: { ...pending, payrollDays: 26 },
  } })
  await flush(h)
  assert.match(h.text(), /Salary divisor\s+26, 30 days by employee/)
  h.location().onChange(10); await flush(h)
  assert.match(h.text(), /Salary divisor\s+30 days/)
  assert.equal(h.picker(), undefined)
  assert.equal(h.creates.length, 0)
})

test('Regular Run defaults to payroll-ready employees in each period and location without starting payroll', async () => {
  const h = mount({ defaultOnly: true, missingAttendanceByPeriod: { '2026-10': [1], '2026-11': [2], '2026-12': [1, 2] } })
  await flush(h)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.deepEqual(h.picker().employees.map(row => row.id), [2])

  h.location().onChange(10); await flush(h)
  assert.equal(h.picker(), undefined)
  const changeMonth = value => h.one(props => props.type === 'month').onChange({ target: { value } })
  changeMonth('2026-11'); await flush(h)
  assert.deepEqual(h.picker().includedIds, [1])
  changeMonth('2026-12'); await flush(h)
  assert.equal(h.picker(), undefined)
  assert.equal(h.creates.length, 0)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('blockers open the matching monthly list, keeping attendance first when both lists have employees', async () => {
  for (const [scenario, tone, preview] of [
    [{ missingAttendance: [1], employeeOverrides: { 2: { annualCtc: 0 } } }, 'pending', 'attendancePending'],
    [{ employeeOverrides: { 1: { annualCtc: 0 }, 2: { annualCtc: 0 } } }, 'review', 'otherPending'],
  ]) {
    const h = mount(scenario); await flush(h)
    const button = h.one(props => props['data-tone'] === tone)
    assert.match(text(button.children), /Review blockers/)
    assert.equal(h.action(), undefined)
    button.onClick(); await flush(h)
    assert.equal(h.journey().monthlyProgress.props.previewKey, preview)
    assert.equal(h.picker(), undefined)
    h.journey().monthlyProgress.props.onPreview(); await flush(h)
    assert.equal(h.journey().monthlyProgress.props.previewKey, undefined)
    assert.deepEqual(h.creates, [])
    assert.deepEqual(h.forbiddenWrites, [])
  }
})

test('reload waits for saved attendance before showing readiness or employee counts', async () => {
  const attendance = deferred()
  let result
  const h = mount({ attendanceResult: response => { result = response; return attendance.promise } })
  await flush(h)
  assert.equal(h.journey().status, 'loading')
  assert.equal(h.journey().metrics.find(metric => metric.kind === 'employees').value, '—')
  assert.equal(h.journey().monthlyProgress.props.progress, null)
  assert.equal(h.picker(), undefined)
  assert.equal(h.action(), undefined)
  assert.doesNotMatch(h.text(), /Payroll needs attention|Select at least one employee/)
  attendance.resolve(result); await flush(h)
  assert.equal(h.journey().status, 'ready')
  assert.equal(h.action()['data-tone'], 'ready')
  assert.deepEqual(h.picker().includedIds, [1, 2])
  assert.equal(h.journey().metrics.find(metric => metric.kind === 'employees').value, '2')
  assert.equal(h.action().disabled, false)
})

test('the completed payroll shows saved actions and totals without an empty employee picker', async () => {
  const approved = savedRun(17, [1, 2])
  const h = mount({ runs: [approved], savedPayrollByEmployee: { 1: approved.id, 2: approved.id } })
  await flush(h)
  assert.equal(h.journey().statusLabel, 'Payroll calculated')
  h.detailRequests[0].resolve(approved); await flush(h)
  const journey = h.journey()
  assert.equal(journey.status, 'approved')
  assert.equal(h.picker(), undefined)
  assert.equal(journey.action, undefined)
  assert.match(text(journey.savedActions), /Review.*Open payslip register/)
  assert.ok(h.checklist(journey.savedActions, props => props['data-tone'] === 'completed'))
  assert.equal(journey.metrics.find(metric => metric.kind === 'employees').value, '2')
  assert.equal(journey.metrics.find(metric => metric.kind === 'net').value, 'INR 90')
})

test('a calculated draft with zero ready employees has no exclusion button or payment plan', async () => {
  const draft = savedRun(17, [1], { status: 'Draft' })
  const h = mount({ runs: [draft], savedPayrollByEmployee: { 1: draft.id }, missingAttendance: [2] })
  await flush(h); h.detailRequests[0].resolve(draft); await flush(h)
  assert.equal(h.picker(), undefined)
  assert.equal(h.progress().attendancePending.length, 1)
  h.nav('Review & correct').onClick(); await flush(h)
  assert.ok(!h.one(props => props.selected?.id === draft.id)?.paymentPlan)
})

test('payment planning appears for approved Regular payroll and updates only the matching saved run', async () => {
  const approved = savedRun(17, [1, 2])
  const h = mount({ runs: [approved], savedPayrollByEmployee: { 1: approved.id, 2: approved.id }, auth: {
    user: { id: 9, clientId: 7, isActive: true, roles: ['super_admin'], permissions: ['payroll.run', 'payroll.approve', 'payroll.payments'] },
  } })
  await flush(h); h.detailRequests[0].resolve(approved); await flush(h)
  h.nav('Review & correct').onClick(); await flush(h)
  const reviewed = () => h.one(props => props.selected?.id === approved.id)
  assert.equal(reviewed().paymentPlan.props.editable, true)
  assert.equal(reviewed().paymentPlan.props.run.plannedPaymentDate, undefined)
  reviewed().paymentPlan.props.onSaved(approved.id + 1, '2026-11-02'); await flush(h)
  assert.equal(reviewed().selected.plannedPaymentDate, undefined)
  reviewed().paymentPlan.props.onSaved(approved.id, '2026-11-02'); await flush(h)
  assert.equal(reviewed().selected.plannedPaymentDate, '2026-11-02')
  assert.equal(reviewed().selected.payDate, approved.payDate)
})

test('payroll-ready selection excludes zero Payable days and includes paid leave with zero Present days', async () => {
  const h = mount({ attendanceOverrides: {
    1: { presentDays: 0, payableDays: 0, lopDays: 31 },
    2: { presentDays: 0, payableDays: 1, lopDays: 30 },
  } })
  await flush(h)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.deepEqual(h.picker().employees.map(row => row.id), [2])

  h.picker().onChange([1, 2]); await flush(h)
  assert.deepEqual(h.picker().includedIds, [2])

  h.action().onClick(); await flush(h)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [1])
})

test('a saved employee counts as calculated and the next batch contains only outstanding payroll-ready employees', async () => {
  const approved = savedRun()
  const h = mount({ runs: [approved], savedPayrollByEmployee: { 1: approved.id } })
  await flush(h)
  h.detailRequests[0].resolve(approved); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.equal(h.progress().total, 2)
  assert.deepEqual(h.progress().completed.map(row => row.id), [1])
  assert.deepEqual(h.picker().employees.map(row => row.id), [2])
  assert.deepEqual(h.picker().includedIds, [2])
  h.picker().onChange([1, 2]); await flush(h)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.equal(h.creates.length, 0)
})

test('saving a payable half day adds the employee to readiness and preserves earlier deselections', async () => {
  const previousWindow = globalThis.window
  globalThis.window = new EventTarget()
  const attendanceOverrides = { 2: { presentDays: 0, payableDays: 0, lopDays: 31 } }
  const h = mount({ attendanceOverrides })
  try {
    await flush(h)
    assert.deepEqual(h.progress().attendancePending.map(row => row.id), [2])
    assert.deepEqual(h.picker().includedIds, [1])
    h.picker().onChange([]); await flush(h)
    attendanceOverrides[2] = { presentDays: 0.5, payableDays: 0.5, lopDays: 30.5 }
    globalThis.window.dispatchEvent(new Event('focus')); await flush(h)
    assert.deepEqual(h.progress().ready.map(row => row.id), [1, 2])
    assert.deepEqual(h.picker().includedIds, [2])
    assert.equal(h.creates.length, 0)
  } finally { h.unmount(); globalThis.window = previousWindow }
})

test('the regular picker excludes employees with zero CTC or inactive status even with valid attendance', async () => {
  const h = mount({ defaultOnly: true, employeeOverrides: { 1: { annualCtc: 0 }, 2: { isActive: false } } })
  await flush(h)
  assert.equal(h.picker(), undefined)
  assert.equal(h.creates.length, 0)
})

test('Restart confirms the unapproved run and returns to payroll preparation after deletion', async () => {
  const draft = savedRun(17, [1], { status: 'Draft' })
  const actions = []
  const h = mount({ runs: [draft], actionResult: async (id, action) => {
    actions.push([id, action])
    return { ok: true, data: { id, clientId: 7, payPeriod: '2026-10', status: 'Restarted' } }
  }, workspaceResult: (force, data) => ({ ok: true, data: { ...data, runs: force ? [] : data.runs } }) })
  await flush(h)
  h.detailRequests[0].resolve(draft); await flush(h)
  h.nav('Review & correct').onClick(); await flush(h)
  const restart = h.one(props => props['data-testid'] === 'restart-regular-payroll')
  assert.equal(restart.disabled, false)
  restart.onClick()
  assert.deepEqual(actions, [])
  assert.match(h.confirmations[0].content, /Restart deletes this run/)
  await h.confirmations[0].onOk(); await flush(h)
  assert.deepEqual(actions, [[17, 'restart']])
  assert.equal(h.journey().preparation, true)
  assert.equal(h.creates.length, 0)
  assert.equal(h.detailRequests.length, 1)
})

test('Restart is unavailable for an approved run', async () => {
  const approved = savedRun()
  const h = mount({ runs: [approved] })
  await flush(h)
  h.detailRequests[0].resolve(approved); await flush(h)
  const restart = h.one(props => props['data-testid'] === 'restart-regular-payroll')
  assert.equal(restart.disabled, true)
  restart.onClick()
  assert.deepEqual(h.confirmations, [])
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a one-person request includes only that employee’s approved current-period Regular adjustments', async () => {
  const adjustment = (id, employeeId, extra = {}) => ({ id, clientId: 7, employeeId, employeeName: `Employee ${employeeId}`, employeeCode: `EMP${employeeId}`,
    componentId: 0, componentCode: 'TRAVEL', componentName: 'Travel allowance', adjustmentType: 'Earning', amount: 100, payPeriod: '2026-10',
    payRunType: 'Regular', reasonCode: 'Manual', notes: 'Synthetic adjustment', taxable: false, status: 'Approved', payRunId: null, ...extra })
  const adjustments = [adjustment(101, 1), adjustment(102, 2), adjustment(103, 3, { clientId: 8 }),
    adjustment(104, 2, { payPeriod: '2026-09' }), adjustment(105, 2, { payRunType: 'Off Cycle' }), adjustment(106, 2, { status: 'Cancelled' })]
  const before = JSON.stringify(adjustments), h = mount({ adjustments }); await flush(h)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  assert.equal(h.creates.length, 1)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [1])
  assert.deepEqual(h.creates[0].body.adjustmentIds, [102])
  assert.equal(JSON.stringify(adjustments), before)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('choosing B while viewing saved A prepares B without reopening or changing A', async () => {
  const oldRun = savedRun(), before = JSON.stringify(oldRun), h = mount({ runs: [oldRun] }); await flush(h)
  assert.equal(h.detailRequests.length, 1)
  h.detailRequests[0].resolve(oldRun); await flush(h)
  assert.equal(h.journey().preparation, false)
  h.picker().onChange([2]); h.render(); await flush(h)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.equal(h.journey().preparation, true)
  assert.equal(h.detailRequests.length, 1)
  h.action().onClick(); await flush(h)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [1])
  assert.equal(JSON.stringify(oldRun), before)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a late saved A response cannot replace an explicit B payroll selection', async () => {
  const oldRun = savedRun(), h = mount({ runs: [oldRun] }); await flush(h)
  assert.equal(h.detailRequests.length, 1)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.detailRequests[0].resolve(oldRun); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.deepEqual(h.picker().includedIds, [2])
  h.action().onClick(); await flush(h)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a failed B creation keeps the B preparation instead of opening an unrelated saved A', async () => {
  const oldRun = savedRun(), h = mount({ runs: [oldRun] }); await flush(h)
  h.detailRequests[0].resolve(oldRun); await flush(h)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  h.creates[0].resolve({ ok: false, data: null, error: 'Synthetic B validation error' }); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.equal(h.detailRequests.length, 1)
  assert.match(h.text(), /Synthetic B validation error/)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('client, policy and location changes constrain the same first-screen picker', async () => {
  const h = mount({ extraPolicy: true }); await flush(h)
  assert.deepEqual(h.policy().options.map(option => option.value).sort(), ['P1', 'P2'])
  assert.equal(h.progress().total, 2)
  h.location().onChange(10); h.render(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [1])
  h.location().onChange(0); h.render(); await flush(h)
  h.policy().onChange('P2'); h.render(); await flush(h)
  h.nav('Run payroll').onClick(); h.render(); await flush(h)
  assert.equal(h.progress().total, 1)
  assert.deepEqual(h.locationReads.at(-1).groupIds, [12])
  assert.deepEqual(h.picker().employees.map(row => row.id), [4])
  h.client().onChange(8); h.render(); await flush(h)
  assert.equal(h.picker().clientId, 8)
  assert.deepEqual(h.picker().employees.map(row => row.id), [3])
  assert.deepEqual(h.creates, [])
  assert.deepEqual(h.forbiddenWrites, [])
})

test('unauthorized and busy states cannot change the payroll selection or create another request', async () => {
  const denied = mount({ auth: { user: { id: 9, clientId: null, isActive: true, roles: [], permissions: [] } } }); await flush(denied)
  const before = [...denied.picker().includedIds]
  assert.equal(denied.picker().disabled, true)
  denied.picker().onChange([2]); denied.render(); await flush(denied)
  assert.deepEqual(denied.picker().includedIds, before)
  denied.action()?.onClick(); await flush(denied)
  assert.equal(denied.creates.length, 0)

  const h = mount(); await flush(h)
  h.picker().onChange([1]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  assert.equal(h.picker().disabled, true)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action()?.onClick(); await flush(h)
  assert.deepEqual(h.picker().includedIds, [1])
  assert.equal(h.creates.length, 1)
  assert.deepEqual(h.forbiddenWrites, [])
})

const formulaFailure = 'EXTRA_DUTY: reference SHIFT_HOURS is not in this salary template.'
const failedAttempt = (ids, extra = {}) => savedRun(132, ids, {
  status: 'Failed', processingError: formulaFailure, employeeCount: 0, employees: [], netPay: 0, payrollCost: 0, ...extra,
})
const assertRestoredFailure = (h, count) => {
  const journey = h.journey()
  assert.equal(journey.preparation, false)
  assert.equal(journey.status, 'blocked')
  assert.deepEqual(journey.resumeAt, { runId: 132, stepId: 'calculation' })
  assert.ok(text(journey.notice).includes(formulaFailure))
  assert.equal(journey.metrics.find(row => row.kind === 'employees').value, String(count))
  assert.equal(h.action(), undefined)
  assert.deepEqual(h.retries, [])
  assert.deepEqual(h.forbiddenWrites, [])
}

test('refresh from Attendance restores the failed Default Policy request with 16 selected and zero saved payroll rows', async () => {
  const ids = Array.from({ length: 16 }, (_, index) => 100 + index)
  const failed = failedAttempt(ids, {
    clientId: 71, payPeriod: '2026-11', attendancePolicyBatchId: 'default:71',
    requestJson: JSON.stringify({ AttendancePolicyBatchId: 'default:71', AttendanceGroupIds: [], IncludedEmployeeIds: ids }),
  })
  const h = mount({
    searchParams: 'source=attendance-review&clientId=71&period=2026-11&policyBatchId=default%3A71&groupIds=&step=run&employeeIds=' + [...ids].reverse().join(','),
    runs: [failed],
    workspaceResult: (_, data) => {
      data.clients.push({ id: 71, name: 'Synthetic client', isActive: true })
      data.employees.push(...ids.map(id => employee(id, 71, 10)))
      return { ok: true, data }
    },
  })
  await flush(h)
  assert.deepEqual(h.detailRequests.map(request => request.id), [132])
  assert.ok(!h.action() || h.action().disabled, 'no new request while the failed run loads')
  h.detailRequests[0].resolve(failed); await flush(h)
  assertRestoredFailure(h, 16)
  assert.deepEqual(new Set(h.picker().includedIds), new Set(ids))
  assert.deepEqual(h.creates, [])
  assert.deepEqual(h.locationReads.at(-1), { clientId: 71, month: '2026-11', policyBatchId: 'default:71', groupIds: [] })
  h.nav('Review & correct').onClick(); await flush(h)
  h.retry().onClick(); await flush(h)
  assert.deepEqual(h.retries.map(row => row.args), [[132]])
  assert.deepEqual(h.creates, [])
  h.unmount()
})

test('refresh restores the one failed employee, including when Attendance linked a wider roster with only one ready', async () => {
  const failed = failedAttempt([2])
  for (const options of [{}, {
    searchParams: 'source=attendance-review&clientId=7&period=2026-10&policyBatchId=P1&groupIds=11&step=run&employeeIds=1,2',
    missingAttendance: [1],
  }]) {
    const h = mount({ ...options, runs: [failed] })
    await flush(h)
    assert.deepEqual(h.detailRequests.map(request => request.id), [132])
    assert.ok(!h.action() || h.action().disabled)
    h.detailRequests[0].resolve(failed); await flush(h)
    assertRestoredFailure(h, 1)
    assert.deepEqual(h.picker().includedIds, [2])
    assert.deepEqual(h.creates, [])
    h.unmount()
  }
})

test('a retained-run conflict opens the saved failure only for the requested employees and policy', async () => {
  for (const [failed, matches] of [
    [failedAttempt([2]), true], [failedAttempt([1]), false], [failedAttempt([2], { attendancePolicyBatchId: 'P2' }), false],
  ]) {
    const h = mount(); await flush(h)
    h.picker().onChange([2]); await flush(h)
    h.action().onClick(); await flush(h)
    h.creates[0].resolve({ ok: false, data: null, status: 409, existingPayRunId: 132, error: 'Existing payroll run 132 (Failed) is retained.' })
    await flush(h)
    assert.deepEqual(h.detailRequests.map(request => request.id), [132])
    h.detailRequests[0].resolve(failed); await flush(h)
    if (matches) assertRestoredFailure(h, 1)
    else {
      assert.equal(h.journey().preparation, true)
      assert.ok(!h.text().includes(formulaFailure))
    }
    assert.deepEqual(h.picker().includedIds, [2])
    assert.equal(h.creates.length, 1)
    assert.deepEqual(h.retries, [])
    assert.deepEqual(h.forbiddenWrites, [])
    h.unmount()
  }
})

async function openFailedReview(options = {}) {
  const failed = savedRun(99, [1], { status: 'Failed' }), h = mount({ runs: [failed], ...options })
  await flush(h)
  h.detailRequests[0].resolve(failed); await flush(h)
  h.nav('Review & correct').onClick(); h.render(); await flush(h)
  return { h, failed }
}

test('Failed run Retry posts the saved ID once, independently of the next employee picker and its attendance', async () => {
  const { h, failed } = await openFailedReview({ missingAttendance: [2] })
  try {
    h.nav('Run payroll').onClick(); h.render(); await flush(h)
    h.picker().onChange([]); h.render(); await flush(h)
    assert.deepEqual(h.picker().includedIds, [])
    h.nav('Run history').onClick(); h.render(); await flush(h)
    const opened = h.one(p => typeof p.openRun === 'function').openRun(failed)
    h.render(); h.detailRequests.at(-1).resolve(failed); await opened; await flush(h)
    assert.deepEqual(h.picker().includedIds, [])
    h.nav('Review & correct').onClick(); h.render(); await flush(h)
    assert.equal(h.retry().disabled, false, 'unrelated next-selection readiness must not replace the saved retry scope')
    const retryClick = h.retry().onClick
    retryClick(); retryClick(); h.render(); await flush(h)
    assert.deepEqual(h.retries.map(row => row.args), [[99]])
    assert.deepEqual(h.creates, []); assert.deepEqual(h.forbiddenWrites, [])
    assert.equal(h.retry().disabled, true)
    h.retries[0].resolve({ ok: false, data: null, error: 'Saved request requires an attendance correction.' }); await flush(h)
    assert.match(h.text(), /Saved request requires an attendance correction/)
    assert.equal(h.one(p => p.type === 'error' && p.showIcon).message, 'Saved request requires an attendance correction.')
    assert.equal(h.retry().disabled, false)
  } finally { h.unmount() }
})

test('retry guards inactive/unauthorized users, changed clients and stale non-Failed records without posting', async () => {
  for (const user of [{ id: 9, clientId: null, roles: [], isActive: false, permissions: ['payroll.run'] }, { id: 9, clientId: null, roles: [], isActive: true, permissions: [] }]) {
    const { h } = await openFailedReview({ auth: { user } })
    try { assert.equal(h.retry().disabled, true); h.retry().onClick(); await flush(h); assert.deepEqual(h.retries, []) } finally { h.unmount() }
  }
  const { h, failed } = await openFailedReview()
  try {
    const staleClick = h.retry().onClick
    h.client().onChange(8); h.render(); await flush(h)
    staleClick(); await flush(h)
    assert.deepEqual(h.retries, [])
    h.client().onChange(7); h.render(); await flush(h)
    h.detailRequests.at(-1).resolve({ ...failed, status: 'Draft' }); await flush(h)
    staleClick(); await flush(h)
    assert.deepEqual(h.retries, []); assert.deepEqual(h.creates, [])
  } finally { h.unmount() }
})

test('regular run stays mounted through submission, queued, processing and a slow result refresh', async () => {
  const previous = globalThis.window, timers = new Map(), refresh = deferred()
  globalThis.window = Object.assign(new EventTarget(), { setInterval: fn => { timers.set(1, fn); return 1 }, clearInterval: () => timers.clear() })
  let initial
  const h = mount({ workspaceResult: (_, data) => {
    if (initial) return refresh.promise
    initial = data
    return { ok: true, data }
  } })
  try {
    await flush(h)
    h.action().onClick(); await flush(h)
    assert.equal(h.journey().runPhase, 'submit')
    const draft = savedRun(997, [1, 2], { status: 'Draft' })
    const queued = { ...draft, status: 'Queued', employeeCount: 0, employees: [] }
    h.creates[0].resolve({ ok: true, data: queued }); await flush(h)
    assert.equal(h.journey().runPhase, 'queue')
    assert.equal(h.journey().metrics[0].value, '2')
    const tick = timers.get(1)()
    await timers.get(1)()
    assert.equal(h.detailRequests.length, 1)
    h.detailRequests[0].resolve({ ...queued, status: 'Processing' }); await tick; await flush(h)
    assert.equal(h.journey().runPhase, 'calculate')
    const finishing = timers.get(1)()
    h.detailRequests[1].resolve(draft); await flush(h)
    assert.equal(h.journey().status, 'review')
    assert.doesNotMatch(h.text(), /Loading payroll data/)
    refresh.resolve({ ok: true, data: { ...initial, runs: [draft] } }); await finishing; await flush(h)
    assert.equal(h.journey().status, 'review')
    assert.equal(timers.size, 0)
    assert.equal(h.creates.length, 1)
  } finally { h.unmount(); globalThis.window = previous }
})

test('deleting the current history row keeps navigation mounted and never reopens the deleted row', async () => {
  const previous = globalThis.window, refresh = deferred()
  globalThis.window = Object.assign(new EventTarget(), { confirm: () => true })
  const row = savedRun(998, [1, 2], { status: 'Draft' })
  let initial
  const h = mount({ runs: [row], deleteResult: async id => { assert.equal(id, row.id); return { ok: true } },
    workspaceResult: (_, data) => {
      if (initial) return refresh.promise
      initial = data
      return { ok: true, data }
    } })
  try {
    await flush(h)
    h.detailRequests[0].resolve(row); await flush(h)
    h.nav('Run history').onClick(); await flush(h)
    const history = () => h.one(p => typeof p.deleteRun === 'function')
    const deleting = history().deleteRun(row); await flush(h)
    assert.equal(h.nav('Run history')['aria-current'], 'page')
    assert.deepEqual(history().runs, [])
    assert.equal(h.detailRequests.length, 1)
    refresh.resolve({ ok: true, data: { ...initial, runs: [] } }); await deleting; await flush(h)
    h.nav('Run payroll').onClick(); await flush(h)
    assert.equal(h.journey().status, 'ready')
  } finally { h.unmount(); globalThis.window = previous }
})

test('an accepted retry refreshes the same queued run and existing polling advances its saved review', async () => {
  const previousWindow = globalThis.window, timers = new Map(); let nextTimer = 0
  globalThis.window = Object.assign(new EventTarget(), { setInterval: fn => { timers.set(++nextTimer, fn); return nextTimer }, clearInterval: id => timers.delete(id) })
  const { h, failed } = await openFailedReview()
  try {
    h.retry().onClick(); h.render()
    h.retries[0].resolve({ ok: true, data: { ...failed, status: 'Queued' } }); await flush(h)
    assert.equal(timers.size, 1)
    assert.match(h.text(), /under process/)
    assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined).selected.status, 'Queued')
    const polling = [...timers.values()][0]()
    assert.equal(h.detailRequests.at(-1).id, 99)
    h.detailRequests.at(-1).resolve({ ...failed, status: 'Draft' }); await polling; await flush(h)
    assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined).selected.status, 'Draft')
    assert.equal(timers.size, 0)
    assert.match(h.text(), /Payroll draft is ready for review/)
    assert.deepEqual(h.retries.map(row => row.args), [[99]])
    assert.deepEqual(h.creates, []); assert.deepEqual(h.forbiddenWrites, [])
  } finally { h.unmount(); globalThis.window = previousWindow }
})

test('mismatched retry responses and transport failures stay visible in Review without opening another run', async () => {
  for (const response of [{ ok: true, data: savedRun(100, [2], { status: 'Queued' }) }, Error('Synthetic retry connection failure')]) {
    const { h } = await openFailedReview()
    try {
      h.retry().onClick(); h.render()
      if (response instanceof Error) h.retries[0].reject(response)
      else h.retries[0].resolve(response)
      await flush(h)
      assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined).selected.id, 99)
      assert.match(h.one(p => p.type === 'error' && p.showIcon).message, response instanceof Error ? /Synthetic retry connection failure/ : /did not match this saved payroll run/)
      assert.deepEqual(h.creates, [])
    } finally { h.unmount() }
  }
})

test('a late retry response cannot reopen a saved run after the user changes client scope', async () => {
  const { h, failed } = await openFailedReview()
  try {
    h.retry().onClick(); h.render()
    h.client().onChange(8); h.render(); await flush(h)
    h.retries[0].resolve({ ok: true, data: { ...failed, status: 'Queued' } }); await flush(h)
    assert.equal(h.client().value, 8)
    assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined), undefined)
    assert.equal(h.one(p => p.type === 'error' && p.showIcon), undefined)
    assert.deepEqual(h.creates, [])
  } finally { h.unmount() }
})
