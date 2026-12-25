import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const utilities = {}
new Function('exports', compile('../src/utils/payrollLocationAttendance.ts'))(utilities)
const locationSource = compile('../src/components/PayrollLocationAttendance.tsx')
const pageSource = compile('../src/pages/PayrollAttendancePage.tsx')
const monthlySource = compile('../src/components/MonthlyAttendanceInputs.tsx')
const monthlyImportUtilities = {}
new Function('exports', compile('../src/utils/monthlyAttendanceImport.ts'))(monthlyImportUtilities)
const monthlyWorkbookUtilities = {}
new Function('exports', compile('../src/utils/monthlyAttendanceWorkbook.ts'))(monthlyWorkbookUtilities)
const monthlyTemplate = {}, cycle = {}
new Function('exports', compile('../src/utils/attendanceCycle.ts'))(cycle)
new Function('exports', 'require', compile('../src/utils/monthlyAttendanceTemplate.ts'))(monthlyTemplate,
  name => ({ './attendanceCycle': cycle, './monthlyAttendanceWorkbook': monthlyWorkbookUtilities })[name])
const attendanceShift = {}
new Function('exports', compile('../src/shared/attendanceShift.ts'))(attendanceShift)
const skillFormula = {}
new Function('exports', compile('../src/utils/employeeSkillFormula.ts'))(skillFormula)
const navigationUtilities = {}
new Function('exports', compile('../src/utils/payrollAttendanceNavigation.ts'))(navigationUtilities)
const attendancePolicyScope = {}
new Function('exports', compile('../src/utils/attendancePolicyScope.ts'))(attendancePolicyScope)
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

// Exercise the actual hook effects, rendered controls and save payloads without
// starting the UI/API or writing employee/attendance data.
function mount(source, initialProps, dependencies) {
  const slots = []; let cursor = 0, tree, dirty = true, effects = [], props = initialProps
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo: (build, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: build() }; return slots[i].value },
    useCallback: (handler, deps) => react.useMemo(() => handler, deps),
    useEffect: (effect, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) { const previous = slots[i]; slots[i] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = effect() }) } },
  }
  const exports = {}
  new Function('exports', 'require', source)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd' || path === '@ant-design/icons') return new Proxy({}, { get: (_, name) => String(name) })
    if (path.endsWith('/agentic/PayrollAgenticBridge')) return { usePayrollNativeTool: () => null, usePayrollNativeState() {}, usePayrollAgenticPage() {} }
    if (path in dependencies) return dependencies[path](react)
    return { default: path, PageHeaderPortal: 'PageHeaderPortal' }
  })
  const render = next => { if (next) { props = { ...props, ...next }; dirty = true } let iterations = 0; do { dirty = false; cursor = 0; effects = []; tree = exports.default(props); const current = effects; effects = []; current.forEach(effect => effect()); if (++iterations > 25) throw Error('Hook render did not settle') } while (dirty); return tree }
  const all = (predicate, node) => {
    if (Array.isArray(node)) return node.flatMap(child => all(predicate, child))
    if (!node?.props) return []
    return [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'footer', 'message', 'description', 'clientControl', 'action', 'content'].flatMap(key => all(predicate, node.props[key]))]
  }
  render()
  return { render, all: predicate => all(predicate, tree), one: predicate => all(predicate, tree)[0], unmount: () => slots.forEach(slot => slot?.cleanup?.()), text: () => text(tree) }
}
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'footer'].map(key => text(node.props[key])).join(' ') : ''
const flush = async h => { for (let i = 0; i < 5; i++) { await Promise.resolve(); h.render() } }
const auth = { user: { id: 9, clientId: 0, permissions: ['settings.manage'] } }
const row = (id, extras = {}) => ({ key: `part-${id}`, employeeId: id, employeeName: `Employee ${id}`, employeeCode: `EMP${id}`, workLocationId: 10, workLocationName: 'Synthetic HQ', templateId: 'SOURCE', templateName: 'Reviewed location calculation', employeeTemplateId: 'MAIN', employeeTemplateName: 'Main payroll template', rulesHash: 'rules', inputVersion: `input-${id}`, nativePart: true, payrollDays: 30, monthlyPayrollDays: 30, presentDays: null, payableDays: null, issue: '', recorded: false, ...extras })
const context = (rows, extras = {}) => ({ clientId: 7, month: '2026-09', policyBatchId: '', groupIds: [3], version: 'version-1', storageAvailable: true, rows, ...extras })
const group = (extras = {}) => ({ id: 3, employeeIds: [1], attendanceMode: 'Monthly', ...extras })
function location(initialContext, extras = {}) {
  const loads = [], saves = [], downloads = [], parse = extras.parse || (async file => file.sheets)
  const h = mount(locationSource, { clientId: 7, group: group(), groupIds: [3], policyBatchId: '', reviewMonth: '2026-09', initialLocationId: 0, clientControl: null, onMessage() {}, ...extras.props }, {
    './AuthGate': () => ({ useAuthSession: () => auth }),
    '../hooks/useRecruitmentPreferences': react => ({ useSessionPreference: (_, value) => react.useState(value) }),
    '../services/payrollLocationService': () => ({ getPayrollLocationAttendance: (...args) => { const pending = deferred(); loads.push({ args, ...pending }); return pending.promise }, savePayrollLocationAttendance: request => { saves.push(request); return Promise.resolve({ ok: true, data: { savedParts: request.rows.length, publishedEmployees: 1, pendingEmployees: 0, context: initialContext } }) } }),
    '../services/settingsService': () => ({ getWorkLocationsResult: async () => extras.workLocationsResult || { ok: true, data: [{ id: 10, clientId: 7, state: 'Delhi' }, { id: 20, clientId: 7, state: 'Rajasthan' }] } }),
    '../utils/payrollLocationAttendance': () => utilities,
    '../utils/payrollAttendanceNavigation': () => navigationUtilities,
    '../utils/importPreview': () => ({ parseImportPreviewSheets: parse }),
    '../utils/xlsx': () => ({ downloadXlsx: (...args) => downloads.push(args) }),
  })
  return Object.assign(h, { loads, saves, downloads, load: async (ctx = initialContext) => { loads.at(-1).resolve({ ok: true, data: ctx }); await flush(h) }, table: () => h.one(p => p.fillHeight && p.columns), control: id => h.one(p => p['data-testid'] === `attendance-${id}`), day: (id, field) => h.table().columns.find(c => c.key === field).render(h.table().rows.find(r => r.employeeId === id)) })
}
const cells = sheet => ({ name: 'Attendance', headers: sheet.rows[0].map(c => typeof c === 'object' ? String(c.value) : String(c)), rows: sheet.rows.slice(1).map(r => r.map(c => typeof c === 'object' ? String(c.value) : String(c))) })
const filled = ctx => { const data = cells(utilities.buildLocationAttendanceWorkbook(ctx, 0)[0]); data.rows.forEach(values => { values[data.headers.indexOf('PresentDays')] = '0'; values[data.headers.indexOf('PayableDays')] = '0' }); return data }

test('location rows show the current employee template and retain the saved calculation explicitly', async () => {
  const h = location(context([row(1, { issue: 'Main differs from saved location calculation' })])); await h.load()
  const column = h.table().columns.find(c => c.key === 'templateName')
  assert.equal(column.value(h.table().rows[0]), 'Main payroll template')
  assert.match(text(column.render(h.table().rows[0])), /Main payroll template.*Saved location calculation:.*Reviewed location calculation/)
  assert.equal(h.control('edit').disabled, true)
  assert.match(text(h.table().columns.find(c => c.key === 'status').render(h.table().rows[0])), /Main differs/)
})

test('missing storage, saved payroll and row issues remain read only while valid rows can be edited', async () => {
  const missing = location(context([row(1)], { storageAvailable: false })); await missing.load()
  assert.equal(missing.control('edit').disabled, true)
  assert.match(missing.text(), /Database setup required/)
  assert.equal(missing.one(p => p['aria-label'] === 'Upload location attendance').disabled, true)
  const ctx = context([row(1), row(2, { lockedPayRunId: 81 }), row(3, { issue: 'Review salary assignment' })])
  const h = location(ctx, { props: { group: group({ employeeIds: [1, 2, 3] }) } }); await h.load()
  h.control('edit').onClick(); h.render()
  assert.equal(h.day(1, 'presentDays').props.type, 'number')
  assert.equal(text(h.day(2, 'presentDays')).trim(), 'Pending')
  assert.equal(text(h.day(3, 'presentDays')).trim(), 'Pending')
})

test('inline edits reject blank and nonfinite days; zero is submitted as zero with the exact source binding', async () => {
  const h = location(context([row(1)])); await h.load(); h.control('edit').onClick(); h.render()
  const change = (field, value) => { h.day(1, field).props.onChange({ target: { value } }); h.render() }
  change('presentDays', '0'); h.control('review-changes').onClick(); h.render()
  assert.match(h.text(), /enter payroll, present and payable/); assert.equal(h.saves.length, 0)
  change('payableDays', 'Infinity'); h.control('review-changes').onClick(); h.render()
  assert.match(h.text(), /whole number from 1 to 31/); assert.equal(h.saves.length, 0)
  change('payableDays', '0'); h.control('review-changes').onClick(); h.render()
  assert.equal(h.one(p => p.title === 'Review location attendance').open, true)
  h.control('apply').onClick(); await flush(h)
  assert.deepEqual(h.saves[0].rows, [{ key: 'part-1', employeeId: 1, workLocationId: 10, payrollDays: 30, presentDays: 0, payableDays: 0, inputVersion: 'input-1' }])
  assert.equal(h.saves[0].contextVersion, 'version-1')
})

test('selected employees scope the displayed rows, download and upload together', async () => {
  const ctx = context([row(1), row(2, { workLocationId: 20, workLocationName: 'Other location' })])
  const h = location(ctx); await h.load()
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [1])
  await h.one(p => p['aria-label'] === 'Download template').onClick()
  assert.equal(h.downloads[0][1][0].rows.length, 2)
  assert.equal(h.downloads[0][1][0].rows[1][0].value, 'EMP1')
  assert.equal(cells(h.downloads[0][1][0]).rows[0][cells(h.downloads[0][1][0]).headers.indexOf('State')], 'Delhi')
  const upload = h.one(p => p['aria-label'] === 'Upload location attendance')
  upload.onChange({ target: { files: [{ sheets: [filled(ctx)] }], value: '' } }); await flush(h)
  assert.match(h.text(), /employee or location changed/)
  assert.equal(h.one(p => p.title === 'Review location attendance').open, false)
  assert.equal(h.saves.length, 0)
})

