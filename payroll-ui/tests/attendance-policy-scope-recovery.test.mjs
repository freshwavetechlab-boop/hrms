import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const root = fileURLToPath(new URL('../src/', import.meta.url))
const compile = file => ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
const ok = data => ({ ok: true, data, status: 200, error: '' })
const member = (id, extra = {}) => ({ id, clientId: 51, firstName: `Synthetic ${id}`, lastName: 'Employee', employeeCode: `SYN${id}`, isActive: true, workLocationId: id <= 3 ? 769 : 770, department: id % 2 ? 'Operations' : 'Engineering', designation: 'Staff', ...extra })
const employees = Array.from({ length: 9 }, (_, i) => member(i + 1))
const policy = (extra = {}) => ({ id: 12, clientId: 51, clientName: 'Test', name: 'Synthetic saved monthly policy', policyBatchId: 'saved-batch', isActive: true, attendanceMode: 'Monthly', workLocationId: 0, workLocationName: 'All locations', department: 'All', designation: 'All', employeeIds: employees.slice(0, 8).map(row => row.id), employeeCount: 8, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31, payrollReportGenerationDay: 5, allowedShiftIds: [], ...extra })
const locations = [769, 770].map(id => ({ id, clientId: 51, name: `Location ${id}`, isActive: true }))
const drops = [{ id: 1, type: 'Work Week', value: 'Sunday off', isActive: true, configJson: '{"workingDays":[1,2,3,4,5,6],"offSaturdays":[]}' }]

function modules(mocks = {}) {
  const cache = new Map()
  function load(file) {
    if (cache.has(file)) return cache.get(file)
    const exports = {}; cache.set(file, exports)
    new Function('exports', 'require', compile(file))(exports, name => {
      if (name in mocks) return mocks[name]
      if (name === 'react/jsx-runtime') return jsx
      const local = resolve(dirname(file), name)
      if (name.endsWith('.json')) return { __esModule: true, default: JSON.parse(readFileSync(local, 'utf8')) }
      if (existsSync(local + '.ts')) return load(local + '.ts')
      if (existsSync(local + '.tsx')) return load(local + '.tsx')
      if (name.endsWith('.css')) return {}
      throw Error(`Unexpected dependency ${name} from ${file}`)
    })
    return exports
  }
  return file => load(resolve(root, file))
}

async function runPolicy({ saved = policy(), policies = [saved], roster = employees, answer = () => undefined, write = async row => ok(row), journalState } = {}) {
  const questions = [], messages = [], writes = []
  let load
  const services = { saveAttendanceGroup: async draft => { writes.push(draft); return write(draft) }, saveAttendanceGroupBatch: async draft => { writes.push(draft); return write(draft) } }
  load = modules({
    '../../../services/apiClient': { getJsonResult: async path => ok(path.includes('/groups?') ? policies : path === '/api/employees' ? roster : path === '/api/work-locations' ? locations : path === '/api/dropdowns' ? drops : []) },
    '../../../services/leaveAttendanceService': services,
    '../../../services/settingsService': {}, '../../../services/payrollCalculationService': {},
    './payrollComponentJourney': {},
  })
  const workflow = load('components/agentic/workflows/payrollWorkflow.ts')
  const controller = journalState ? load('components/agentic/inlineResumeController.ts').createInlineResumeController(journalState.storage, journalState.identity) : null
  let retained = false
  const ctx = { clientId: 51, payroll: { clientId: 51, period: '2026-12' }, user: { id: 1, isActive: true, permissions: ['attendance.manage'] }, permissions: ['attendance.manage'], alive: () => true, status() {}, retainDraft() { retained = true; controller?.retainForRetry() }, say: (...args) => messages.push(args), tool: async () => { throw Error('Unexpected native tool') }, ask: async q => {
    const prepared = controller?.prepare(q)
    if (prepared?.replay) return prepared.value
    questions.push(q); if (questions.length > 50) throw Error('Question loop did not settle')
    const provided = answer(q)
    const value = provided !== undefined ? provided : q.title === 'Create an attendance policy, or update one?' ? saved.id : q.kind === 'review' ? q.choices?.[0]?.value || 'confirm' : q.initialValue !== undefined ? q.initialValue : q.kind === 'multi' ? [] : q.choices?.[0]?.value
    assert.equal(load('components/agentic/inlineWorkflow.ts').inlineQuestionProblem(q, value), '', q.title)
    if (prepared) controller.answer(prepared.key, prepared.ordinal, prepared.question, value)
    return value
  } }
  if (controller) ctx.operation = (label, run, options) => controller.operation(label, run, options)
  return { result: await workflow.runPayrollWorkflow('attendance-policy', ctx), questions, messages, writes, retained }
}

test('no-change agentic save turns saved All sentinels into unfiltered scope and preserves all eight assignments', async () => {
  const saved = policy(), before = structuredClone(saved)
  const result = await runPolicy({ saved, write: async draft => {
    assert.equal(draft.department, ''); assert.equal(draft.designation, '')
    assert.deepEqual(draft.employeeIds, before.employeeIds)
    return ok(draft)
  } })
  assert.equal(result.writes.length, 1)
  assert.match(result.result.message, /saved/)
  assert.deepEqual(saved, before)
  const choice = result.questions.find(q => q.title === 'Which current employees should be assigned to this policy?')
  assert.match(choice.choices[0].label, /All 9 employees/)
  assert.equal(choice.initialValue, 'keep')
})

