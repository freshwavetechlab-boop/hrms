import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const compile = file => ts.transpileModule(source(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const all = (node, predicate) => Array.isArray(node) ? node.flatMap(child => all(child, predicate)) : node?.props ? [...(predicate(node) ? [node] : []), ...all(node.props.children, predicate)] : []
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' ? node : node?.props ? text(node.props.children) : ''
function load(file) {
  const exports = {}
  new Function('exports', 'require', compile(file))(exports, name => {
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'react') return { createContext: value => ({ Provider: 'Provider', value }), useContext: context => context.value, useEffect() {}, useState: value => [value, () => {}], useRef: current => ({ current }) }
    if (name === './layout/AppPageHeader') return { PageHeaderPortal: 'PageHeaderPortal' }
    return new Proxy({}, { get: (_, key) => String(key) })
  })
  return exports
}

test('only Attendance Review adds a title-row navigation slot and retains one heading and the right client slot', () => {
  const Header = load('components/layout/AppPageHeader.tsx').default
  for (const workspace of ['attendance-review', 'employees', 'recruitment', undefined]) {
    const tree = Header({ workspace, title: 'Attendance Review', description: '', breadcrumbs: [], icon: null })
    assert.equal(all(tree, node => node.type === 'h1').length, 1)
    assert.equal(all(tree, node => node.props.id === 'attendance-review-navigation-controls').length, workspace === 'attendance-review' ? 1 : 0)
    if (workspace) assert.equal(all(tree, node => node.props.id === `${workspace}-client-controls`).length, 1)
    if (workspace === 'attendance-review') {
      assert.equal(text(all(tree, node => node.type === 'h1')[0]), 'Attendance Review')
      assert.equal(all(tree, node => node.props.id === 'attendance-review-view-controls').length, 1)
    }
  }
})

test('the shared toolbar owns the only client target and keeps page actions separate', () => {
  const Header = load('components/layout/AppPageHeader.tsx').default
  const { TopbarClientScope } = load('components/layout/WorkspaceControls.tsx')
  const targets = node => node.props.id?.endsWith('-client-controls')
  for (const workspace of ['attendance-review', 'regular-payroll', 'dashboard', 'employees', 'recruitment', 'salary-templates', 'security', 'workflows', undefined]) {
    const header = Header({ workspace, externalClientScope: true, title: 'Title', description: '', breadcrumbs: [], icon: null })
    const scope = TopbarClientScope({ workspace, external: false })
    assert.deepEqual(all([header, scope], targets).map(n => n.props.id), [(workspace || 'workspace') + '-client-controls'])
    assert.equal(all(header, targets).length, 0)
    assert.equal(all(scope, n => n.type === 'BankOutlined').length, 1)
    assert.equal(all(scope, n => n.type === 'WorkspaceIcon' && n.props.icon === 'building').length, 1)
    assert.equal(all(header, n => n.props.id === 'regular-payroll-context-controls').length, workspace === 'regular-payroll' ? 1 : 0)
    const fixed = TopbarClientScope({ workspace, external: true, children: 'Assigned client' })
    assert.equal(all(fixed, targets).length, 0)
    assert.match(text(fixed), /Assigned client/)
  }
})

test('module name and grid icon trigger separate, mutually exclusive views', () => {
  const { ModuleLauncherButton } = load('components/layout/WorkspaceControls.tsx')
  let mode = null
  const buttons = () => all(ModuleLauncherButton({ mode, onOpen: value => { mode = value } }), n => n.type === 'button')
  const [grid, list] = buttons()
  assert.equal(text(list).trim(), 'Select module')
  assert.equal(list.props['aria-controls'], 'hrms-module-drawer')
  assert.equal(grid.props['aria-haspopup'], 'dialog')
  const expanded = () => buttons().map(b => b.props['aria-expanded'])
  assert.deepEqual(expanded(), [false, false])
  list.props.onClick()
  assert.deepEqual(expanded(), [false, true])
  grid.props.onClick()
  assert.deepEqual(expanded(), [true, false])
})

test('dashboard codes and commonly confused menu destinations have independent artwork', () => {
  const { classicDashboardIcon, dashboardIcon, menuArtwork } = load('theme/workspaceIcons.ts')
  const dashboards = ['overview', 'workforce', 'payroll', 'attendance', 'approvals', 'recruitment', 'excel-payslips']
  assert.equal(new Set(dashboards.map(dashboardIcon)).size, dashboards.length)
  assert.deepEqual(dashboards.map(classicDashboardIcon), ['dashboard', 'employees', 'payruns', 'calendar', 'role', 'job', 'payslip'])
  for (const labels of [
    ['Organization', 'Clients', 'Work Locations', 'Dropdown Masters', 'Attachments', 'Client Config Check',
      'Client Billing Configuration', 'Travel & Expense Policies', 'Payroll Setup', 'Scheduled Jobs', 'Leave & Attendance'],
    ['Adjustments', 'Pay Run', 'Regular Run', 'Off-cycle Run', 'Employee Tax Profile', 'Travel Advances', 'Pay History'],
  ]) {
    assert.equal(new Set(labels.map(name => menuArtwork(name, 'document'))).size, labels.length)
  }
})

test('workspace choice survives refresh for this user and falls back to memory without storage', () => {
  const entries = new Map()
  const storage = {
    getItem: key => entries.get(key),
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  }
  function mount(user, sessionStorage = storage) {
    const api = {}
    let windows
    const react = {
      createContext: () => ({}),
      useState: init => {
        windows = init()
        return [windows, value => { windows = value }]
      },
    }
    new Function('exports', 'require', 'sessionStorage', compile('theme/workspaceMode.ts'))(api, () => react, sessionStorage)
    const { selectMode } = api.useWorkspaceMode(user)
    return { selectMode, get windows() { return windows } }
  }
  const initial = mount(7)
  assert.equal(initial.windows, false)
  initial.selectMode(true)
  assert.equal(mount(7).windows, true)
  assert.equal(mount(8).windows, false)
  mount(7).selectMode(false)
  assert.equal(mount(7).windows, false)
  const blocked = mount(7, null)
  blocked.selectMode(true)
  assert.equal(blocked.windows, true)
})

test('navigation portals only Continue to payroll and keeps the unsaved confirmation outside the header slot', () => {
  const Nav = load('components/AttendancePayrollNavigation.tsx').default
  const props = { onNavigate() {}, month: '2026-10', workLocationId: 10, employeeIds: [1], hasUnsavedChanges: true, busy: true, canContinue: true }
  const tree = Nav({ ...props, headerSlot: 'attendance-review-navigation-controls' })
  const portal = all(tree, node => node.type === 'PageHeaderPortal')[0]
  assert.equal(portal.props.slot, 'attendance-review-navigation-controls')
  assert.equal(all(portal, node => node.props.className === 'attendance-payroll-navigation').length, 1)
  const actions = all(portal, node => node.props['data-testid']?.startsWith('attendance-'))
  assert.deepEqual(actions.map(node => node.props['data-testid']), ['attendance-next-payroll'])
  assert.equal(actions[0].props.disabled, true)
  assert.equal(all(portal, node => node.props.title === 'Leave unsaved attendance edits?').length, 0)
  assert.equal(all(tree, node => node.props.title === 'Leave unsaved attendance edits?').length, 1)
  assert.equal(all(Nav(props), node => node.type === 'PageHeaderPortal').length, 0, 'embedded calendars retain inline navigation')
})

test('all three views keep the payroll month and use a single navigation slot', () => {
  for (const file of ['ManualAttendanceManager', 'MonthlyAttendanceInputs', 'ManualLocationAttendanceGrid']) {
    const ast = ts.createSourceFile(`${file}.tsx`, source(`components/${file}.tsx`), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const nodes = []
    const visit = node => { nodes.push(node); ts.forEachChild(node, visit) }; visit(ast)
    const controls = nodes.filter(ts.isJsxElement).find(node => node.openingElement.attributes.properties.some(prop => ts.isJsxAttribute(prop) && prop.name.text === 'className' && prop.initializer?.text === 'attendance-review-controls'))
    assert.ok(controls, `${file} groups its controls`)
    assert.match(controls.getText(ast), /type="month"/)
    assert.doesNotMatch(controls.getText(ast), /attendance-review-refresh|Refresh review|Cancel edits/)
    assert.doesNotMatch(controls.getText(ast), /<AttendancePayrollNavigation/)
    const nav = nodes.filter(ts.isJsxSelfClosingElement).find(node => node.tagName.getText(ast) === 'AttendancePayrollNavigation')
    assert.match(nav.getText(ast), /headerSlot=.*attendance-review-navigation-controls/)
  }
})