test('native location inputs retain location selection, row scope and workbook filtering', async () => {
  const h = location(context([row(1), row(2, { workLocationId: 20, workLocationName: 'South' })]), { props: { group: group({ employeeIds: [1, 2] }) } })
  await h.load()
  const tools = () => h.one((p, node) => node.type === 'Popover' && p.children.props.className === 'attendance-tools')
  assert.equal(tools().open, false)
  tools().onOpenChange(true); h.render()
  assert.equal(tools().open, true)
  assert.match(text(tools().content), /Download template.*Upload & review/)
  assert.equal(h.one(p => p['aria-label'] === 'Refresh location attendance'), undefined)
  const picker = () => h.one(p => p.options?.some(option => option.value === 20))
  assert.equal(picker().value, 0)
  picker().onChange(20); h.render()
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [2])
  await h.one(p => p['aria-label'] === 'Download template').onClick()
  assert.deepEqual(cells(h.downloads[0][1][0]).rows.map(r => r[0]), ['EMP2'])
  picker().onChange(0); h.render()
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [1, 2])
})

test('late context responses and errors never replace a newer client/month or an unmounted review', async () => {
  const h = location(context([row(1)]))
  const first = h.loads[0]
  h.render({ clientId: 8, reviewMonth: '2026-10' })
  const last = h.loads.at(-1)
  last.resolve({ ok: true, data: context([row(2)], { clientId: 8, month: '2026-10' }) }); await flush(h)
  first.resolve({ ok: true, data: context([row(1)]) }); await flush(h)
  assert.equal(h.table().rows.length, 0) // employee 2 is outside the preserved selected roster
  assert.doesNotMatch(h.text(), /could not be loaded/)
  const rejected = location(context([row(1)])); rejected.loads[0].reject(Error('offline')); await flush(rejected)
  assert.match(rejected.text(), /could not be loaded/)
  rejected.one(p => p.children === 'Retry attendance').onClick(); rejected.render()
  assert.equal(rejected.loads.length, 2)
  await rejected.load()
  assert.deepEqual(rejected.table().rows.map(r => r.employeeId), [1])
  assert.equal(rejected.one(p => p.children === 'Retry attendance'), undefined)
  const gone = location(context([row(1)])); gone.unmount(); gone.loads[0].resolve({ ok: true, data: context([row(1)]) }); await flush(gone)
  assert.equal(gone.table(), undefined)
})

test('a pending upload is discarded when the selected payroll employee scope changes', async () => {
  const pending = deferred(), ctx = context([row(1), row(2)])
  const h = location(ctx, { parse: () => pending.promise }); await h.load()
  h.one(p => p['aria-label'] === 'Upload location attendance').onChange({ target: { files: [{}], value: '' } })
  h.render({ group: group({ employeeIds: [2] }) })
  pending.resolve([filled(context([row(1)]))]); await flush(h)
  assert.equal(h.one(p => p.title === 'Review location attendance').open, false)
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [2]); assert.equal(h.saves.length, 0)
})

test('an unselected source employee does not block ordinary employees behind the location-storage path', async () => {
  const h = location(context([row(1, { nativePart: false }), row(2)], { storageAvailable: false })); await h.load()
  assert.ok(h.one(p => p.headerControlsSlot === 'attendance-review-page-controls' && p.group))
  assert.equal(h.table(), undefined)
})

const defaultPolicy = (clientId, extras = {}) => ({ clientId, isConfigured: false, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31, ...extras })
function page(search, readDefault = async id => ({ ok: true, data: defaultPolicy(id) }), savedReview = {}) {
  const clients = deferred(), policies = [], navigations = [], route = { search, key: 'route-1', state: null }
  const h = mount(pageSource, {}, {
    'react-router-dom': () => ({ useLocation: () => route, useNavigate: () => destination => navigations.push(destination) }),
    '../components/AuthGate': () => ({ useAuthSession: () => auth }),
    '../components/ClientOption': () => ({ clientChoice: c => ({ value: c.id, label: c.name, code: c.code }) }),
    '../components/ToastProvider': () => ({ useToast: () => () => {} }),
    '../hooks/useClientMetadata': () => ({ useClientMetadata: () => new Map() }),
    '../hooks/useAttendanceReviewDefault': () => ({ useAttendanceReviewDefault: () => ({ policyKey: null, canSave: false, loading: false, saving: false, error: '', ...savedReview }) }),
    '../services/payrollService': () => ({ getClientsResult: () => clients.promise.then(data => Array.isArray(data) ? { ok: true, data } : data) }),
    '../services/leaveAttendanceService': () => ({ getDefaultPayrollAttendancePolicyResult: readDefault, getAttendanceGroupsResult: id => { const pending = deferred(); policies.push({ id, ...pending }); return pending.promise } }),
    '../utils/payrollAttendanceNavigation': () => navigationUtilities,
    '../utils/attendancePolicyScope': () => attendancePolicyScope,
  })
  return Object.assign(h, { clients, policies, route, navigations, policy: () => h.one(p => p.testId === 'attendance-policy-select'), review: () => h.one(p => p.groupIds && p.group) })
}
const policy = (id, ids = [1, 2]) => ({ id, clientId: 7, name: 'Monthly attendance', workLocationName: 'Synthetic HQ', policyBatchId: 'batch-1', employeeIds: ids, isActive: true })
test('late route policies never display raw group identifiers and preserve explicit batch and employee focus', async () => {
  const h = page('?clientId=7&period=2026-10&groupIds=151&policyBatchId=batch-1&employeeIds=2')
  assert.equal(h.policy().value, '')
  assert.doesNotMatch(h.text(), /groups:151/)
  h.clients.resolve([{ id: 7, name: 'Client 7', code: 'C7', isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  assert.equal(h.policy().options.find(o => o.value === h.policy().value).label, 'Monthly attendance - Synthetic HQ')
  assert.deepEqual(h.review().group.employeeIds, [2]); assert.equal(h.review().policyBatchId, 'batch-1')
})

test('stale group/batch routes and out-of-scope employee IDs fail closed instead of broadening attendance', async () => {
  for (const query of ['groupIds=151,999&policyBatchId=batch-1', 'policyBatchId=missing-batch']) {
    const h = page(`?clientId=7&${query}`); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
    h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
    assert.equal(h.review(), undefined); assert.equal(h.policy().value, ''); assert.match(h.text(), /Selected attendance policy is unavailable/)
  }
  const h = page('?clientId=7&groupIds=151&employeeIds=999'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  assert.deepEqual(h.review().group.employeeIds, [])
})

test('failed policy fetch stays distinct from an unconfigured client', async () => {
  const h = page('?clientId=7'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: false, data: [], error: 'API unavailable' }); await flush(h)
  assert.match(h.text(), /Unable to load attendance policies/); assert.doesNotMatch(h.text(), /No attendance policy configured/)
})

test('manually choosing a policy clears a stale navigation batch contract', async () => {
  const h = page('?clientId=7&groupIds=151&policyBatchId=outdated-batch'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151), policy(152)] }); await flush(h)
  assert.equal(h.review().policyBatchId, 'outdated-batch')
  h.policy().onChange('group:151'); h.render()
  assert.equal(h.review().policyBatchId, '')
  assert.deepEqual(h.review().groupIds, [151])
})

test('a failed next-client policy request cannot render the prior client policy', async () => {
  const h = page('?clientId=7'); h.clients.resolve([{ id: 7, isActive: true }, { id: 8, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  assert.ok(h.review())
  h.route.search = '?clientId=8'; h.route.key = 'route-2'; h.render(); await flush(h)
  h.policies.at(-1).resolve({ ok: false, data: [], error: 'offline' }); await flush(h)
  assert.equal(h.review(), undefined); assert.match(h.text(), /Unable to load attendance policies/)
})

test('mixed monthly and punch policies require an explicit policy instead of inheriting the first policy mode', async () => {
  const h = page('?clientId=7'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151, [1]), { ...policy(152, [2]), attendanceMode: 'Monthly' }] }); await flush(h)
  assert.equal(h.review(), undefined); assert.match(h.text(), /Select one attendance input mode/)
  h.policy().onChange('group:152'); h.render()
  assert.deepEqual(h.review().group.employeeIds, [2]); assert.equal(h.review().group.attendanceMode, 'Monthly')
})

test('returning to payroll carries the current attendance month and exact selected scope without saving', async () => {
  const h = page('?clientId=7&period=2026-10&groupIds=151&policyBatchId=batch-1&employeeIds=2')
  h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  h.review().onPayrollNavigate('run', { month: '2026-11', workLocationId: 10 })
  const url = new URL(h.navigations[0], 'http://localhost')
  assert.equal(url.pathname, '/payroll/regular')
  assert.deepEqual(navigationUtilities.readAttendancePayrollReturn(url.searchParams), { clientId: 7, period: '2026-11', groupIds: [151], policyBatchId: 'batch-1', employeeIds: [2], workLocationId: 10, step: 'run' })
  assert.equal(h.navigations.length, 1)
})

test('a client with no scoped policies opens its standard default attendance review', async () => {
  const h = page('?clientId=7')
  h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [] }); await flush(h)
  assert.equal(h.review().policyBatchId, 'default:7')
  assert.doesNotMatch(h.text(), /Set as default|Clear default/)
  assert.equal(h.review().group.attendanceCycleEndDay, 31)
  assert.deepEqual(h.review().groupIds, [])
  assert.equal(h.review().focusedEmployeeIds, undefined)
})

test('selecting a permitted review policy remembers it without a separate default button', async () => {
  for (const canSave of [false, true]) {
    const saved = []
    const h = page('?clientId=7', undefined, { canSave, policyKey: 'group:151', save: async key => { saved.push(key); return true } })
    h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
    h.policies[0].resolve({ ok: true, data: [policy(151), policy(152)] }); await flush(h)
    assert.deepEqual(h.review().groupIds, [151])
    assert.doesNotMatch(h.text(), /Set as default|Clear default/)
    assert.deepEqual(saved, [])
    h.policy().onChange('group:152'); await flush(h)
    assert.deepEqual(h.review().groupIds, [152])
    assert.deepEqual(saved, canSave ? ['group:152'] : [])
  }
})

test('a sole scoped policy opens automatically when the optional default cannot be loaded', async () => {
  const pending = deferred()
  const h = page('?clientId=7', () => pending.promise)
  h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151, [1])] }); await flush(h)
  pending.resolve({ ok: false, data: null, error: 'Unable to load default settings' }); await flush(h)
  assert.equal(h.policy().value, 'group:151')
  assert.deepEqual(h.review().groupIds, [151])
})

test('default attendance links keep explicit employee and work-location focus and return without group IDs', async () => {
  const h = page('?clientId=7&period=2026-10&policyBatchId=default%3A7&employeeIds=2&workLocationId=20', async id => ({
    ok: true, data: defaultPolicy(id, { isConfigured: true, attendanceCycleStartDay: 26, attendanceCycleEndDay: 25 })
  }))
  h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151, [1])] }); await flush(h)
  assert.equal(h.policy().value, 'default:7')
  assert.equal(h.review().group.attendanceCycleStartDay, 26)
  assert.deepEqual(h.review().focusedEmployeeIds, [2])
  assert.equal(h.review().initialLocationId, 20)
  h.review().onPayrollNavigate('run', { month: '2026-11', workLocationId: 20, employeeIds: [2] })
  const url = new URL(h.navigations[0], 'http://localhost')
  assert.deepEqual(navigationUtilities.readAttendancePayrollReturn(url.searchParams), { clientId: 7, period: '2026-11', groupIds: [], policyBatchId: 'default:7', employeeIds: [2], workLocationId: 20, step: 'run' })
})