test('explicitly choosing All does not become a literal department or designation filter', async () => {
  const h = await runPolicy({ saved: policy({ department: ' all ', designation: 'ALL' }), answer: q => q.title === 'Which current employees should be assigned to this policy?' ? 'all' : undefined })
  assert.deepEqual(h.writes[0].employeeIds, employees.map(row => row.id))
  assert.equal(h.writes[0].department, ''); assert.equal(h.writes[0].designation, '')
})

test('real saved department/designation values remain offered even when no dropdown master supplied them', async () => {
  const scoped = employees.filter(row => row.department === 'Engineering')
  const h = await runPolicy({ saved: policy({ department: 'Engineering', designation: 'Staff', employeeIds: scoped.map(row => row.id) }) })
  assert.deepEqual(h.writes[0].employeeIds, scoped.map(row => row.id))
  assert.equal(h.writes[0].department, 'Engineering'); assert.equal(h.writes[0].designation, 'Staff')
  assert.ok(h.questions.find(q => q.title.startsWith('Which departments')).choices.some(row => row.value === 'Engineering'))
})

const transferReview = q => q.kind === 'review' && q.choices?.some(choice => choice.label === 'Confirm move and save')
const dailyPolicy = (extra = {}) => policy({ id: 61, name: 'Synthetic Daily policy', policyBatchId: 'daily-batch', attendanceMode: 'Punch', employeeIds: [1], employeeCount: 1, ...extra })

test('confirmed Daily to Monthly move reviews the employee/code and both policies then sends one atomic destination save', async () => {
  const saved = policy(), previous = dailyPolicy(), before = structuredClone([saved, previous])
  const h = await runPolicy({ saved, policies: [saved, previous], write: async draft => {
    assert.deepEqual(draft.reassignments, [{ employeeId: 1, fromGroupIds: [61] }])
    assert.deepEqual(draft.employeeIds, saved.employeeIds)
    return ok(draft)
  } })
  const question = h.questions.find(transferReview)
  assert.match(question.title, /SYN1.*Synthetic 1 Employee.*Synthetic Daily policy.*Move to Monthly/)
  assert.match(question.description, /mappings and save this policy together/)
  assert.deepEqual(question.choices.map(choice => choice.label), ['Confirm move and save', 'Edit employee assignment', 'Pause and keep existing mappings'])
  const movement = question.rows.find(row => row.label === 'SYN1 · Synthetic 1 Employee').value
  assert.deepEqual(movement.currentPolicies, ['Synthetic Daily policy · Daily'])
  assert.equal(movement.destinationPolicy, 'Synthetic saved monthly policy · Monthly')
  assert.deepEqual(movement.fromGroupIds, [61])
  assert.equal(h.writes.length, 1); assert.match(h.result.message, /1 employee\(s\) moved/)
  assert.deepEqual([saved, previous], before, 'the client never mutates/deletes the old source policy itself')
})

test('pausing or cancelling a conflict confirmation cannot save the policy or change existing mappings', async () => {
  const saved = policy(), previous = dailyPolicy(), policies = [saved, previous], before = structuredClone(policies)
  const h = await runPolicy({ policies, answer: q => transferReview(q) ? 'pause' : undefined })
  assert.equal(h.result.pending, true); assert.equal(h.retained, true); assert.equal(h.writes.length, 0)
  let writes = 0
  await assert.rejects(runPolicy({ policies, answer: q => { if (transferReview(q)) throw Error('Synthetic user cancelled confirmation') }, write: async draft => { writes++; return ok(draft) } }), /user cancelled/)
  assert.equal(writes, 0); assert.deepEqual(policies, before)
})

test('editing the conflict employee selection rechecks mappings and requires the ordinary final review before saving', async () => {
  const h = await runPolicy({ policies: [policy(), dailyPolicy()], answer: q => transferReview(q) ? 'edit' : q.title === 'Select the employees to include before reviewing the policy move.' ? [2, 3] : undefined })
  assert.deepEqual(h.writes[0].employeeIds, [2, 3]); assert.equal(h.writes[0].reassignments, undefined)
  assert.equal(h.questions.at(-1).title, 'Review the attendance policy and employee scope')
  assert.equal(h.writes.length, 1)
})

test('same destination batch, inactive policies and other clients never become reassignment sources', async () => {
  const saved = policy()
  const h = await runPolicy({ saved, policies: [saved, dailyPolicy({ id: 62, policyBatchId: saved.policyBatchId }), dailyPolicy({ id: 63, isActive: false }), dailyPolicy({ id: 64, clientId: 99 })] })
  assert.equal(h.questions.some(transferReview), false); assert.equal(h.writes[0].reassignments, undefined)
  const inactiveTarget = await runPolicy({ saved: policy({ isActive: false }), policies: [policy({ isActive: false }), dailyPolicy()] })
  assert.equal(inactiveTarget.questions.some(transferReview), false); assert.equal(inactiveTarget.writes[0].reassignments, undefined)
})

test('creating a policy carries all reviewed employee/source IDs in one batch request without separate removals', async () => {
  const source = dailyPolicy({ employeeIds: [1, 2] })
  const h = await runPolicy({ policies: [source], answer: q => q.title === 'Create an attendance policy, or update one?' ? 0 : q.title === 'What is the attendance policy name?' ? 'New synthetic Monthly policy' : undefined })
  assert.equal(h.writes.length, 1)
  assert.deepEqual(h.writes[0].reassignments, [{ employeeId: 1, fromGroupIds: [61] }, { employeeId: 2, fromGroupIds: [61] }])
  assert.deepEqual(h.writes[0].workLocationIds, []); assert.equal(h.writes[0].id, 0)
  assert.match(h.questions.find(transferReview).title, /Move 2 employees/)
})

test('changed source mappings invalidate an old conflict confirmation and a resumed failed draft must review the new source', async () => {
  const data = new Map(), journalState = { storage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }, identity: { scope: 'synthetic-reassignment-user', clientId: 51, conversationId: 'reassignment', task: 'attendance-policy', sessionId: 'reassignment-session' } }
  const saved = policy()
  const first = await runPolicy({ saved, policies: [saved, dailyPolicy()], journalState, write: async () => ({ ok: false, status: 400, error: 'Source policy mapping changed; refresh and confirm again.' }) })
  assert.equal(first.writes.length, 1); assert.equal(first.retained, true)
  const second = await runPolicy({ saved, policies: [saved, dailyPolicy({ id: 65 })], journalState })
  const reviewAgain = second.questions.find(transferReview)
  assert.ok(reviewAgain, 'a refreshed source with the same name still needs another explicit confirmation')
  assert.deepEqual(second.writes[0].reassignments, [{ employeeId: 1, fromGroupIds: [65] }])
  const key = modules()('components/agentic/inlineWorkflowJournal.ts').questionKey
  assert.notEqual(key(first.questions.find(transferReview)), key(reviewAgain), 'exact source IDs are part of reviewed evidence even though names are displayed')
})

test('existing attendance save transports forward the reviewed reassignment snapshot without issuing deletion calls', async () => {
  const writes = [], movement = [{ employeeId: 1, fromGroupIds: [61, 62] }]
  const service = modules({ './apiClient': { postJson: async (path, body) => { writes.push({ path, body }); return ok(body) } } })('services/leaveAttendanceService.ts')
  await service.saveAttendanceGroup({ ...policy(), reassignments: movement })
  await service.saveAttendanceGroupBatch({ ...policy(), workLocationIds: [], departments: [], designations: [], reassignments: movement })
  assert.deepEqual(writes.map(row => row.path), ['/api/leave-attendance/groups', '/api/leave-attendance/groups/batch'])
  assert.ok(writes.every(row => row.body.reassignments === movement))
})

test('a stale or foreign saved assignment is reported without dropping its ID or posting a partial policy', async () => {
  const h = await runPolicy({ saved: policy({ employeeIds: [1, 2, 800] }) })
  assert.equal(h.result.pending, true); assert.match(h.result.message, /800.*no saved assignment has been removed/)
  assert.equal(h.writes.length, 0)
})

test('pausing corrective assignment review resumes at that review and explicitly chosen employees still require final confirmation', async () => {
  const values = new Map(), journalState = { storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }, identity: { scope: 'synthetic-policy-review-user', clientId: 51, conversationId: 'assignment-review', task: 'attendance-policy', sessionId: 'assignment-review-session' } }
  const saved = policy({ employeeIds: [1, 2, 800] }), before = structuredClone(saved)
  const first = await runPolicy({ saved, journalState })
  assert.equal(first.result.pending, true); assert.equal(first.retained, true); assert.equal(first.writes.length, 0)
  const corrective = first.questions.find(q => q.title === 'Review the attendance policy assignment before continuing')
  assert.equal(corrective.kind, 'review'); assert.equal(corrective.choices[0].value, 'pause')
  assert.deepEqual(corrective.rows.find(row => row.label === 'Currently selected employee IDs').value, [1, 2, 800])
  const second = await runPolicy({ saved, journalState, answer: q => q.title === corrective.title ? 'employees' : q.title === 'Choose the current employees to replace the reviewed policy assignment.' ? [1, 2, 3] : undefined })
  assert.equal(second.questions[0].title, corrective.title, 'Resume re-asks the corrective review instead of replaying a dead-end keep choice')
  assert.equal(second.questions.at(-1).title, 'Review the attendance policy and employee scope')
  assert.equal(second.writes.length, 1); assert.deepEqual(second.writes[0].employeeIds, [1, 2, 3])
  assert.deepEqual(saved, before)
})

test('corrective Review filters returns to the policy questions and preserves original assignments until final review', async () => {
  let restrictionQuestions = 0
  const saved = policy({ department: 'Engineering', designation: 'All', employeeIds: [1, 3] }), before = structuredClone(saved)
  const h = await runPolicy({ saved, answer: q => {
    if (q.title === 'Would you like to restrict this policy by department or designation?' && ++restrictionQuestions === 2) return 'no'
    if (q.title === 'Review the attendance policy assignment before continuing') return 'filters'
  } })
  assert.equal(restrictionQuestions, 2)
  assert.equal(h.writes.length, 1); assert.deepEqual(h.writes[0].employeeIds, [1, 3])
  assert.equal(h.writes[0].department, '')
  assert.ok(h.questions.findIndex(q => q.title === 'Review the attendance policy assignment before continuing') < h.questions.findIndex(q => q.title === 'Review the attendance policy and employee scope'))
  assert.deepEqual(saved, before)
})

test('empty employee scope corrective review can pause or review filters but cannot choose nonexistent employees', async () => {
  const h = await runPolicy({ saved: policy({ employeeIds: [] }), roster: [] })
  const corrective = h.questions.find(q => q.title === 'Review the attendance policy assignment before continuing')
  assert.deepEqual(corrective.choices.map(row => row.value), ['pause', 'filters'])
  assert.equal(h.retained, true); assert.equal(h.result.pending, true); assert.equal(h.writes.length, 0)
})

const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'title', 'extra'].map(key => text(node.props[key])).join(' ') : ''
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'message', 'description', 'title', 'extra'].flatMap(key => walk(node.props[key], predicate))] : []