test('changing clients ignores delayed default attendance settings from the previous client', async () => {
  const pending = new Map()
  const h = page('?clientId=7', id => { const request = deferred(); pending.set(id, request); return request.promise })
  h.clients.resolve([{ id: 7, isActive: true }, { id: 8, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [] }); await flush(h)
  h.route.search = '?clientId=8'; h.route.key = 'route-2'; h.render(); await flush(h)
  h.policies.at(-1).resolve({ ok: true, data: [] })
  pending.get(8).resolve({ ok: true, data: defaultPolicy(8, { attendanceCycleEndDay: 25 }) }); await flush(h)
  pending.get(7).resolve({ ok: true, data: defaultPolicy(7) }); await flush(h)
  assert.equal(h.review().policyBatchId, 'default:8')
  assert.equal(h.review().group.clientId, 8)
  assert.equal(h.review().group.attendanceCycleEndDay, 25)
})

test('default attendance review uses the API roster and never widens explicit employee or location focus', async () => {
  const ctx = context([row(1, { nativePart: false }), row(2, { nativePart: false, workLocationId: 20 })], { policyBatchId: 'default:7', groupIds: [] })
  const h = location(ctx, { props: { group: group({ id: 0, employeeIds: [] }), groupIds: [], policyBatchId: 'default:7', initialLocationId: 20 } })
  await h.load()
  assert.deepEqual(h.loads.at(-1).args, [7, '2026-09', 'default:7', []])
  const monthly = () => h.one(p => p.monthlyInputRows)
  assert.equal(monthly().useDefaultPolicy, true)
  assert.deepEqual(monthly().group.employeeIds, [2])
  assert.equal(monthly().navigationLocationId, 20)
  h.render({ focusedEmployeeIds: [1] })
  assert.deepEqual(monthly().group.employeeIds, [])
  assert.equal(monthly().navigationLocationId, 20)
  h.render({ initialLocationId: 0 })
  assert.deepEqual(monthly().group.employeeIds, [1])
  h.render({ focusedEmployeeIds: [] })
  assert.equal(monthly(), undefined)
  assert.deepEqual(h.table().rows, [])
})

test('a response for another period cannot populate the default attendance review', async () => {
  const h = location(context([], { policyBatchId: 'default:7', groupIds: [] }), { props: { group: group({ id: 0, employeeIds: [] }), groupIds: [], policyBatchId: 'default:7' } })
  await h.load(context([row(1, { nativePart: false })], { month: '2026-08', policyBatchId: 'default:7', groupIds: [] }))
  assert.match(h.text(), /did not match this default attendance policy and payroll month/)
  assert.equal(h.one(p => p.monthlyInputRows), undefined)
  assert.deepEqual(h.table().rows, [])
})

test('both attendance branches receive guarded payroll navigation with current dirty/save state', async () => {
  const go = () => {}
  const native = location(context([row(1)]), { props: { onPayrollNavigate: go } }); await native.load()
  const nav = () => native.one(p => p.onNavigate === go)
  assert.equal(nav().hasUnsavedChanges, false)
  native.one(p => p['data-testid'] === 'attendance-edit').onClick(); native.render()
  native.day(1, 'presentDays').props.onChange({ target: { value: '0' } }); native.render()
  assert.equal(nav().hasUnsavedChanges, true)
  const ordinary = location(context([row(1, { nativePart: false })], { storageAvailable: false }), { props: { onPayrollNavigate: go } }); await ordinary.load()
  assert.equal(ordinary.one(p => p.headerControlsSlot && p.group).onPayrollNavigate, go)
})

test('ordinary and Main monthly inputs always use the existing monthly path, independently of location storage', async () => {
  for (const storageAvailable of [false, true]) {
    const h = location(context([row(1, { nativePart: false, usesEmployeeTemplatePolicy: true })], { storageAvailable })); await h.load()
    assert.deepEqual(h.one(p => p.monthlyInputRows).monthlyInputRows.map(r => r.employeeId), [1])
    assert.equal(h.table(), undefined); assert.equal(h.one(p => p.message === 'Database setup required to save attendance'), undefined)
  }
  const daily = location(context([row(1, { nativePart: false, usesEmployeeTemplatePolicy: true })]), { props: { group: group({ attendanceMode: 'Date-wise' }) } }); await daily.load()
  assert.deepEqual(daily.one(p => p.headerControlsSlot && p.group).monthlyInputRows.map(r => r.employeeId), [1])
})

test('mixed employee and reviewed native inputs stay separate without making Main depend on location storage', async () => {
  const h = location(context([row(1, { nativePart: false, usesEmployeeTemplatePolicy: true }), row(2)], { storageAvailable: false }), { props: { group: group({ employeeIds: [1, 2] }) } }); await h.load()
  assert.deepEqual(h.one(p => p.monthlyInputRows).monthlyInputRows.map(r => r.employeeId), [1])
  h.one(p => p.testId === 'attendance-input-path').onChange('location'); h.render()
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [2])
  assert.equal(h.one(p => p['data-testid'] === 'attendance-edit').disabled, true)
  h.one(p => p.testId === 'attendance-input-path').onChange('main'); h.render()
  assert.deepEqual(h.one(p => p.monthlyInputRows).monthlyInputRows.map(r => r.employeeId), [1])
})

const monthlyRow = (id, extras = {}) => ({ employeeId: id, employeeCode: `EMP${id}`, employeeName: `Employee ${id}`, month: '2026-09', workLocationId: 10, workingDays: 30, presentDays: 30, payableDays: 30, lopDays: 0, sourceType: 'Monthly', remarks: '', ...extras })
const monthlyMeta = (id, extras = {}) => row(id, { nativePart: false, usesEmployeeTemplatePolicy: true, ...extras })
function monthly(meta = [monthlyMeta(1)], extras = {}) {
  const loads = [], saves = [], messages = [], downloads = [], previews = []
  let refreshPf
  const h = mount(monthlySource, { clientId: 7, reviewMonth: '2026-09', metadata: meta, navigationLocationId: 0, onMessage: (...args) => messages.push(args), ...extras.props }, {
    './AuthGate': () => ({ useAuthSession: () => extras.session || null }),
    '../hooks/useClientMetadata': () => ({ useClientMetadata: () => new Map([[7, { id: 7, name: 'Synthetic client' }]]) }),
    '../utils/clientAccess': () => ({ isSelectedClientUser: user => user.clientAccessMode === 'Selected', assignedClients: user => user.assignedClientIds || [] }),
    '../services/payrollCalculationService': () => ({ simulateSavedEmployeeSalary: (...args) => { const pending = deferred(); previews.push({ args, ...pending }); return pending.promise } }),
    '../services/employeeMasterChanges': () => ({ onEmployeeMasterSaved: (_client, refresh) => {
      refreshPf = () => refresh({ pfApplicabilityChanged: true }); return () => { refreshPf = undefined }
    } }),
    '../utils/employeeSkillFormula': () => skillFormula,
    './EmployeeBulkWorkbookModal': () => ({ AttendanceBulkWorkbookModal: 'AttendanceBulkWorkbookModal' }),
    '../services/leaveAttendanceService': () => ({ saveMonthlyOvertime: extras.saveOvertime, getMonthlyAttendanceResult: (...args) => { const pending = deferred(); loads.push({ args, ...pending }); return pending.promise }, saveMonthlyAttendance: (...args) => { saves.push(args); return extras.save ? extras.save(...args) : Promise.resolve({ ok: true, data: args[2] }) } }),
    '../utils/importPreview': () => ({ parseImportPreviewSheets: extras.parse || (async file => file.sheets) }),
    '../utils/monthlyAttendanceImport': () => monthlyImportUtilities,
    '../utils/monthlyAttendanceWorkbook': () => monthlyWorkbookUtilities,
    '../utils/monthlyAttendanceTemplate': () => monthlyTemplate,
    '../shared/attendanceShift': () => attendanceShift,
    '../utils/xlsx': () => ({ downloadXlsx: (...args) => downloads.push(args) }),
    '../services/settingsService': () => ({ getWorkLocationsResult: extras.locationRead || (async () => ({ ok: true, data: extras.locations || [{ id: 10, clientId: 7, name: 'Synthetic HQ', state: 'Delhi' }] })) }),
  })
  const table = () => h.one(p => p.fillHeight && p.columns)
  const cell = (id, field) => {
    const column = table().columns.find(c => c.key === field), value = table().rows.find(r => r.employeeId === id)
    return column.render ? column.render(value) : column.value ? column.value(value) : value[field]
  }
  const input = node => Array.isArray(node) ? node.map(input).find(Boolean) : node?.props?.type === 'number' ? node : node?.props ? input(node.props.children) : undefined
  return Object.assign(h, { loads, saves, messages, downloads, previews, cell, refreshPf: () => refreshPf?.(), load: async (rows = [monthlyRow(1)]) => {
    loads.at(-1).resolve({ ok: true, data: rows }); await flush(h); matchingMonthlyRows(h)
  }, table,
    day: (id, field) => input(cell(id, field)), cellText: (id, field) => text(cell(id, field)), status: id => table().columns.find(c => c.key === 'status').value(table().rows.find(r => r.employeeId === id)) })
}

test('monthly split starts hidden, protects locked rows and refreshes only the saved employee and net pay', async () => {
  const h = monthly([monthlyMeta(1), monthlyMeta(2, { lockedPayRunId: 81 })], { session: netPaySession })
  await h.load([monthlyRow(1), monthlyRow(2)])
  const toggle = () => h.one(p => p.children === 'Split Location')
  const button = id => h.cell(id, 'employeeName').props.children[0]?.props?.children.props
  assert.equal(toggle().checked, false)
  assert.equal(button(1), undefined)
  toggle().onChange({ target: { checked: true } }); h.render()
  assert.equal(button(2).disabled, true)
  button(1).onClick(); h.render()
  const modal = h.one(p => p.employee?.employeeId === 1 && p.onSaved)
  assert.equal(modal.payrollDays, 30)
  const saving = modal.onSaved(26)
  await h.load([monthlyRow(1, { sourceType: 'MonthlySplit', presentDays: 26, payableDays: 26, splitPayableDays: [11, 15], lopDays: 4 }), monthlyRow(2, { payableDays: 5 })])
  await saving
  assert.equal(h.day(1, 'payableDays').props.value, '26')
  assert.match(h.cellText(1, 'payableDays'), /11 \+ 15\s*=\s*26/)
  assert.equal(h.day(1, 'presentDays').props.disabled, true)
  assert.equal(h.day(2, 'payableDays').props.value, '30')
  assert.deepEqual(h.previews[0].args.slice(0, 3), [7, 1, '2026-09'])
  toggle().onChange({ target: { checked: false } }); h.render()
  assert.match(h.status(1), /Enable Split Location/)
  assert.equal(h.day(1, 'payableDays').props.disabled, true)
  assert.equal(h.saves.length, 0)
  h.unmount()
})