const matchesTestId = (props, id) => props.testId === id || props['data-testid'] === id
const salaryPeriodModule = 'components/AttendanceSalaryPeriodFields.tsx'
function expandSalaryPeriod(node, SalaryPeriod) {
  if (Array.isArray(node)) return node.map(child => expandSalaryPeriod(child, SalaryPeriod))
  if (!node?.props) return node
  if (node.type === SalaryPeriod) return expandSalaryPeriod(SalaryPeriod(node.props), SalaryPeriod)
  if (node.type === 'Drawer' && node.props.open === false && node.props.destroyOnClose) return node
  if (node.props.children === undefined) return node
  return { ...node, props: { ...node.props, children: expandSalaryPeriod(node.props.children, SalaryPeriod) } }
}

function nativePolicy({ roster = employees, groups = [policy()], save = async draft => ok([policy(draft)]), user = null, schedule = null, shifts = [], dropdowns = drops } = {}) {
  const slots = [], writes = [], messages = [], scheduleReads = []; let cursor = 0, dirty = true, effects = [], tree
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const hooks = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useId: () => 'salary-period-fixture',
    useRef: initial => { const i = cursor++; return slots[i] ??= { current: initial } },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback: (fn, deps) => hooks.useMemo(() => fn, deps),
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const previous = slots[i]; slots[i] = { deps }; effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const load = modules({ react: hooks, antd: { Alert: 'Alert', Button: 'Button', Card: 'Card', Checkbox: 'Checkbox', Col: 'Col', Divider: 'Divider', Drawer: 'Drawer', Form: { Item: 'FormItem' }, Input: 'Input', Row: 'Row', Segmented: 'Segmented', Select: 'Select', Space: 'Space', Tag: 'Tag' },
    '../services/payrollService': { getClients: async () => [{ id: 51, code: 'SYN', name: 'Test', isActive: true }], getEmployees: async () => roster },
    '../services/settingsService': { getWorkLocations: async () => locations, getDropdowns: async () => dropdowns },
    '../services/leaveAttendanceService': { getAttendanceGroups: async () => structuredClone(groups), getAttendanceShifts: async () => shifts, saveAttendanceGroupBatch: async draft => { writes.push(draft); return save(draft) } },
    './ClientOption': { clientChoice: row => ({ value: row.id, label: 'Test' }) },
    '@ant-design/icons': { ClockCircleOutlined: 'Clock' },
    './AuthGate': { useAuthSession: () => user ? { user, originalUser: user } : null },
    './AttendancePayrollScheduleEditor': { default: 'ScheduleEditor' },
    '../services/attendancePayrollScheduleService': {
      attendanceSchedulePolicyKey: group => group.policyBatchId || `group:${group.id}`,
      fetchAttendancePayrollSchedule: async clientId => { scheduleReads.push(clientId); return ok(schedule) },
    },
    './RecruitmentRecordList': { default: 'RecordList' }, './AttendancePolicySettings': { default: 'PolicySettings' },
    '../hooks/useAttendanceReviewDefault': { useAttendanceReviewDefault: () => ({ policyKey: '', loading: false, saving: false }) },
    '../utils/employeeTemplateDownload': { defaultSkillCategories: [] },
    './SearchSelect': { default: 'SearchSelect', selectOptions: rows => rows.map(row => ({ value: row, label: String(row) })) }, './AttendancePolicyShiftFields': { default: 'ShiftFields' },
  })
  const { default: SalaryPeriod } = load(salaryPeriodModule)
  const component = load('components/AttendanceGroupsManager.tsx').default
  const render = () => {
    let count = 0
    do {
      cursor = 0; dirty = false; effects = []
      const page = component({ fixedClientId: 51, onMessage: message => messages.push(message) })
      if (!walk(page, (p, node) => node.type === 'Drawer' && p.open && p.destroyOnClose).length) slots.splice(cursor)
      tree = expandSalaryPeriod(page, SalaryPeriod)
      effects.forEach(fn => fn())
      if (++count > 25) throw Error('Hooks did not settle')
    } while (dirty)
  }
  const all = predicate => walk(tree, predicate)
  const button = label => all(p => typeof p.onClick === 'function' && text(p.children).trim() === label)[0]
  render()
  return { render, writes, messages, scheduleReads, button, all, text: () => text(tree), async flush() { await new Promise(resolve => setImmediate(resolve)); render() }, edit() { const table = all(p => p.exportFileName === 'attendance-policies')[0]; walk(table.actions(table.rows.find(row => row.id === 12)), p => text(p.children).trim() === 'Edit')[0].onClick(); render() }, close() { slots.forEach(slot => slot?.cleanup?.()) } }
}

test('default policy appears in the main list with client code, saved times, and its own Edit action', async () => {
  const h = nativePolicy({
    user: { permissions: ['settings.manage'] },
    groups: [policy({ attendanceMode: 'Punch', shiftId: 4, workLocationId: 769, workLocationName: 'Location 769' })],
    shifts: [{ id: 4, shiftType: 'Fixed', startTime: '20:00:00', endTime: '04:00:00' }],
    dropdowns: [...drops,
      { id: 2, clientId: 51, type: 'Work Week', value: 'Client pattern', isActive: true },
      { id: 3, clientId: 52, type: 'Work Week', value: 'Other client pattern', isActive: true },
    ],
  })
  const settings = () => h.all(p => typeof p.onPolicyChange === 'function')[0]
  const table = () => h.all(p => p.exportFileName === 'attendance-policies')[0]
  const value = (key, row) => table().columns.find(column => column.key === key).value(row)
  try {
    await h.flush()
    const base = { clientId: 51, from: '09:00', to: '17:00', workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31 }
    settings().onPolicyChange({ ...base, isConfigured: false }); h.render()
    assert.equal(value('isActive', table().rows[0]), 'Standard defaults')
    settings().onPolicyChange({ ...base, to: '18:30', workWeek: 'Saved legacy pattern', isConfigured: true }); h.render()
    const [defaultRow, locationRow] = table().rows
    assert.equal(defaultRow.name, 'SYN Attendance Policy')
    assert.equal(defaultRow.clientName, 'Test')
    assert.equal(defaultRow.workLocationName, 'All locations')
    assert.equal(value('shiftSchedule', defaultRow), '09:00–18:30')
    assert.equal(value('isActive', defaultRow), 'Saved')
    assert.equal(value('cycle', defaultRow), '1st to month end')
    assert.equal(defaultRow.workWeek, 'Saved legacy pattern')
    assert.ok(['Client pattern', 'Saved legacy pattern', 'Sunday off', 'Saturday off'].every(value => settings().workWeeks.includes(value)))
    assert.ok(!settings().workWeeks.includes('Other client pattern'))
    assert.equal(value('shiftSchedule', locationRow), '20:00–04:00 (+1 day)')
    assert.equal(text(table().actions(defaultRow)).trim(), 'Edit')
    walk(table().actions(defaultRow), p => typeof p.onClick === 'function' && text(p.children).trim() === 'Edit')[0].onClick(); h.render()
    assert.equal(settings().defaultOpen, true)
  } finally { h.close() }
})

test('attendance policy clock shows client schedule coverage and opens the editor with the saved policy key', async () => {
  const h = nativePolicy({
    user: { permissions: ['settings.manage'] },
    groups: [policy(), policy({ id: 99, policyBatchId: '', name: 'Legacy policy' })],
    schedule: { jobId: 1, clientId: 51, policyBatchIds: ['saved-batch'], months: [8], time: '09:15', isActive: false },
  })
  const recordList = () => h.all(p => p.exportFileName === 'attendance-policies')[0]
  const column = () => recordList().columns.find(item => item.key === 'payrollSchedule')
  try {
    await h.flush()
    assert.deepEqual(h.scheduleReads, [51])
    const [covered, legacy] = recordList().rows
    assert.equal(column().value(covered), 'Inactive · 09:15 IST')
    assert.equal(column().value(legacy), 'Schedule job')
    assert.equal(text(recordList().cardExtra(covered)).trim(), 'Inactive · 09:15 IST')
    column().render(legacy).props.onClick(); h.render()
    const editor = h.all(p => typeof p.onSaved === 'function' && p.open)[0]
    assert.equal(editor.clientId, 51)
    assert.equal(editor.policyBatchId, 'group:99')
    editor.onSaved({ jobId: 1, clientId: 51, policyBatchIds: [], months: [8], time: '11:30', isActive: false }); h.render()
    assert.equal(column().value(legacy), 'Inactive · 11:30 IST')
    editor.onClose(); h.render(); h.edit()
    const report = h.all(p => p.label === 'Payroll report date')[0]
    assert.equal(text(report.extra).trim(), 'Inactive · 11:30 IST')
    report.extra.props.onClick(); h.render()
    assert.equal(h.all(p => typeof p.onSaved === 'function' && p.open)[0].policyBatchId, 'saved-batch')
  } finally { h.close() }
})

test('client-scoped access does not read or show the global scheduler action', async () => {
  const h = nativePolicy({ user: { permissions: ['settings.manage'], clientAccessMode: 'Selected' } })
  try {
    await h.flush(); h.edit()
    assert.deepEqual(h.scheduleReads, [])
    assert.equal(h.all(p => p.label === 'Payroll report date')[0].extra, undefined)
    assert.equal(h.all(p => p.exportFileName === 'attendance-policies')[0].columns.some(item => item.key === 'payrollSchedule'), false)
  } finally { h.close() }
})