test('Split Location opens checked only for a saved split in the current batch and month', async () => {
  const h = monthly([monthlyMeta(1), monthlyMeta(2)])
  const checked = () => h.one(p => p.children === 'Split Location').checked
  const split = monthlyRow(2, { sourceType: 'MonthlySplit', splitPayableDays: [10, 20] })
  await h.load([monthlyRow(1), split])
  assert.equal(checked(), true)
  assert.equal(h.cell(1, 'employeeName').props.children[0].props.children.props['aria-label'], 'Split location for EMP1')
  h.render({ metadata: [monthlyMeta(1)] })
  await h.load([monthlyRow(1), split])
  assert.equal(checked(), false)
  h.render({ metadata: [monthlyMeta(1), monthlyMeta(2)] })
  await h.load([monthlyRow(1), split])
  assert.equal(checked(), true)
  h.render({ reviewMonth: '2026-10' })
  await flush(h)
  await h.load([monthlyRow(2, { month: '2026-10' }), split])
  assert.equal(checked(), false)
  assert.equal(h.saves.length, 0)
  h.unmount()
})

test('saved split days remain visible under Payable without opening the popup or loading salary', async () => {
  const h = monthly([monthlyMeta(1), monthlyMeta(2)])
  await h.load([monthlyRow(1, { sourceType: 'MonthlySplit', splitPayableDays: [10, 11.5, 8.5] }), monthlyRow(2)])
  assert.match(h.cellText(1, 'payableDays'), /10 \+ 11.5 \+ 8.5\s*=\s*30/)
  assert.doesNotMatch(h.cellText(1, 'presentDays'), /10 \+/)
  assert.doesNotMatch(h.cellText(2, 'payableDays'), /\+/)
  assert.equal(h.previews.length, 0)
  h.unmount()
})

test('split fills only a missing location state and keeps both day inputs through a failed save and retry', async () => {
  const oldWindow = globalThis.window
  globalThis.window = { setTimeout: fn => { fn() }, clearTimeout() {} }
  const updates = [], previews = []
  const locations = [{ id: 10, name: 'Site A', state: '  ' }, { id: 20, name: 'Site B', state: 'Delhi' }]
  const rows = [{ workLocationId: 10, payableDays: 10 }, { workLocationId: 20, payableDays: 11 }]
  const modal = mount(compile('../src/components/MonthlyLocationSplitModal.tsx'),
    { clientId: 7, employee: monthlyRow(1), payrollDays: 30, canSetState: false },
    { '../services/monthlyLocationSplitService': () => ({
      getMonthlySplit: async () => ({ ok: true, data: { version: 'v1', locations, rows } }),
      previewMonthlySplit: async request => { previews.push(request); return { ok: true, data: { monthlySplit: request.rows } } },
    }), '../services/settingsService': () => ({
      getDropdownsResult: async () => ({ ok: true, data: [{ type: 'State', value: 'Gujarat', isActive: true, clientId: 0 },
        { type: 'State', value: 'Hidden', isActive: true, clientId: 9 }] }),
      fillWorkLocationState: async (...args) => { updates.push(args); return updates.length === 1
        ? { ok: false, error: 'Try again' } : { ok: true, data: { id: 10, state: 'Gujarat' } } },
    }) })
  try {
    await flush(modal)
    const picker = () => modal.one(p => p.ariaLabel === 'State for Site A')
    const save = () => modal.one(p => p['aria-label'] === 'Save state for Site A')
    assert.equal(picker(), undefined)
    assert.match(modal.text(), /State missing.*Delhi/)
    modal.render({ canSetState: true }); await flush(modal)
    assert.deepEqual(picker().options.map(option => option.value), ['Delhi', 'Gujarat'])
    assert.equal(modal.one(p => p.ariaLabel === 'State for Site B'), undefined)
    picker().onChange('Gujarat'); modal.render()
    assert.equal(updates.length, 0)
    save().onClick(); await flush(modal)
    assert.match(modal.text(), /Try again/)
    assert.equal(previews.length, 0)
    save().onClick(); await flush(modal)
    assert.deepEqual(updates, [[7, 10, 'Gujarat'], [7, 10, 'Gujarat']])
    assert.equal(picker(), undefined)
    assert.match(modal.text(), /Gujarat.*Delhi/)
    assert.deepEqual(previews.map(request => request.rows), [rows])
    assert.equal(modal.one(p => p.children === 'Save split').disabled, false)
  } finally { modal.unmount(); globalThis.window = oldWindow }
})

test('monthly split defaults only the first unsaved row to the employee’s active location', async () => {
  const oldWindow = globalThis.window
  globalThis.window = { setTimeout: () => 1, clearTimeout() {} }
  const locations = [1, 2, 3].map(id => ({ id, name: 'Site ' + id, state: 'S' + id }))
  const saved = [{ workLocationId: 1, payableDays: 12 }, { workLocationId: 3, payableDays: 18 }]
  try {
    for (const [workLocationId, rows, expected] of [[2, [], [2, 0]], [9, [], [0, 0]], [2, saved, [1, 3]]]) {
      const modal = mount(compile('../src/components/MonthlyLocationSplitModal.tsx'),
        { clientId: 7, employee: monthlyRow(1, { workLocationId }), payrollDays: 30 },
        { '../services/monthlyLocationSplitService': () => ({
          getMonthlySplit: async () => ({ ok: true, data: { version: 'v1', locations, rows } }),
        }) })
      try {
        await flush(modal)
        assert.deepEqual([1, 2].map(i => modal.one(p => p.ariaLabel === 'Work location ' + i).value), expected)
        assert.deepEqual([1, 2].map(i => modal.one(p => p['aria-label'] === 'Payable days ' + i).value), rows.length ? ['12', '18'] : ['', ''])
      } finally { modal.unmount() }
    }
  } finally { globalThis.window = oldWindow }
})

test('monthly split requires distinct locations and an up-to-date preview before posting only monthly days', async () => {
  const oldWindow = globalThis.window
  globalThis.window = { setTimeout: fn => { fn() }, clearTimeout() {} }
  const previews = [], saves = [], saved = []
  const locations = [1, 2, 3].map(id => ({ id, name: 'Site ' + id, state: 'S' + id }))
  const modal = mount(compile('../src/components/MonthlyLocationSplitModal.tsx'),
    { clientId: 7, employee: monthlyRow(1), payrollDays: 30, allowBeforeJoiningDate: false, onSaved: days => saved.push(days) },
    { '../services/monthlyLocationSplitService': () => ({
      getMonthlySplit: async () => ({ ok: true, data: { version: 'v1', locations, rows: [] } }),
      previewMonthlySplit: (request, signal) => { const pending = deferred(); previews.push({ ...pending, request, signal }); return pending.promise },
      saveMonthlySplit: async request => { saves.push(request); return { ok: true, data: { saved: true } } },
    }) })
  try {
    await flush(modal)
    const choose = (index, value) => { modal.one(p => p.ariaLabel === 'Work location ' + index).onChange(value); modal.render() }
    const days = (index, value) => { modal.one(p => p['aria-label'] === 'Payable days ' + index).onChange({ target: { value } }); modal.render() }
    const save = () => modal.one(p => p.children === 'Save split')
    choose(1, '1'); choose(2, '1'); days(1, '15'); days(2, '16')
    assert.match(modal.text(), /different location/)
    choose(2, '2')
    assert.match(modal.text(), /cannot exceed 30/)
    days(2, '14.501')
    assert.equal(previews.length, 0)
    days(2, '14.5'); days(1, '12')
    assert.equal(previews[0].signal.aborted, true)
    assert.equal(save().disabled, true)
    const latest = previews.at(-1)
    latest.resolve({ ok: true, data: { monthlySplit: latest.request.rows.map(row => ({ ...row,
      hardshipRate: 10, hardshipAmount: 2100, pt: 100, employeeLwf: 15, employerLwf: 30 })) } })
    await flush(modal)
    assert.match(modal.text(), /10%.*2,100.*100.*15.*30/)
    assert.equal(save().disabled, false)
    save().onClick(); await flush(modal)
    assert.deepEqual(saved, [26.5])
    assert.deepEqual(saves, [{ clientId: 7, month: '2026-09', employeeId: 1, version: 'v1', payrollDays: 30, allowBeforeJoiningDate: false,
      rows: [{ workLocationId: 1, payableDays: 12 }, { workLocationId: 2, payableDays: 14.5 }] }])
  } finally { modal.unmount(); globalThis.window = oldWindow }
})

test('monthly day edits save explicit zero and balanced LOP through the existing monthly endpoint only', async () => {
  const h = monthly(); await h.load()
  for (const field of ['presentDays', 'payableDays']) { h.day(1, field).props.onChange({ target: { value: '0' } }); h.render() }
  assert.equal(h.saves.length, 0)
  h.day(1, 'payableDays').props.onBlur(); await flush(h)
  assert.equal(h.saves.length, 1); assert.deepEqual(h.saves[0].slice(0, 2), [7, '2026-09'])
  assert.deepEqual(h.saves[0][2].map(r => [r.employeeId, r.workingDays, r.presentDays, r.payableDays, r.lopDays]), [[1, 30, 0, 0, 30]])
  assert.equal(h.table().rows[0].payableDays, 0)
})

const fillControl = (h, action) => h.one(p => p['data-testid'] === `monthly-fill-${action}`)
const openMonthlyTool = (h, key) => {
  const menu = h.one(p => p.menu?.items).menu
  const item = menu.items.find(item => item.key === key)
  assert.ok(item && !item.disabled, `Monthly tool ${key} is available`)
  const select = item.onClick ?? menu.onClick
  select({ key }); h.render()
}
const openWorkbook = h => {
  openMonthlyTool(h, 'upload')
  return h.one((_, node) => node.type === 'AttendanceBulkWorkbookModal')
}
const setFillDays = (h, value) => {
  openMonthlyTool(h, 'fill')
  h.one(p => p['aria-label'] === 'Days to fill').onChange({ target: { value } }); h.render()
}
const matchingMonthlyRows = (h, predicate = () => true) => { const table = h.table(); table.onVisibleRowsChange(table.rows.filter(predicate)); h.render() }
const applyMonthlyReview = h => h.one(p => p['data-testid'] === 'monthly-attendance-apply')