test('Select all recovers returning employees and leaves inactive membership to the server', async () => {
  const h = nativePolicy({ roster: [...employees, member(10), member(11, { isActive: false })] })
  try {
    await h.flush(); h.edit()
    assert.ok(h.all(p => p.title === 'Employees (8/10)').length)
    h.button('Select all').onClick(); h.render()
    h.button('Update policy').onClick(); await h.flush()
    assert.deepEqual(h.writes[0].employeeIds, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  } finally { h.close() }
})

test('native Edit displays all eight saved in-scope members even when another active policy also lists five', async () => {
  const h = nativePolicy({ groups: [policy(), policy({ id: 99, policyBatchId: 'other-batch', name: 'Other saved policy', employeeIds: [4, 5, 6, 7, 8, 9] })] })
  try {
    await h.flush(); h.edit()
    assert.ok(h.all(p => p.title === 'Employees (8/8)').length)
    assert.match(h.text(), /Also assigned to Other saved policy/)
    assert.equal(h.all(p => p.type === 'checkbox' && p.checked === true).length, 8)
    h.button('Update policy').onClick(); await h.flush()
    assert.deepEqual(h.writes[0].employeeIds, [1, 2, 3, 4, 5, 6, 7, 8])
  } finally { h.close() }
})

test('native policy report date follows the cycle end without shortening the stored policy on month changes', async () => {
  const h = nativePolicy({ groups: [policy({ attendanceCycleEndDay: 30, payrollReportGenerationDay: 1, attendanceCutoffDay: 20 })] })
  const control = id => h.all(p => matchesTestId(p, id))[0]
  const preview = month => { control('salary-period-month').onChange({ target: { value: month } }); h.render() }
  const field = label => h.all(p => p.label === label)[0].children.props
  const displayDate = (year, month, day) => new Date(year, month - 1, day).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })
  try {
    await h.flush(); h.edit()
    assert.equal(control('salary-period-mode').value, 'custom')
    preview('2026-08')
    assert.match(h.text(), /30\s+payroll days/)
    assert.equal(field('Payroll report date').readOnly, true)
    assert.equal(field('Payroll report date').value, displayDate(2026, 8, 30))
    preview('2027-02')
    assert.match(h.text(), /28\s+payroll days/)
    assert.equal(control('salary-period-end').value, 30)
    assert.equal(field('Payroll report date').value, displayDate(2027, 2, 28))
    assert.equal(control('salary-period-end').options.find(option => option.value === 31)?.label, 'Last day of month')
    control('salary-period-mode').onChange('calendar'); h.render()
    assert.equal(control('salary-period-start'), undefined)
    assert.equal(control('salary-period-end'), undefined)
    assert.equal(control('attendance-cutoff-day').value, 20)
    assert.match(h.text(), /28\s+payroll days/)
    preview('2026-08')
    assert.match(h.text(), /31\s+payroll days/)
    assert.equal(field('Payroll report date').value, displayDate(2026, 8, 31))
    assert.doesNotMatch(h.text(), /day buffer/)
    h.button('Update policy').onClick(); await h.flush()
    assert.equal(h.writes[0].attendanceCycleStartDay, 1)
    assert.equal(h.writes[0].attendanceCycleEndDay, 31)
    assert.equal(h.writes[0].payrollReportGenerationDay, 31)
    assert.equal('attendanceCutoffDay' in h.writes[0], false)
  } finally { h.close() }
})

test('scoped policy saves and reloads a custom salary period with a separate optional cutoff', async () => {
  const saved = policy()
  const h = nativePolicy({ groups: [saved], save: async patch => ok([Object.assign(saved, patch)]) })
  const control = id => h.all(p => matchesTestId(p, id))[0]
  const change = (id, value) => { control(id).onChange(value); h.render() }
  try {
    await h.flush(); h.edit()
    assert.equal(control('salary-period-mode').value, 'calendar')
    assert.equal(control('salary-period-start'), undefined)
    assert.equal(control('salary-period-end'), undefined)
    change('salary-period-mode', 'custom')
    change('salary-period-start', 26)
    assert.equal(control('salary-period-end').value, 25)
    change('salary-period-end', 24)
    change('attendance-cutoff-day', 29)
    control('salary-period-month').onChange({ target: { value: '2026-12' } }); h.render()
    assert.match(h.text(), /29\s+payroll days/)
    assert.deepEqual(h.writes, [])
    h.button('Update policy').onClick(); await h.flush()
    const [write] = h.writes
    assert.deepEqual([write.attendanceCycleStartDay, write.attendanceCycleEndDay, write.attendanceCutoffDay, write.payrollReportGenerationDay], [26, 24, 29, 24])
    h.edit()
    assert.equal(control('salary-period-mode').value, 'custom')
    assert.equal(control('salary-period-start').value, 26)
    assert.equal(control('salary-period-end').value, 24)
    assert.equal(control('attendance-cutoff-day').value, 29)
    change('attendance-cutoff-day', '')
    h.button('Update policy').onClick(); await h.flush()
    assert.equal(h.writes[1].attendanceCutoffDay, null)
    assert.equal(h.writes[1].attendanceCycleEndDay, 24)
  } finally { h.close() }
})

test('cutoff-only edit targets the existing unbatched policy and keeps its saved report date', async () => {
  const h = nativePolicy({ groups: [policy({ policyBatchId: '', payrollReportGenerationDay: 5, attendanceCutoffDay: 20 })] })
  try {
    await h.flush(); h.edit()
    h.all(p => matchesTestId(p, 'attendance-cutoff-day'))[0].onChange(22); h.render()
    h.button('Update policy').onClick(); await h.flush()
    const [write] = h.writes
    assert.equal(write.existingGroupId, 12)
    assert.deepEqual([write.attendanceCycleStartDay, write.attendanceCycleEndDay, write.attendanceCutoffDay, write.payrollReportGenerationDay], [1, 31, 22, 5])
  } finally { h.close() }
})

test('native Edit explicitly shows unavailable saved members and never prunes them into a successful partial save', async () => {
  const h = nativePolicy({ roster: employees.filter(row => row.id <= 3), groups: [policy()] })
  try {
    await h.flush(); h.edit()
    assert.ok(h.all(p => p.title === 'Employees (8/3)').length)
    assert.match(h.text(), /Saved assignments need review/)
    h.button('Update policy').onClick(); await h.flush()
    assert.equal(h.writes.length, 0); assert.match(h.messages.at(-1), /5 selected employee.*none have been removed automatically/)
    for (const id of [4, 5, 6, 7, 8]) {
      const label = h.all((p, node) => node.type === 'label' && text(p.children).trim() === `Employee ID ${id}`)[0]
      assert.ok(label); walk({ props: label }, p => p.type === 'checkbox')[0].onChange(); h.render()
    }
    h.button('Update policy').onClick(); await h.flush()
    assert.deepEqual(h.writes[0].employeeIds, [1, 2, 3], 'only an explicit checkbox decision may remove a saved assignment')
  } finally { h.close() }
})

test('native Add policy offers only unassigned employees and does not inherit the previous edit selection', async () => {
  const h = nativePolicy()
  try {
    await h.flush(); h.edit(); h.button('Reset').onClick(); h.render()
    assert.ok(h.all(p => p.title === 'Employees (1/1)').length)
    assert.equal(h.all(p => p.type === 'checkbox' && p.checked === true).length, 1)
  } finally { h.close() }
})

async function checkDefaultPolicyEdit({ configured = false, changedWorkWeek, changedCycle = false, initialCutoff, changedCutoff, staleWorkWeek = false } = {}) {
  const states = [], effects = [], writes = [], messages = []
  let cursor = 0, defaultOpen = false, clientDefault
  const initialWorkWeek = configured ? 'Saturday off' : 'Sunday off'
  const attendanceRules = { clientId: 51, maximumHoursAllowedForFullDay: 12 }
  const savedPolicy = { clientId: 51, from: '09:00', to: '17:00', workWeek: initialWorkWeek, isConfigured: configured,
    attendanceCycleStartDay: 1, attendanceCycleEndDay: 31, attendanceRules, ...(initialCutoff !== undefined ? { attendanceCutoffDay: initialCutoff } : {}) }
  const load = modules({
    react: {
      useState: initial => {
        const index = cursor++
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
        return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }]
      },
      useRef: initial => { const index = cursor++; return states[index] ??= { current: initial } },
      useId: () => 'salary-period-fixture',
      useEffect: effect => { if (!effects.length) effects.push(effect) },
    },
    antd: { Alert: 'Alert', Button: 'Button', Col: 'Col', Drawer: 'Drawer', Form: { Item: 'FormItem' }, Input: 'Input', Radio: Object.assign(() => {}, { Group: 'RadioGroup' }), Row: 'Row', Segmented: 'Segmented', Select: 'Select', Space: 'Space', Tabs: 'Tabs', Tag: 'Tag' },
    '@ant-design/icons': { ClockCircleOutlined: 'Clock', SettingOutlined: 'Settings' },
    '../services/apiClient': {
      getJsonResult: async (url, _fallback, options) => {
        assert.equal(url, '/api/leave-attendance/attendance-policy/default?clientId=51')
        assert.equal(options.cache, 'no-store')
        return ok(savedPolicy)
      },
      postJson: async (url, body) => {
        writes.push({ url, body })
        return ok({ ...savedPolicy, ...body, ...(staleWorkWeek ? { workWeek: initialWorkWeek } : {}), isConfigured: true })
      },
    },
    './SearchSelect': { default: 'SearchSelect', selectOptions: values => values.map(value => ({ label: value, value })) },
    './AttendanceSettingsForm': { default: 'AttendanceSettings', AttendanceRuleFields: 'AttendanceRuleFields', AttendanceRuleExtensions: 'AttendanceRuleExtensions' },
    './AttendanceShiftsManager': { default: 'AttendanceShifts' },
    './AttendancePolicyProfile': { EmployeeDivisors: 'EmployeeDivisors' },
    './ClLwpPolicySimulator': { default: 'ClLwp' },
    './layout/AppPageHeader': { PageHeaderPortal: 'PageHeaderPortal' },
  })
  const { default: SalaryPeriod } = load(salaryPeriodModule)
  const component = load('components/AttendancePolicySettings.tsx').default
  const render = () => {
    cursor = 0
    return component({ clientId: 51, clientName: 'Test', policyName: 'SYN Attendance Policy', canManageSettings: true, canManageGroups: true,
      policy: clientDefault, onPolicyChange: value => { clientDefault = value }, defaultOpen, onDefaultOpenChange: open => { defaultOpen = open },
      showDefaultAction: true, categoryOptions: [], locations,
      workWeeks: ['Sunday off', 'Saturday off', 'Saturday-Sunday off'], onAddPolicy() {}, onSaved: message => messages.push(message) })
  }
  assert.equal(walk(render(), row => row.disabled && text(row.children).trim() === 'Default policy').length, 1)
  const cleanup = effects[0]()
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(writes, [])
    const openEditor = () => walk(render(), row => text(row.children).trim() === 'Default policy' && row.onClick)[0].onClick()
    openEditor()
    const drawer = (remount = false) => {
      let editor
      walk(render(), (row, element) => {
        if (typeof element.type === 'function' && typeof row.onSave === 'function') editor = element
        return false
      })
      if (remount) states.splice(cursor)
      return walk(expandSalaryPeriod(editor.type(editor.props), SalaryPeriod), row => row.open && row.title === 'SYN Attendance Policy')[0]
    }
    const fields = walk(drawer().children, row => row.type === 'time')
    assert.deepEqual(fields.map(row => row.value), ['09:00', '17:00'])
    const save = () => walk(drawer().footer, row => text(row.children).trim() === 'Save policy' && row.onClick)[0].onClick()
    fields[1].onChange({ target: { value: '09:00' } })
    save()
    assert.deepEqual(writes, [])
    const end = changedWorkWeek || changedCycle ? '17:00' : '18:30'
    fields[1].onChange({ target: { value: end } })
    const workWeekField = () => walk(drawer().children, row => row.testId === 'default-policy-work-week')[0]
    assert.equal(workWeekField().value, initialWorkWeek)
    assert.ok(workWeekField().options.some(item => item.value === 'Saturday-Sunday off'))
    const rules = walk(drawer().children, (row, element) => element.type === 'AttendanceRuleFields')
    assert.equal(rules.length, configured ? 1 : 0)
    if (configured) {
      assert.equal(rules[0].form.maximumHoursAllowedForFullDay, 12)
      rules[0].set('maximumHoursAllowedForFullDay', 11)
      if (changedWorkWeek) workWeekField().onChange(changedWorkWeek)
      assert.deepEqual(writes, [])
      assert.equal(workWeekField().value, changedWorkWeek ?? initialWorkWeek)
    }
    const control = id => walk(drawer().children, row => matchesTestId(row, id))[0]
    assert.equal(control('salary-period-mode').value, 'calendar')
    assert.equal(control('salary-period-start'), undefined)
    assert.equal(control('salary-period-end'), undefined)
    assert.equal(control('attendance-cutoff-day').value, initialCutoff ?? '')
    if (changedCycle) {
      control('salary-period-mode').onChange('custom')
      control('salary-period-start').onChange(26)
      assert.equal(control('salary-period-end').value, 25)
      assert.ok(control('salary-period-end').options.some(item => item.label === 'Last day of month' && item.value === 31))
      control('salary-period-end').onChange(31)
      save()
      assert.deepEqual(writes, [])
      assert.ok(walk(drawer().children, row => row.type === 'error' && row.message.includes('cannot exceed 31 days')).length)
      control('salary-period-end').onChange(25)
      control('salary-period-month').onChange({ target: { value: '2026-12' } })
      const format = date => date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })
      assert.ok(text(drawer().children).includes(`${format(new Date(2026, 10, 26))} - ${format(new Date(2026, 11, 25))}`))
      assert.match(text(drawer().children), /30\s+payroll days/)
    }
    if (changedCutoff !== undefined) {
      control('attendance-cutoff-day').onChange(changedCutoff ?? '')
      assert.equal(control('attendance-cutoff-day').value, changedCutoff ?? '')
      assert.equal(control('salary-period-mode').value, changedCycle ? 'custom' : 'calendar')
      if (changedCycle) {
        assert.equal(control('salary-period-end').value, 25)
        assert.match(text(drawer().children), /30\s+payroll days/)
      }
    }
    save()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(writes, [{ url: '/api/leave-attendance/attendance-policy/default', body: { clientId: 51, from: '09:00', to: end,
      ...(changedWorkWeek ? { workWeek: changedWorkWeek } : {}), ...(changedCycle ? { attendanceCycleStartDay: 26, attendanceCycleEndDay: 25 } : {}),
      ...(changedCutoff !== undefined ? { attendanceCutoffDay: changedCutoff } : {}),
      ...(configured ? { attendanceRules: { ...attendanceRules, maximumHoursAllowedForFullDay: 11 } } : {}) } }])
    if (staleWorkWeek) {
      assert.deepEqual(messages, [])
      assert.equal(defaultOpen, true)
      assert.equal(workWeekField().value, changedWorkWeek)
      assert.ok(walk(drawer().children, row => row.type === 'error' && row.message.includes('weekly off pattern')).length)
      return
    }
    assert.deepEqual(messages, ['Default attendance policy saved.'])
    assert.equal(clientDefault.to, end)
    assert.equal(clientDefault.workWeek, changedWorkWeek || initialWorkWeek)
    assert.equal(clientDefault.attendanceCycleStartDay, changedCycle ? 26 : 1)
    assert.equal(clientDefault.attendanceCycleEndDay, changedCycle ? 25 : 31)
    assert.equal(clientDefault.attendanceRules.maximumHoursAllowedForFullDay, configured ? 11 : 12)
    assert.equal(defaultOpen, false)
    if (changedCutoff !== undefined) {
      assert.equal(clientDefault.attendanceCutoffDay, changedCutoff)
      openEditor()
      drawer(true)
      assert.equal(control('attendance-cutoff-day').value, changedCutoff ?? '')
      assert.equal(control('salary-period-mode').value, changedCycle ? 'custom' : 'calendar')
    }
  } finally { cleanup() }
}