test('monthly tools respect the Category filter and retain the filtered employee identities in blank and populated workbooks', async () => {
  const h = monthly([monthlyMeta(1), monthlyMeta(2), monthlyMeta(3)])
  await h.load([monthlyRow(1, { skillCategory: 'Skilled' }), monthlyRow(2, { skillCategory: 'Fixed' }), monthlyRow(3, { skillCategory: 'Skilled' })])
  const table = h.table()
  assert.deepEqual(table.columns.slice(0, 2).map(column => column.label), ['Employee', 'Category'])
  assert.equal(table.columns.some(column => ['Location', 'Salary template'].includes(column.label)), false)
  assert.equal(h.one(p => p.ariaLabel === 'Employee category'), undefined)
  assert.doesNotMatch(h.text(), /Cancel edits|Refresh review/)
  const category = table.columns.find(column => column.key === 'skillCategory')
  assert.notEqual(category.filterable, false)
  matchingMonthlyRows(h, row => category.value(row) === 'Skilled')
  const workbook = openWorkbook(h)
  for (const includeExisting of [true, false]) {
    await workbook.onDownload(includeExisting); h.render()
    const sheet = cells(h.downloads.at(-1)[1][0])
    assert.deepEqual(sheet.rows.map(row => row[sheet.headers.indexOf('EmployeeCode')]), ['EMP1', 'EMP3'])
    assert.equal(sheet.rows[0][sheet.headers.indexOf('PresentDays')], includeExisting ? '30' : '')
  }
  workbook.onClose(); h.render()
  setFillDays(h, '22')
  fillControl(h, 'present').onClick(); h.render()
  assert.deepEqual(h.one(p => p.columns && p.rowSelection).rows.map(row => row.employeeId), [1, 3])
  assert.equal(h.saves.length, 0)
})

test('Payable fill reviews every matching row beyond page size and skips locked, source, invalid and unchanged rows', async () => {
  const attendance = Array.from({ length: 40 }, (_, i) => monthlyRow(i + 1))
  Object.assign(attendance[2], { sourceType: 'ExcelPayableOverride' })
  Object.assign(attendance[3], { payrollDays: 20, presentDays: 20, payableDays: 20 })
  Object.assign(attendance[4], { presentDays: 20, payableDays: 20, presentCalculation: { eligibleDays: 20 } })
  Object.assign(attendance[5], { workingDays: 0, presentDays: null, payableDays: 0,
    presentCalculation: { paidNonWorkDays: 4, weeklyOffDays: 4, holidayDays: 0, paidLeaveDays: 0 } })
  Object.assign(attendance[6], { workingDays: 0, presentDays: null, payableDays: 0 })
  Object.assign(attendance[7], { payableDays: 24 })
  const h = monthly(attendance.map(row => monthlyMeta(row.employeeId, row.employeeId === 2 ? { lockedPayRunId: 11 } : {})), { session: netPaySession })
  await h.load(attendance)
  matchingMonthlyRows(h, row => row.employeeId <= 35)
  setFillDays(h, '24')
  fillControl(h, 'payable').onClick(); h.render()
  assert.equal(h.saves.length, 0)
  assert.equal(h.one(p => p.title === 'Review Payable fill').open, true)
  assert.match(h.text(), /Synthetic client\s+·\s+2026-09/)
  assert.match(h.text(), /29\s+of\s+35\s+matching employees will be updated/)
  assert.match(h.text(), /5 matching employees skipped/)
  assert.match(h.text(), /1 unchanged/)
  applyMonthlyReview(h).onClick(); await flush(h)
  assert.equal(h.saves.length, 1)
  const ids = h.saves[0][2].map(row => row.employeeId)
  assert.deepEqual(ids, Array.from({ length: 35 }, (_, i) => i + 1).filter(id => ![2, 3, 4, 5, 7, 8].includes(id)))
  assert.deepEqual(h.saves[0][2].filter(row => row.employeeId === 6).map(row => [row.presentDays, row.payableDays, row.lopDays]), [[20, 24, 6]])
  assert.equal(h.table().rows.length, 40)
  assert.equal(h.previews.length, 0)
})

test('monthly fill review selects every eligible row by default and applies only the checked employees', async () => {
  const entries = [1, 2, 3, 4, 5].map(id => monthlyRow(id))
  const h = monthly(entries.map(row => monthlyMeta(row.employeeId, row.employeeId === 4 ? { lockedPayRunId: 11 } : {})))
  await h.load(entries)
  matchingMonthlyRows(h, row => row.employeeId < 5)
  setFillDays(h, '25.5')
  fillControl(h, 'payable').onClick(); h.render()

  const review = () => h.one(p => p.columns && p.rowSelection)
  const selectAll = () => {
    const heading = review().rowSelection.columnTitle
    return (heading.props['aria-label'] ? heading : heading.props.children).props
  }
  const checked = () => review().rowSelection.selectedRowKeys.map(Number)
  const reviewedDays = (id, field) => {
    const table = review()
    const column = table.columns.find(c => c.key === field)
    const employee = table.rows.find(row => row.employeeId === id)
    return text(column.render(employee)).trim()
  }
  assert.deepEqual(review().rows.map(row => row.employeeId), [1, 2, 3])
  assert.deepEqual(checked(), [1, 2, 3])
  assert.equal(selectAll()['aria-label'], 'Select all reviewed employees')
  assert.equal(selectAll().checked, true)
  assert.match(reviewedDays(2, 'payableDays'), /30\s*→\s*25\.5/)
  assert.match(reviewedDays(2, 'lopDays'), /0\s*→\s*4\.5/)
  assert.match(text(applyMonthlyReview(h).children), /Apply attendance\s*\(\s*3\s*\)/)

  selectAll().onChange({ target: { checked: false } }); h.render()
  assert.deepEqual(checked(), [])
  assert.equal(applyMonthlyReview(h).disabled, true)
  applyMonthlyReview(h).onClick(); await flush(h)
  assert.equal(h.saves.length, 0)

  // The shared table can report selection from a filtered view, while the
  // review header still acts on the full eligible draft.
  review().rowSelection.onChange(['2'], [review().rows[1]], { type: 'single' }); h.render()
  assert.equal(selectAll().indeterminate, true)
  selectAll().onChange({ target: { checked: true } }); h.render()
  assert.deepEqual(checked(), [1, 2, 3])
  review().rowSelection.onChange(['1', '3'], [review().rows[0], review().rows[2]], { type: 'single' }); h.render()
  assert.equal(reviewedDays(2, 'payableDays'), '30')
  assert.equal(reviewedDays(2, 'lopDays'), '0')
  assert.match(reviewedDays(1, 'payableDays'), /30\s*→\s*25\.5/)
  assert.match(h.text(), /2\s+of\s+4\s+matching employees will be updated/)
  assert.match(text(applyMonthlyReview(h).children), /Apply attendance\s*\(\s*2\s*\)/)
  applyMonthlyReview(h).onClick(); await flush(h)

  assert.equal(h.saves.length, 1)
  assert.deepEqual(h.saves[0][2].map(row => [row.employeeId, row.payableDays]), [[1, 25.5], [3, 25.5]])
  assert.deepEqual(h.table().rows.map(row => [row.employeeId, row.payableDays]), [[1, 25.5], [2, 30], [3, 25.5], [4, 30], [5, 30]])
})

test('Present fill copies to blank or linked Payable and preserves reviewed differences and joining override', async () => {
  const attendance = [monthlyRow(1, { presentDays: 18, payableDays: 25 }), monthlyRow(2, { workingDays: 0, presentDays: null, payableDays: 0 }), monthlyRow(3)]
  const h = monthly(attendance.map(row => monthlyMeta(row.employeeId)))
  await h.load(attendance)
  h.one((p, node) => node.type === 'Checkbox' && typeof p.onChange === 'function').onChange({ target: { checked: true } }); h.render()
  await h.load(attendance)
  assert.deepEqual(h.loads.at(-1).args, [7, '2026-09', 0, true, true])
  matchingMonthlyRows(h)
  setFillDays(h, '0')
  fillControl(h, 'present').onClick(); h.render()
  assert.match(h.text(), /Joining-date override is enabled/)
  applyMonthlyReview(h).onClick(); await flush(h)
  assert.equal(h.saves.length, 1)
  assert.deepEqual(h.saves[0][2].map(row => [row.employeeId, row.presentDays, row.payableDays]), [[1, 0, 25], [2, 0, 0], [3, 0, 0]])
  assert.deepEqual(h.saves[0][3], { allowBeforeJoiningDate: true })
})

test('empty matching scopes and stale bulk reviews cannot write attendance', async () => {
  const h = monthly(); await h.load()
  matchingMonthlyRows(h, () => false)
  const tools = h.one(p => p.menu?.items)
  assert.ok(tools.disabled || tools.menu.items.find(item => item.key === 'fill').disabled)
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false)
  matchingMonthlyRows(h)
  setFillDays(h, '15')
  fillControl(h, 'payable').onClick(); h.render()
  const applyPreviousMonth = applyMonthlyReview(h).onClick
  h.render({ reviewMonth: '2026-10' })
  await h.load([monthlyRow(1, { month: '2026-10' })])
  applyPreviousMonth(); await flush(h)
  assert.equal(h.saves.length, 0)
})

test('Payable cell blur calculates missing Present and saves the entered Payable unchanged', async () => {
  const h = monthly(undefined, { props: { reviewMonth: '2026-08' } })
  assert.deepEqual(h.loads[0].args, [7, '2026-08', 0, false, true])
  await h.load([monthlyRow(1, { month: '2026-08', workingDays: 0, presentDays: null, payableDays: 0,
    presentCalculation: { paidNonWorkDays: 9, weeklyOffDays: 8, holidayDays: 1, paidLeaveDays: 0 } })])
  editMonthlyDay(h, 1, 'payableDays', '28')
  assert.equal(h.saves.length, 0)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[19, 28, 3]])
  assert.match(h.cellText(1, 'presentDays'), /Auto-calculated/)
  editMonthlyDay(h, 1, 'payableDays', '29'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.deepEqual(h.saves[1][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[20, 29, 2]])
  editMonthlyDay(h, 1, 'presentDays', '21'); blurMonthlyDay(h, 1, 'presentDays'); await flush(h)
  assert.deepEqual(h.saves[2][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[21, 29, 2]])
  assert.doesNotMatch(h.cellText(1, 'presentDays'), /Auto-calculated/)
})

test('editing monthly Present fills Payable including zero and clearing, with LOP derived on blur', async () => {
  const h = monthly(); await h.load()
  h.day(1, 'presentDays').props.onChange({ target: { value: '19.5' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '19.5')
  assert.equal(h.one(p => p['data-testid'] === 'monthly-attendance-review'), undefined)
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false); assert.equal(h.saves.length, 0)
  h.day(1, 'presentDays').props.onBlur(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[19.5, 19.5, 10.5]])
  h.day(1, 'presentDays').props.onChange({ target: { value: '0' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '0')
  h.day(1, 'presentDays').props.onChange({ target: { value: '' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '')
})

test('saved paid leave or weekly-off totals stay intact and Payable can be explicitly adjusted after entering Present', async () => {
  const h = monthly(); await h.load([monthlyRow(1, { presentDays: 25, payableDays: 30 })])
  assert.equal(h.day(1, 'presentDays').props.value, '25'); assert.equal(h.day(1, 'payableDays').props.value, '30')
  h.day(1, 'payableDays').props.onBlur(); await flush(h)
  assert.equal(h.saves.length, 0)
  h.day(1, 'presentDays').props.onChange({ target: { value: '19' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '30')
  h.day(1, 'payableDays').props.onChange({ target: { value: '23' } }); h.render()
  h.day(1, 'payableDays').props.onBlur(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[19, 23, 7]])
})

test('old source days never become current monthly inputs when saved monthly attendance is missing', async () => {
  const h = monthly([row(1, { nativePart: false, presentDays: 31, payableDays: 31, payrollDays: 31 })]); await h.load([monthlyRow(1, { workingDays: 0, presentDays: null, payableDays: 0 })])
  assert.equal(h.day(1, 'workingDays').props.placeholder, '30')
  assert.equal(h.day(1, 'presentDays').props.value, '')
  assert.equal(h.day(1, 'payableDays').props.value, '')
  assert.equal(h.table().columns.find(c => c.key === 'status').value(h.table().rows[0]), 'Pending days')
  assert.equal(h.table().rows[0].workingDays, 0); assert.equal(h.saves.length, 0)
  h.day(1, 'payableDays').props.onBlur(); await flush(h); assert.equal(h.saves.length, 0)
})

test('monthly unknown presence stays blank, missing inputs cannot become zero and saved payroll locks are retained', async () => {
  const h = monthly(); await h.load([monthlyRow(1, { workingDays: 0, presentDays: null, payableDays: 0 })])
  assert.equal(h.day(1, 'presentDays').props.value, '')
  assert.equal(h.day(1, 'payableDays').props.value, '')
  h.day(1, 'payableDays').props.onChange({ target: { value: '0' } }); h.render()
  h.day(1, 'payableDays').props.onBlur(); h.render()
  assert.match(h.cellText(1, 'presentDays'), /verified Present days/); assert.equal(h.saves.length, 0)
  h.day(1, 'payableDays').props.onChange({ target: { value: '' } }); h.render()
  h.day(1, 'payableDays').props.onBlur(); h.render()
  assert.equal(h.status(1), 'Pending days'); assert.equal(h.saves.length, 0)
  const locked = monthly([row(1, { nativePart: false, lockedPayRunId: 81 })]); await locked.load()
  assert.equal(locked.day(1, 'presentDays').props.disabled, true)
  locked.day(1, 'presentDays').props.onChange({ target: { value: '1' } }); locked.render()
  locked.day(1, 'presentDays').props.onBlur(); locked.render()
  assert.equal(locked.saves.length, 0); assert.equal(locked.day(1, 'presentDays').props.value, '30')
})

test('monthly view shows saved location totals read-only and rejects edits or upload that would replace their allocations', async () => {
  const h = monthly(); await h.load([monthlyRow(1, { sourceType: 'ManualLocation', presentDays: 19, payableDays: 21, lopDays: 9 })])
  assert.equal(h.day(1, 'presentDays').props.value, '19')
  assert.equal(h.day(1, 'presentDays').props.disabled, true)
  assert.equal(h.table().columns.find(c => c.key === 'status').value(h.table().rows[0]), 'Edit dates in Location calendar')
  h.day(1, 'presentDays').props.onChange({ target: { value: '30' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); h.render()
  assert.match(h.status(1), /Edit dates in Location calendar/); assert.equal(h.day(1, 'presentDays').props.value, '19')
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false)
  const upload = monthly(); await upload.load([monthlyRow(1, { sourceType: 'ManualLocation' })])
  const sheet = { name: 'Attendance', headers: ['EmployeeCode', 'WorkingDays', 'PresentDays', 'PayableDays', 'LopDays'], rows: [['EMP1', '30', '30', '30', '0']] }
  await assert.rejects(openWorkbook(upload).onUpload({ sheets: [sheet] }), /Edit (?:its )?dates in Location calendar/); await flush(upload)
  assert.equal(upload.one(p => p.title === 'Review monthly attendance').open, false)
  assert.equal(h.saves.length + upload.saves.length, 0)
  const locked = monthly([row(1, { lockedPayRunId: 81 })]); await locked.load([monthlyRow(1, { sourceType: 'ManualLocation' })])
  assert.equal(locked.table().columns.find(c => c.key === 'status').value(locked.table().rows[0]), 'Saved payroll #81')
})

test('monthly uploads report busy during parsing, dirty through review, and unlock the Views control after closing', async () => {
  const pending = deferred(), states = [], controls = jsx.jsx('div', { role: 'tablist', children: 'Views' })
  const h = monthly(undefined, { props: { viewControls: controls, onOpenLocationGrid() {}, onViewStateChange: state => states.push(state) }, parse: () => pending.promise })
  await h.load()
  assert.deepEqual(states.at(-1), { dirty: false, busy: false })
  assert.ok(h.one(p => p.role === 'tablist'))
  assert.equal(h.one(p => p.children === 'Location-wise attendance'), undefined)
  const uploading = openWorkbook(h).onUpload({}); h.render()
  assert.deepEqual(states.at(-1), { dirty: false, busy: true })
  pending.resolve([{ name: 'Attendance', headers: ['EmployeeCode', 'WorkingDays', 'PresentDays', 'PayableDays', 'LopDays'], rows: [['EMP1', '30', '19', '19', '11']] }]); await uploading; await flush(h)
  assert.deepEqual(states.at(-1), { dirty: true, busy: false })
  h.one(p => p.title === 'Review monthly attendance').onClose(); h.render()
  assert.deepEqual(states.at(-1), { dirty: false, busy: false })
  assert.equal(h.saves.length, 0)
})

test('monthly scope changes ignore stale reads, save results and notifications without widening an empty roster', async () => {
  const pending = deferred(), h = monthly(undefined, { save: () => pending.promise }); await h.load()
  h.day(1, 'presentDays').props.onChange({ target: { value: '19' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); h.render()
  h.render({ clientId: 8, metadata: [] }); await flush(h)
  h.loads.at(-1).resolve({ ok: true, data: [monthlyRow(999)] }); await flush(h)
  pending.resolve({ ok: true, data: [monthlyRow(1)] }); await flush(h)
  assert.deepEqual(h.table().rows, []); assert.deepEqual(h.messages, [])
  assert.equal(h.one(p => p['data-testid'] === 'monthly-attendance-review'), undefined)
  const stale = monthly(); stale.render({ reviewMonth: '2026-10' }); await flush(stale)
  stale.loads.at(-1).resolve({ ok: true, data: [monthlyRow(1, { month: '2026-10' })] }); await flush(stale)
  stale.loads[0].reject(Error('old month failed')); await flush(stale)
  assert.equal(stale.table().rows[0].month, '2026-10'); assert.doesNotMatch(stale.text(), /old month failed/)
})

test('populated download keeps calculated Present and leaves unchanged locked employees out of an upload', async () => {
  const h = monthly([monthlyMeta(1), monthlyMeta(2, { lockedPayRunId: 81 })])
  await h.load([monthlyRow(1, { presentDays: 26, remarks: '[Calculated Present] Monthly attendance.',
    presentCalculation: { paidNonWorkDays: 4, weeklyOffDays: 4, holidayDays: 0, paidLeaveDays: 0 } }), monthlyRow(2)])
  const workbook = openWorkbook(h)
  await workbook.onDownload(true)
  const data = cells(h.downloads[0][1][0])
  assert.equal(data.rows[0][data.headers.indexOf('PresentDays')], '26')
  const paid = data.headers.indexOf('PayableDays')
  data.rows[0][paid] = '28'
  data.rows[1][paid] = '29'
  await assert.rejects(workbook.onUpload({ sheets: [data] }), /locked by saved payroll/)
  data.rows[1][paid] = '30'
  await workbook.onUpload({ sheets: [data] }); await flush(h)
  assert.equal(h.saves.length, 0)
  applyMonthlyReview(h).onClick(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(r => [r.employeeId, r.presentDays, r.payableDays]), [[1, 24, 28]])
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [1, 2])
})

test('monthly template upload reuses the scoped monthly importer and requires review before saving', async () => {
  const h = monthly(); await h.load()
  const workbook = openWorkbook(h)
  await workbook.onDownload(true)
  const data = cells(h.downloads[0][1][0]); data.rows[0][data.headers.indexOf('PresentDays')] = '0'; data.rows[0][data.headers.indexOf('PayableDays')] = '0'
  assert.equal(data.rows[0][data.headers.indexOf('WorkLocation')], 'Synthetic HQ')
  assert.equal(data.rows[0][data.headers.indexOf('WorkLocationId')], '10')
  assert.equal(data.rows[0][data.headers.indexOf('State')], 'Delhi')
  assert.equal(data.headers.includes('LopDays'), false)
  await workbook.onUpload({ sheets: [data] }); await flush(h)
  assert.equal(h.saves.length, 0); assert.equal(h.one(p => p.title === 'Review monthly attendance').open, true)
  h.one(p => p['data-testid'] === 'monthly-attendance-apply').onClick(); await flush(h)
  assert.equal(h.saves[0][2][0].presentDays, 0); assert.equal(h.saves[0][2][0].lopDays, 30)
})

test('the payroll popup opens the existing upload for its pending employees and reviews before applying', async () => {
  const h = monthly([monthlyMeta(1)], { props: { embeddedAction: 'upload' } })
  assert.equal(h.one((_, node) => node.type === 'AttendanceBulkWorkbookModal'), undefined)
  h.loads.at(-1).resolve({ ok: true, data: [monthlyRow(1), monthlyRow(2)] })
  await flush(h)
  const uploader = h.one((_, node) => node.type === 'AttendanceBulkWorkbookModal')
  assert.equal(uploader.month, '2026-09')
  await uploader.onDownload(true)
  const data = cells(h.downloads[0][1][0])
  assert.equal(data.rows.length, 1)
  assert.equal(data.rows[0][data.headers.indexOf('EmployeeCode')], 'EMP1')
  const reviewRow = [...data.rows[0]]
  reviewRow[data.headers.indexOf('PresentDays')] = '27'
  reviewRow[data.headers.indexOf('PayableDays')] = '27'
  await uploader.onUpload({ sheets: [{ ...data, rows: [reviewRow] }] }); await flush(h)
  assert.equal(h.saves.length, 0)
  h.one(p => p['data-testid'] === 'monthly-attendance-apply').onClick(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.employeeId, row.payableDays]), [[1, 27]])
})

test('payroll divisor uses the policy by default and stored day precision is validated on blur; fetch failures can refresh', async () => {
  const h = monthly(); await h.load()
  assert.equal(h.day(1, 'workingDays').props.placeholder, '30')
  assert.equal(h.day(1, 'workingDays').props.disabled, false)
  assert.equal(h.day(1, 'workingDays').props.value, '30')
  h.day(1, 'presentDays').props.onChange({ target: { value: '19.125' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); h.render()
  assert.match(h.cellText(1, 'presentDays'), /two decimals/); assert.equal(h.saves.length, 0)
  const retry = monthly(); retry.loads[0].reject(Error('temporary failure')); await flush(retry)
  retry.one(p => p.children === 'Retry attendance').onClick(); await flush(retry)
  await retry.load(); assert.equal(retry.table().rows.length, 1); assert.doesNotMatch(retry.text(), /temporary failure/)
})

test('August adopts 31 days for display, cell save and upload without replacing the saved paid difference', async () => {
  const h = monthly(undefined, { props: { reviewMonth: '2026-08' } })
  await h.load([monthlyRow(1, { month: '2026-08', workingDays: 30, presentDays: 24, payableDays: 29 })])
  assert.equal(h.day(1, 'workingDays').props.placeholder, '31')
  assert.equal(h.day(1, 'payableDays').props.value, '29')
  assert.equal(h.saves.length, 0)
  h.day(1, 'presentDays').props.onChange({ target: { value: '25' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.workingDays, row.presentDays, row.payableDays, row.lopDays]), [[31, 25, 29, 2]])
  const sheet = { name: 'Attendance', headers: ['EmployeeCode', 'WorkingDays', 'PresentDays', 'PayableDays'], rows: [['EMP1', '30', '25', '29']] }
  matchingMonthlyRows(h)
  await openWorkbook(h).onUpload({ sheets: [sheet] }); await flush(h)
  h.one(p => p['data-testid'] === 'monthly-attendance-apply').onClick(); await flush(h)
  assert.deepEqual(h.saves[1][2].map(row => [row.workingDays, row.presentDays, row.payableDays, row.lopDays]), [[31, 25, 29, 2]])
})

test('February flags out-of-range saved attendance and does not alter protected divisors', async () => {
  const h = monthly(undefined, { props: { reviewMonth: '2026-02' } })
  await h.load([monthlyRow(1, { month: '2026-02', workingDays: 30, presentDays: 29, payableDays: 30 })])
  assert.equal(h.day(1, 'workingDays').props.placeholder, '28')
  assert.equal(h.day(1, 'presentDays').props.value, '29')
  assert.equal(h.status(1), 'Review days')
  assert.equal(h.saves.length, 0)
  const protectedMonth = monthly(undefined, { props: { reviewMonth: '2026-02' } })
  await protectedMonth.load([monthlyRow(1, { month: '2026-02', workingDays: 30, sourceType: 'ExcelPayableOverride' })])
  assert.equal(protectedMonth.day(1, 'workingDays').props.placeholder, '30')
  assert.equal(protectedMonth.day(1, 'workingDays').props.disabled, true)
  assert.equal(protectedMonth.day(1, 'payableDays').props.disabled, true)
  assert.match(protectedMonth.status(1), /reviewed source/)
})

test('a monthly Payroll Days edit saves only the employee divisor and clearing restores the policy value', async () => {
  const h = monthly()
  await h.load([monthlyRow(1, { presentDays: 27, payableDays: 25.5, policyPayrollDays: 30, attendanceCycleDays: 30 })])
  editMonthlyDay(h, 1, 'workingDays', '26.5'); blurMonthlyDay(h, 1, 'workingDays'); await flush(h)
  assert.equal(h.saves.length, 0)
  assert.match(h.cellText(1, 'workingDays'), /whole number/)
  editMonthlyDay(h, 1, 'workingDays', '26'); blurMonthlyDay(h, 1, 'workingDays'); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.payrollDaysOverride, row.workingDays, row.presentDays, row.payableDays, row.lopDays]), [[26, 26, 27, 25.5, 0.5]])
  editMonthlyDay(h, 1, 'workingDays', ''); blurMonthlyDay(h, 1, 'workingDays'); await flush(h)
  assert.deepEqual(h.saves[1][2].map(row => [row.usePolicyPayrollDays, row.payrollDaysOverride, row.workingDays, row.presentDays, row.payableDays]), [[true, null, 30, 27, 25.5]])
})

test('monthly uploads cannot apply rows outside the cohort or overwrite edits made while parsing', async () => {
  const pending = deferred(), h = monthly(undefined, { parse: () => pending.promise }); await h.load()
  const workbook = openWorkbook(h)
  await workbook.onDownload(true)
  const data = cells(h.downloads[0][1][0])
  const uploading = workbook.onUpload({})
  h.day(1, 'presentDays').props.onChange({ target: { value: '19' } }); h.render()
  pending.resolve([data]); await uploading; await flush(h)
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false)
  const outside = monthly(); await outside.load()
  const foreign = [...data.rows[0]].map((cell, i) => i === data.headers.indexOf('EmployeeCode') ? 'OTHER-EMPLOYEE' : cell)
  await assert.rejects(openWorkbook(outside).onUpload({ sheets: [{ headers: data.headers, rows: [foreign] }] }), /outside the selected policy/)
  assert.equal(outside.saves.length, 0)
})

test('monthly State uses the actual client/location master and keeps blank or missing master states blank', async () => {
  const locations = [{ id: 10, clientId: 7, name: 'Same name', state: 'Delhi' }, { id: 10, clientId: 8, name: 'Same name', state: 'Foreign state' }, { id: 20, clientId: 7, name: 'Same name', state: '' }]
  const before = JSON.stringify(locations)
  const h = monthly([row(1), row(2, { workLocationId: 20 }), row(3, { workLocationId: 30 })], { locations })
  await h.load([monthlyRow(1), monthlyRow(2, { workLocationId: 20 }), monthlyRow(3, { workLocationId: 30 })])
  await openWorkbook(h).onDownload(true)
  const data = cells(h.downloads[0][1][0]), state = data.headers.indexOf('State')
  assert.equal(state, data.headers.indexOf('WorkLocation') + 1)
  assert.deepEqual(data.rows.map(row => row[state]), ['Delhi', '', ''])
  assert.equal(JSON.stringify(locations), before)
  assert.equal(h.saves.length, 0)
})

test('monthly State export does not silently download after failed master read or changed client scope', async () => {
  const h = monthly(undefined, { locationRead: async () => ({ ok: false, error: 'Synthetic master read failed' }) }); await h.load()
  await assert.rejects(openWorkbook(h).onDownload(true), /master read failed/); h.render()
  assert.equal(h.downloads.length, 0)
  const pending = deferred(), stale = monthly(undefined, { locationRead: () => pending.promise }); await stale.load()
  const download = openWorkbook(stale).onDownload(true)
  stale.render({ clientId: 8 })
  pending.resolve({ ok: true, data: [{ id: 10, clientId: 7, state: 'Delhi' }] }); await download
  assert.equal(stale.downloads.length, 0)
})

const editMonthlyDay = (h, id, field, value) => { h.day(id, field).props.onChange({ target: { value } }); h.render() }
const blurMonthlyDay = (h, id, field) => { h.day(id, field).props.onBlur(); h.render() }

const netPaySession = { user: { ...auth.user, isActive: true } }
const simulatedNet = (payable, net) => ({ ok: true, data: { mode: 'Employee', clientId: 7, employeeId: 1, payPeriod: '2026-09', complete: true, net, lines: [],
  inputs: [{ name: 'PAYROLL_DAYS', value: 30 }, { name: 'PRESENT_DAYS', value: 30 }, { name: 'PAYABLE_DAYS', value: payable }] } })

test('approved hours show only the Extra Duty formula amount under the input and keep the same Net Pay preview', async () => {
  const h = monthly(undefined, { session: netPaySession, saveOvertime: async (clientId, month, { employeeId, hours }) =>
    ({ ok: true, data: { clientId, month, hours: { [employeeId]: hours } } }) })
  await h.load([monthlyRow(1, { overtimeEnabled: true, overtimeShiftHours: 8 })])
  const field = 'approvedOvertimeHours'
  const edit = value => editMonthlyDay(h, 1, field, value)
  const blur = async value => { await h.day(1, field).props.onBlur({ currentTarget: { value } }); await flush(h) }
  edit('2.5')
  assert.equal(h.previews.length, 0)
  await blur('2.5')
  assert.equal(h.previews.length, 1)
  const result = simulatedNet(30, 20850)
  result.data.inputs.push({ name: 'OT_HOURS', value: 2.5 }, { name: 'SHIFT_HOURS', value: 8 })
  result.data.lines = [
    { code: 'EXTRA_DUTY', category: 'Earning', formula: '', earned: 500 },
    { code: 'OTHER_OT', category: 'Earning', formula: 'OT_HOURS * 40', earned: 100 },
    { code: 'EXTRA_DUTY', category: 'Earning', formula: 'OT_HOURS * 100', earned: 250 },
  ]
  h.previews[0].resolve(result); await flush(h)
  const hint = h.cell(1, field).props.children[1]
  assert.equal(hint.props.className, 'attendance-ot-amount')
  assert.match(text(hint), /Extra Duty\s+₹\s*250\.00/)
  assert.match(h.cellText(1, 'netPay'), /20,850\.00/)
  edit('')
  assert.doesNotMatch(h.cellText(1, field), /₹/)
  assert.doesNotMatch(h.cellText(1, 'netPay'), /20,850/)
  await blur('')
  h.previews[1].resolve(simulatedNet(30, 20500)); await flush(h)
  assert.doesNotMatch(h.cellText(1, field), /₹/)
  assert.match(h.cellText(1, 'netPay'), /20,500\.00/)
})

test('Net Pay previews the confirmed blur save, ignores older edits and displays a genuine zero', async () => {
  const save = deferred()
  const h = monthly(undefined, { session: netPaySession, save: (...args) => args[2][0].payableDays === 23 ? save.promise : Promise.resolve({ ok: true, data: args[2] }) })
  await h.load()
  assert.deepEqual(h.table().columns.slice(-2).map(column => column.label), ['Status', 'Net Pay'])
  assert.equal(h.previews.length, 0)
  editMonthlyDay(h, 1, 'payableDays', '2')
  editMonthlyDay(h, 1, 'payableDays', '23')
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.previews.length, 0)
  save.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  const first = h.previews[0]
  assert.deepEqual(first.args.slice(0, 3), [7, 1, '2026-09'])
  assert.match(h.cellText(1, 'netPay'), /Calculating/)
  editMonthlyDay(h, 1, 'payableDays', '24')
  assert.equal(first.args[3].aborted, true)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  first.resolve(simulatedNet(23, 12678)); await flush(h)
  assert.match(h.cellText(1, 'netPay'), /Calculating/)
  h.previews[1].resolve(simulatedNet(24, 0)); await flush(h)
  assert.equal(h.cell(1, 'netPay').props.className, 'monthly-attendance-net-pay')
  assert.match(h.cellText(1, 'netPay'), /₹\s*0\.00/)
  assert.equal(h.status(1), 'Saved')
})

test('Net Pay rejects mismatched payroll attendance without affecting the save, and supports a calculation-only retry', async () => {
  const h = monthly(undefined, { session: netPaySession }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  h.previews[0].resolve(simulatedNet(22, 17250)); await flush(h)
  assert.equal(h.status(1), 'Saved')
  assert.match(h.cell(1, 'netPay').props.title, /different attendance totals/)
  h.cell(1, 'netPay').props.children.props.onClick(); await flush(h)
  assert.equal(h.saves.length, 1)
  assert.equal(h.previews.length, 2)
  h.render({ reviewMonth: '2026-10' }); await flush(h)
  assert.equal(h.previews[1].args[3].aborted, true)
})

test('an Employee Master PF change invalidates Attendance Net Pay without changing attendance', async () => {
  const h = monthly(undefined, { session: netPaySession }); await h.load()
  h.cell(1, 'netPay').props.children.props.onClick(); await flush(h)
  h.previews[0].resolve(simulatedNet(30, 27000)); await flush(h)
  assert.match(h.cellText(1, 'netPay'), /27,000/)
  h.refreshPf(); await flush(h)
  assert.match(h.cellText(1, 'netPay'), /Preview/)
  h.cell(1, 'netPay').props.children.props.onClick(); await flush(h)
  h.previews[1].resolve(simulatedNet(30, 30000)); await flush(h)
  assert.match(h.cellText(1, 'netPay'), /30,000/)
  assert.equal(h.saves.length, 0)
})

test('attendance-only users save monthly inputs without the Net Pay column or a simulation request', async () => {
  const session = { user: { ...netPaySession.user, permissions: ['attendance.manage'] } }
  const h = monthly(undefined, { session }); await h.load()
  assert.equal(h.table().columns.some(column => column.key === 'netPay'), false)
  editMonthlyDay(h, 1, 'presentDays', '23'); blurMonthlyDay(h, 1, 'presentDays'); await flush(h)
  assert.equal(h.status(1), 'Saved')
  assert.equal(h.previews.length, 0)
})

test('typing 2 then 23 stays local until blur and repeated unchanged blur never posts twice', async () => {
  const h = monthly(); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '2'); assert.equal(h.saves.length, 0)
  editMonthlyDay(h, 1, 'payableDays', '23'); assert.equal(h.saves.length, 0)
  assert.equal(h.status(1), 'Unsaved changes')
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0][2][0].payableDays, 23)
  assert.deepEqual(h.saves[0][3], { background: true, allowBeforeJoiningDate: false })
  assert.equal(h.status(1), 'Saved'); assert.equal(h.loads.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h); assert.equal(h.saves.length, 1)
})