test('default attendance setup only sends the client and two times after an explicit save', () => checkDefaultPolicyEdit())
test('saved default policy edits weekly off and attendance rules in the same save', () => checkDefaultPolicyEdit({ configured: true, changedWorkWeek: 'Sunday off' }))
test('saved default policy previews, validates, and saves a cross-month salary period and separate cutoff', () => checkDefaultPolicyEdit({ configured: true, changedCycle: true, changedCutoff: 28 }))
test('saved default policy clears the cutoff without changing the calendar salary period', () => checkDefaultPolicyEdit({ configured: true, initialCutoff: 20, changedCutoff: null }))
test('attendance cycle keeps recurring dates contiguous and uses the actual divisor', () => {
  const { attendanceCycleRange: range } = modules()('utils/attendanceCycle.ts')
  assert.deepEqual(range('2026-08', 26, 25), { start: '2026-07-26', end: '2026-08-25', days: 31 })
  assert.deepEqual(range('2026-12', 26, 25), { start: '2026-11-26', end: '2026-12-25', days: 30 })
  assert.deepEqual(range('2027-01', 26, 25), { start: '2026-12-26', end: '2027-01-25', days: 31 })
  assert.deepEqual(range('2026-02', 31, 30), { start: '2026-01-31', end: '2026-02-27', days: 28 })
  assert.deepEqual(range('2026-03', 31, 30), { start: '2026-02-28', end: '2026-03-30', days: 31 })
  assert.deepEqual(range('2028-02', 1, 31), { start: '2028-02-01', end: '2028-02-29', days: 29 })
})
test('saved default policy keeps the draft when the weekly off write is not reflected in the response', () => checkDefaultPolicyEdit({ configured: true, changedWorkWeek: 'Sunday off', staleWorkWeek: true }))