test('invalid or blank cells remain editable with an inline error and post only after correction', async () => {
  const h = monthly(); await h.load()
  for (const invalid of ['-1', '31', '19.125', 'Infinity', 'letters', '']) {
    editMonthlyDay(h, 1, 'payableDays', invalid); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
    assert.equal(h.saves.length, 0); assert.equal(h.day(1, 'payableDays').props['aria-invalid'], true)
    assert.equal(h.day(1, 'payableDays').props.value, invalid); assert.equal(h.day(1, 'payableDays').props.disabled, false)
  }
  editMonthlyDay(h, 1, 'payableDays', '20.5'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.saves.length, 1); assert.equal(h.table().rows[0].lopDays, 9.5)
  assert.equal(h.day(1, 'payableDays').props['aria-invalid'], false)
})

test('failed auto-save keeps the typed days and retries only after the user leaves the cell again', async () => {
  let attempts = 0
  const h = monthly(undefined, { save: (...args) => Promise.resolve(++attempts === 1 ? { ok: false, error: 'Synthetic save unavailable' } : { ok: true, data: args[2] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.status(1), 'Not saved'); assert.match(h.cellText(1, 'payableDays'), /save unavailable/)
  assert.equal(h.day(1, 'payableDays').props.value, '23'); assert.equal(h.saves.length, 1)
  await flush(h); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.status(1), 'Saved'); assert.equal(h.saves.length, 2)
})

test('an unconfirmed save response never marks different persisted days as Saved', async () => {
  const h = monthly(undefined, { save: () => Promise.resolve({ ok: true, data: [monthlyRow(1, { payableDays: 22 })] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.status(1), 'Not saved'); assert.equal(h.day(1, 'payableDays').props.value, '23')
  assert.equal(h.table().rows[0].payableDays, 30); assert.match(h.cellText(1, 'payableDays'), /did not confirm/)
})

test('a slow response never overwrites newer typing or saves it before its own blur', async () => {
  const first = deferred()
  const h = monthly(undefined, { save: (...args) => args[2][0].payableDays === 23 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  assert.equal(h.day(1, 'payableDays').props.disabled, false)
  editMonthlyDay(h, 1, 'payableDays', '2'); editMonthlyDay(h, 1, 'payableDays', '24')
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.day(1, 'payableDays').props.value, '24'); assert.equal(h.saves.length, 1)
  assert.equal(h.table().rows[0].payableDays, 23); assert.equal(h.status(1), 'Unsaved changes')
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.saves.length, 2); assert.equal(h.table().rows[0].payableDays, 24); assert.equal(h.status(1), 'Saved')
})

test('quick repeated edits serialize writes and discard queued values superseded while focused', async () => {
  const first = deferred(), second = deferred()
  const h = monthly(undefined, { save: () => h.saves.length === 1 ? first.promise : second.promise }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '24'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '25'); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); assert.equal(h.saves.length, 1)
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.deepEqual(h.saves.map(call => call[2][0].payableDays), [23, 25])
  assert.equal(h.day(1, 'payableDays').props.value, '25')
  second.resolve({ ok: true, data: h.saves[1][2] }); await flush(h)
  assert.equal(h.status(1), 'Saved'); assert.equal(h.table().rows[0].payableDays, 25)
})

test('returning to the original days while a different value is saving queues the intended correction', async () => {
  const first = deferred()
  const h = monthly(undefined, { save: (...args) => args[2][0].payableDays === 23 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '30'); blurMonthlyDay(h, 1, 'payableDays')
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.deepEqual(h.saves.map(call => call[2][0].payableDays), [23, 30])
  assert.equal(h.table().rows[0].payableDays, 30); assert.equal(h.status(1), 'Saved')
})

test('per-cell save applies only its employee even when the server returns the whole client cohort', async () => {
  const first = deferred(), h = monthly([monthlyMeta(1), monthlyMeta(2)], { save: (...args) => args[2][0].employeeId === 1 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) })
  await h.load([monthlyRow(1), monthlyRow(2)])
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '17')
  first.resolve({ ok: true, data: [h.saves[0][2][0], monthlyRow(2, { payableDays: 0 }), monthlyRow(999)] }); await flush(h)
  assert.equal(h.day(2, 'payableDays').props.value, '17'); assert.equal(h.table().rows[1].payableDays, 30)
  assert.deepEqual(h.table().rows.map(row => row.employeeId), [1, 2]); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 2, 'payableDays'); await flush(h)
  assert.deepEqual(h.saves.map(call => call[2].map(row => row.employeeId)), [[1], [2]])
  assert.equal(h.table().rows[1].payableDays, 17)
})

test('changing client cancels queued cell writes and ignores the prior in-flight response', async () => {
  const first = deferred(), h = monthly([monthlyMeta(1), monthlyMeta(2)], { save: () => first.promise })
  await h.load([monthlyRow(1), monthlyRow(2)])
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '17'); blurMonthlyDay(h, 2, 'payableDays')
  assert.equal(h.saves.length, 1)
  h.render({ clientId: 8, metadata: [] }); h.loads.at(-1).resolve({ ok: true, data: [] }); await flush(h)
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.saves.length, 1); assert.deepEqual(h.table().rows, []); assert.deepEqual(h.messages, [])
})

test('returning to the same client cannot reuse a previous visit save response or event handler', async () => {
  const first = deferred(), meta = [monthlyMeta(1)]
  const h = monthly(meta, { save: (...args) => args[2][0].payableDays === 23 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) }); await h.load()
  const staleCell = h.day(1, 'payableDays').props
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  h.render({ clientId: 8, metadata: [] }); await h.load([])
  h.render({ clientId: 7, metadata: meta }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '24')
  staleCell.onChange({ target: { value: '2' } }); staleCell.onBlur(); h.render()
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.day(1, 'payableDays').props.value, '24'); assert.equal(h.status(1), 'Unsaved changes')
  assert.equal(h.table().rows[0].payableDays, 30); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.table().rows[0].payableDays, 24); assert.equal(h.saves.length, 2)
})

test('a failed older request does not leave a newer queued correction showing an old failure', async () => {
  const first = deferred(), second = deferred(), h = monthly(undefined, { save: () => h.saves.length === 1 ? first.promise : second.promise }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '24'); blurMonthlyDay(h, 1, 'payableDays')
  first.resolve({ ok: false, error: 'Earlier save rejected' }); await flush(h)
  assert.equal(h.saves.length, 2); assert.equal(h.status(1), 'Saving…')
  assert.equal(h.day(1, 'payableDays').props['aria-invalid'], false)
  second.resolve({ ok: true, data: h.saves[1][2] }); await flush(h)
  assert.equal(h.status(1), 'Saved'); assert.equal(h.table().rows[0].payableDays, 24)
})

test('reverting an employee queued behind another employee removes the obsolete queued write', async () => {
  const first = deferred(), h = monthly([monthlyMeta(1), monthlyMeta(2)], { save: () => first.promise }); await h.load([monthlyRow(1), monthlyRow(2)])
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '17'); blurMonthlyDay(h, 2, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '30'); blurMonthlyDay(h, 2, 'payableDays')
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.saves.length, 1); assert.equal(h.table().rows[1].payableDays, 30)
})

test('Enter leaves the number input and commits the final value once', async () => {
  const h = monthly(); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23')
  let prevented = 0, blurred = 0
  h.day(1, 'payableDays').props.onKeyDown({ key: 'Enter', preventDefault() { prevented++ }, currentTarget: { blur() { blurred++; h.day(1, 'payableDays').props.onBlur() } } })
  await flush(h)
  assert.equal(prevented, 1); assert.equal(blurred, 1); assert.equal(h.saves.length, 1); assert.equal(h.saves[0][2][0].payableDays, 23)
})

test('background attendance transport uses the existing endpoint without a page loader or toast', async () => {
  const calls = [], service = {}
  new Function('exports', 'require', compile('../src/services/leaveAttendanceService.ts'))(service, name => {
    assert.equal(name, './apiClient')
    return { postJson: (...args) => { calls.push(args); return Promise.resolve({ ok: true, data: args[1].rows }) } }
  })
  await service.saveMonthlyAttendance(7, '2026-09', [monthlyRow(1)], { background: true })
  await service.saveMonthlyAttendance(7, '2026-09', [monthlyRow(1)])
  assert.equal(calls[0][0], '/api/leave-attendance/attendance/monthly')
  assert.equal(calls[0][3].loader, false); assert.equal(calls[0][3].toast, false)
  assert.equal(calls[1][3].loader, undefined); assert.equal(calls[1][3].toast, undefined)
})
