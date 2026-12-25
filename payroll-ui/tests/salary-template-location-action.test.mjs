import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url), ts = require('typescript'), react = require('react'), jsx = require('react/jsx-runtime')
const root = fileURLToPath(new URL('../src/', import.meta.url))
const symbol = name => Object.assign(() => null, { displayName: name })
const antd = Object.fromEntries(['Alert', 'Button', 'Checkbox', 'Drawer', 'Dropdown', 'Input', 'Modal', 'Segmented', 'Select', 'Space', 'Spin', 'Table', 'Tag'].map(name => [name, symbol(name)]))
const FormulaInput = symbol('SalaryFormulaInput'), ComponentsPanel = symbol('SalaryTemplateComponents')
const RevisionBadge = symbol('SalaryTemplateRevisionBadge')
const equalDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

// Render the production component and exercise its real event handlers. Child
// widgets/transport are mocked; no DOM, browser, service or database is started.
function mount(name, buildProps, overrides = {}) {
  const slots = [], cache = new Map(); let cursor = 0, dirty = true, output, effects = [], props
  const setProps = patch => { props = { ...props, ...patch }; dirty = true }
  props = typeof buildProps === 'function' ? buildProps(setProps) : buildProps
  const hooks = { ...react,
    useState(initial) { const index = cursor++; slots[index] ||= { value: typeof initial === 'function' ? initial() : initial }; return [slots[index].value, next => { const value = typeof next === 'function' ? next(slots[index].value) : next; if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true } }] },
    useRef(initial) { const index = cursor++; slots[index] ||= { value: { current: initial } }; return slots[index].value },
    useId() { const index = cursor++; slots[index] ||= { value: `test-id-${index}` }; return slots[index].value },
    useMemo(factory, deps) { const index = cursor++; if (!slots[index] || !equalDeps(slots[index].deps, deps)) slots[index] = { value: factory(), deps }; return slots[index].value },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps) },
    useEffect(effect, deps) { const index = cursor++; if (!slots[index] || !equalDeps(slots[index].deps, deps)) { const previous = slots[index]; slots[index] = { deps }; effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = effect() }) } },
  }
  const load = path => {
    if (path.endsWith('.css')) return {}
    if (cache.has(path)) return cache.get(path)
    const exports = {}; cache.set(path, exports)
    const source = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
    new Function('exports', 'require', source)(exports, dependency => {
      if (dependency === 'react') return hooks
      if (dependency === 'react/jsx-runtime') return jsx
      if (dependency === 'antd') return antd
      if (dependency === '@ant-design/icons') return new Proxy({}, { get: (_, key) => symbol(String(key)) })
      if (dependency === './agentic/PayrollAgenticBridge') return { usePayrollAgenticPage() {} }
      if (dependency === '../hooks/useRecruitmentPreferences' && dependency in overrides) return { ...overrides[dependency], useSessionPreference: (_key, initial) => hooks.useState(initial) }
      if (dependency in overrides) return Object.hasOwn(overrides[dependency], 'default') ? { __esModule: true, ...overrides[dependency] } : overrides[dependency]
      if (!dependency.startsWith('.')) return require(dependency)
      let target = fileURLToPath(new URL(dependency, 'file:///' + path.replaceAll('\\', '/')))
      if (!/\.(css|tsx?)$/.test(target)) target += '.ts'
      return load(target)
    })
    return exports
  }
  const Component = load(root + 'components/' + name + '.tsx').default
  const render = () => {
    for (let attempts = 0; attempts < 30 && dirty; attempts++) { dirty = false; cursor = 0; effects = []; output = Component(props); for (const effect of effects) effect() }
    assert.equal(dirty, false, 'component hooks settle'); return output
  }
  const all = predicate => {
    const matches = []
    const visit = node => { if (Array.isArray(node)) node.forEach(visit); else if (react.isValidElement(node)) { if (predicate(node)) matches.push(node); Object.values(node.props).forEach(visit) } }
    visit(output); return matches
  }
  const one = predicate => { const matches = all(predicate); assert.equal(matches.length, 1); return matches[0] }
  const button = label => one(node => node.type === antd.Button && node.props.children === label)
  const settle = async () => { for (let count = 0; count < 8; count++) { await new Promise(resolve => setImmediate(resolve)); render() } }
  render(); return { render, settle, all, one, button, setProps, props: () => props }
}

const component = (id, code, name) => ({ id, code, name, active: true, category: 'Earning', componentRole: 'Regular Earning', calculationType: 'Fixed Amount', formula: '', value: '0', priority: String(id), proRata: true, payType: 'Fixed Pay' })
const components = [component(1, 'BASIC', 'Basic'), component(2, 'HRA', 'HRA')]
const lines = [{ componentId: '1', calculationType: 'Formula', formula: '10000', value: '' }, { componentId: '2', calculationType: 'Formula', formula: 'BASIC * 10%', value: '' }]
const panelProps = extra => ({ components, lines, selectedLineId: '2', onSelect() {}, onAdd() {}, onRemove() {}, onMove() {}, onUpdate() {}, onConfigure() {}, ...extra })
const panel = props => mount('SalaryTemplateComponents', props, { './SalaryFormulaInput': { default: FormulaInput } })

test('highlighted Location rules is immediately beside Add components and opens the supplied action without per-line source/scope selectors', () => {
  let opened = 0
  const host = panel(panelProps({ onOpenLocationRules: () => opened++ }))
  const add = host.button('Add components'), location = host.button('Salary Rules')
  const children = node => [node.props.children].flat(Infinity)
  const container = host.one(node => children(node).includes(add) && children(node).includes(location))
  const siblings = children(container)
  assert.equal(siblings.indexOf(location), siblings.indexOf(add) + 1)
  assert.equal(location.props.type, 'primary'); assert.equal(location.props.disabled, false)
  location.props.onClick(); assert.equal(opened, 1)
  const rows = host.all(node => node.type === 'article' && node.props['data-component-id'])
  assert.equal(rows.length, 2)
  assert.equal(host.all(node => node.type === antd.Select || /source|scope|basis/i.test(node.props['aria-label'] || '')).length, 0)
  add.props.onClick(); host.render()
  assert.equal(host.one(node => node.type === antd.Drawer).props.open, true, 'component library still opens independently')
})

test('Location rules respects disabled/empty templates and is omitted when the action is unavailable', () => {
  assert.equal(panel(panelProps({ disabled: true, onOpenLocationRules() {} })).button('Salary Rules').props.disabled, true)
  assert.equal(panel(panelProps({ lines: [], onOpenLocationRules() {} })).button('Salary Rules').props.disabled, true)
  assert.equal(panel(panelProps()).all(node => node.type === antd.Button && node.props.children === 'Salary Rules').length, 0)
})

test('a new template includes the canonical Monthly CTC input without adding a component line', () => {
  const added = []
  const host = panel(panelProps({ lines: [], onAdd: id => added.push(id) }))
  assert.equal(host.one(node => node.type === 'code' && node.props.children === 'MONTHLY_CTC').props.children, 'MONTHLY_CTC')
  assert.equal(host.all(node => node.type === 'article' && node.props['data-component-id']).length, 0)
  host.button('Add components').props.onClick()
  host.render()
  const included = () => host.one(node => node.type === antd.Button && node.props['aria-label'] === 'Monthly CTC already selected')
  assert.equal(included().props.disabled, true)
  assert.equal(included().props.onClick, undefined)
  host.one(node => node.type === antd.Button && node.props['aria-label'] === 'Add Basic').props.onClick()
  assert.deepEqual(added, ['1'])
  host.one(node => node.type === antd.Input && node.props['aria-label'] === 'Search salary components')
    .props.onChange({ target: { value: 'monthly ctc' } })
  host.render()
  assert.equal(included().props.children, 'Selected')
  assert.equal(host.all(node => node.props.children === 'No matching components').length, 0)
})

test('Main formula edits still select and update their line while preserving autocomplete, syntax review and explicit zero behavior', () => {
  const selections = [], updates = [], values = [{ token: 'BASIC', componentId: '1', meaning: 'Monthly Basic' }], tokens = new Set(['BASIC'])
  const host = panel(panelProps({ formulaValues: values, reviewTokens: tokens, onSelect: id => selections.push(id), onUpdate: (id, patch) => updates.push({ id, patch }) }))
  const editor = host.one(node => node.type === FormulaInput && node.props.label === 'HRA formula or value')
  assert.equal(editor.props.values, values); assert.deepEqual(editor.props.includedComponentIds, ['1', '2']); assert.equal(editor.props.excludeComponentId, '2')
  assert.equal(editor.props.reviewTokens, tokens); assert.equal(editor.props.reviewSyntax, true); assert.equal(editor.props.defaultOnClear, true)
  editor.props.onFocus(); editor.props.onChange('IF(BASIC > 25000, BASIC * 20%, BASIC * 10%)')
  assert.deepEqual(selections, ['2'])
  assert.deepEqual(updates, [{ id: '2', patch: { calculationType: 'Formula', formula: 'IF(BASIC > 25000, BASIC * 20%, BASIC * 10%)', value: '' } }])
  const other = host.one(node => node.type === FormulaInput && node.props.label === 'Basic formula or value')
  assert.equal(other.props.reviewSyntax, false); assert.equal(other.props.reviewTokens, undefined)
})

async function designer(saveResult = true, options = {}) {
  const originalWindow = globalThis.window, listeners = new Map(), writes = [], saves = [], opened = []
  globalThis.window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), confirm: () => true }
  const structure = { id: 70, clientId: '42', name: 'Main template', annualCtc: '120000', active: true, lines: structuredClone(lines) }
  const revisionStore = options.revisionStore || { template: null, version: null }
  let editable = structuredClone(structure)
  const catalogue = options.catalogue ?? { loading: false, error: '', values: [{ token: 'BASIC', componentId: '1', meaning: 'Monthly Basic', source: 'Template', unit: 'Amount', availability: 'Available' }], reload() {} }
  const transports = new Proxy({}, { get: (_target, name) => name === 'getLocationSalaryRules' ? async clientId => ({ ok: true, data: { clientId, revision: 3, locations: [], rules: [], bindings: [] } }) : async (...args) => { writes.push({ name: String(name), args }); throw Error('Designer must not write location bindings') } })
  const defaults = Object.fromEntries(['RecruitmentRecordList', 'PayrollScopeSelect', 'SalaryTemplateDeleteDialog', 'SalaryTemplateBulkDeleteDialog', 'SalaryTemplateApplyEmployees', 'SalaryFieldHelp', 'PayrollAdvisor', 'PayrollSimulation', 'SalaryTemplateExcelExtractor', 'SalaryTemplateExcelDownload'].map(name => ['./' + name, { default: symbol(name) }]))
  const host = mount('SalaryTemplateDesigner', setProps => ({ fixedClientId: 42, clients: [{ id: 42, code: 'C42', name: 'Synthetic client', isActive: true }], components: options.components ?? components,
    structure: editable, templates: [structuredClone(structure), ...(options.templates || [])], onTemplateDeleted() {}, setStructure: value => { editable = value; setProps({ structure: value }) },
    onTemplatesBulkDeleted: options.onTemplatesBulkDeleted || (() => {}), onOpenLocationSalaryRules: (...args) => opened.push(args), saveTemplate: async (...args) => {
      saves.push(args)
      if (!args[3] || !saveResult) return saveResult
      const saved = structuredClone(editable)
      Object.assign(revisionStore, { expected: saved, template: saved, saved: true, version: saved.lines[1].formula })
      return saved
    } }), {
    ...defaults, './SalaryFormulaInput': { default: FormulaInput }, './SalaryTemplateComponents': { default: ComponentsPanel },
    './SalaryTemplateRevisionBadge': { default: RevisionBadge },
    './layout/AppPageHeader': { PageHeaderPortal: symbol('PageHeaderPortal') },
    './AuthGate': { useAuthSession: () => ({ user: { id: 1, isActive: true, permissions: options.permissions ?? ['settings.manage'] }, originalUser: options.originalUser }) },
    '../hooks/useRecruitmentPreferences': { RecruitmentViewContext: { Provider: symbol('ViewProvider') } },
    '../services/locationSalaryRulesService': transports, '../services/apiClient': transports,
    '../services/settingsService': {
      getSalaryTemplateDraft: async () => ({ ok: true, data: { ...revisionStore } }),
    },
    '../services/payrollCalculationService': { usePayrollCatalogue: () => catalogue, valueOptions: items => items.map(item => ({ value: item.token, label: item.token })), valueHints: () => '' },
    '../services/payrollAdvisorService': { reviewSnapshot: () => ({}) },
  })
  await host.settle()
  if (!options.list) {
    host.one(node => node.type === 'button' && node.props.children === 'Components & formulas').props.onClick(); await host.settle()
  }
  return { host, saves, writes, opened, structure, close: () => { globalThis.window = originalWindow } }
}

test('salary template bulk selection includes only owned templates and scopes the review to the selected client', async () => {
  const additional = (id, clientId) => ({ id, clientId, name: `Template ${id}`, annualCtc: '', active: true, lines: [] })
  const fixture = await designer(true, { list: true, originalUser: { permissions: ['settings.manage'] },
    templates: [additional(71, '42;99'), additional(72, ''), additional(73, '99')] })
  try {
    const { host } = fixture, list = () => host.one(node => node.type?.displayName === 'RecruitmentRecordList').props
    assert.deepEqual(list().rows.map(row => row.id), [70, 71, 72])
    assert.equal(list().rowSelection.getCheckboxProps(list().rows[2]).disabled, true)
    assert.equal(host.button('Delete selected').props.disabled, true)
    list().rowSelection.onChange(['70', '71', '72', '73', '70']); host.render()
    assert.deepEqual(list().rowSelection.selectedRowKeys, [70, 71])
    host.button('Delete selected (2)').props.onClick(); host.render()
    const dialog = host.one(node => node.type?.displayName === 'SalaryTemplateBulkDeleteDialog')
    assert.equal(dialog.props.clientId, 42)
    assert.deepEqual(dialog.props.templateIds, [70, 71])
  } finally { fixture.close() }
})

test('bulk deletion requires a verified preview and stops after a conflicting version', async () => {
  const calls = [], completed = []
  const templateIds = [70, 71], clientId = 42
  const preview = { clientId, templates: [{ id: 70, name: 'Owned', shared: false }, { id: 71, name: 'Shared', shared: true }],
    assignedEmployees: 4, payrollResults: 3, excelBatches: 1, problems: [], version: 'a'.repeat(64), deleted: false }
  const host = mount('SalaryTemplateBulkDeleteDialog', { clientId, clientName: 'Synthetic client', templateIds, onClose() {}, onDeleted: result => completed.push(result) }, {
    '../services/settingsService': { bulkDeleteClientSalaryTemplates: async (requestedClient, ids, version) => {
      calls.push({ requestedClient, ids, version })
      if (!version) return { ok: true, data: preview }
      if (calls.length === 2) return { ok: false, status: 409, error: 'Records changed.' }
      return { ok: true, data: { ...preview, deleted: true } }
    } },
  })
  const modal = () => host.one(node => node.type === antd.Modal).props
  assert.equal(modal().okButtonProps.disabled, true)
  modal().onOk(); assert.equal(calls.length, 1)
  await host.settle()
  assert.equal(modal().okButtonProps.disabled, false)
  modal().onOk(); modal().onOk(); await host.settle()
  assert.deepEqual(calls[1], { requestedClient: clientId, ids: templateIds, version: preview.version })
  assert.equal(calls.length, 2)
  assert.equal(modal().okButtonProps.disabled, true)
  assert.deepEqual(completed, [])
  host.button('Review again').props.onClick(); await host.settle()
  assert.equal(modal().okButtonProps.disabled, false)
  modal().onOk(); await host.settle()
  assert.equal(calls.length, 4)
  assert.equal(completed[0]?.deleted, true)
})

test('designer location action receives the client and current Main lines; Save delegates only to saveTemplate', async () => {
  const fixture = await designer()
  try {
    const { host } = fixture, child = host.one(node => node.type === ComponentsPanel)
    child.props.onUpdate('2', { formula: 'BASIC * 20%', value: '', calculationType: 'Formula' }); host.render()
    host.one(node => node.type === ComponentsPanel).props.onOpenLocationRules()
    assert.equal(fixture.opened[0][0], 42); assert.deepEqual(fixture.opened[0][1], ['1', '2'])
    assert.equal(fixture.opened[0][2][1].formula, 'BASIC * 20%'); assert.notEqual(fixture.opened[0][2], host.props().structure.lines)
    assert.equal(fixture.opened[0][3], '70', 'saved template identity accompanies the location-rule context')
    const save = host.button('Save template'); assert.equal(save.props.disabled, false)
    save.props.onClick(); await host.settle()
    assert.equal(fixture.saves.length, 1); assert.deepEqual(fixture.saves[0][0], []); assert.deepEqual(fixture.saves[0][1], fixture.structure)
    assert.deepEqual(fixture.writes, [], 'Main Save must not issue a second location-binding PUT')
  } finally { fixture.close() }
})

test('Designer validates both Basic category branches automatically before saving the original formula', async () => {
  const catalogue = { loading: true, error: '', values: [], reload() {} }
  const pf = { ...component(2, 'PF', 'Employee EPF'), category: 'Deduction' }
  const fixture = await designer(true, { catalogue, components: [components[0], pf] })
  try {
    const { host, saves } = fixture
    const change = (id, formula) => {
      host.one(node => node.type === ComponentsPanel).props.onUpdate(id, { formula, value: '', calculationType: 'Formula' })
      host.render()
    }
    const basic = 'IF(SKILL_IS_FIXED, MONTHLY_CTC, MONTHLY_CTC * 86.02%)'
    change('1', basic)
    change('2', 'BASIC * 12%')
    const review = () => host.all(node => node.type === antd.Alert && node.props.message === 'Review template calculation')
    assert.equal(host.button('Save template').props.disabled, true)
    assert.match(review()[0].props.description, /Loading employee categories/)

    catalogue.loading = false
    catalogue.values = ['Fixed', 'Unskilled'].map(meaning => ({ token: `SKILL_IS_${meaning.toUpperCase()}`, meaning, source: 'Employee category', availability: 'Available' }))
    host.setProps({}); host.render()
    assert.equal(host.button('Save template').props.disabled, false)

    for (const badFormula of ['IF(SKILL_IS_FIXED, 1 / 0, MONTHLY_CTC)', 'IF(SKILL_IS_FIXED, MONTHLY_CTC, 1 / 0)', 'IF(SKILL_IS_FIXED, MONTHLY_CTC, SKILL_IS_FIXD)']) {
      change('1', badFormula)
      assert.equal(host.button('Save template').props.disabled, true)
      host.button('Save template').props.onClick(); await host.settle()
      assert.equal(saves.length, 0)
    }

    change('1', basic)
    assert.equal(review().length, 0)
    host.button('Save template').props.onClick(); await host.settle()
    assert.equal(saves.length, 1)
    assert.deepEqual(host.props().structure.lines.map(line => line.formula), [basic, 'BASIC * 12%'])
  } finally { fixture.close() }
})

test('a rejected template Save keeps the editor and never persists location bindings', async () => {
  const fixture = await designer(false)
  try {
    fixture.host.one(node => node.props['aria-label'] === 'Salary template name').props.onChange({ target: { value: 'Updated Main template' } })
    fixture.host.render()
    fixture.host.button('Save template').props.onClick(); await fixture.host.settle()
    assert.equal(fixture.saves.length, 1); assert.deepEqual(fixture.writes, [])
    assert.equal(fixture.host.all(node => node.type === ComponentsPanel).length, 1)
  } finally { fixture.close() }
})

test('successful scoped save opens an optional employee assignment only for users who can assign', async () => {
  const saved = { id: 70, clientId: '42', name: 'Saved Main template', active: true, lines }
  for (const eligible of [true, false]) {
    const permissions = eligible ? ['settings.manage', 'employees.manage'] : ['settings.manage']
    const fixture = await designer(saved, { permissions })
    try {
      const { host } = fixture
      const prompts = () => host.all(node => node.type?.displayName === 'SalaryTemplateApplyEmployees')
      host.one(node => node.props['aria-label'] === 'Salary template name').props.onChange({ target: { value: 'Updated Main template' } })
      host.render()
      host.button('Save template').props.onClick(); await host.settle()
      assert.equal(fixture.saves.length, 1)
      assert.equal(prompts().length, eligible ? 1 : 0)
      if (eligible) {
        assert.equal(prompts()[0].props.clientId, 42)
        assert.equal(prompts()[0].props.template, saved)
        prompts()[0].props.onClose(); host.render()
        assert.equal(prompts().length, 0)
        assert.equal(fixture.saves.length, 1)
      }
    } finally { fixture.close() }
  }
})

test('salary revisions reuse Bulk Assign and persist only after confirming the preview', async () => {
  const saved = { id: 70, clientId: '42', name: 'Saved Main template', active: true, lines }
  const fixture = await designer(saved, { permissions: ['settings.manage', 'employees.manage'] })
  try {
    const { host, saves, structure } = fixture
    const prompt = () => host.one(node => node.type?.displayName === 'SalaryTemplateApplyEmployees')
    host.one(node => node.type === RevisionBadge).props.onMonth('2026-11')
    host.one(node => node.type === ComponentsPanel).props.onUpdate('2', { formula: 'BASIC * 20%' })
    host.render()
    host.button('Save template').props.onClick(); await host.settle()
    assert.equal(saves.length, 0)
    assert.equal(prompt().props.template.lines[1].formula, 'BASIC * 20%')
    assert.deepEqual(prompt().props.revision.expected, structure)
    assert.equal(prompt().props.revision.effectiveMonth, '2026-11')

    prompt().props.onClose(); host.render()
    assert.equal(saves.length, 0)
    assert.equal(host.one(node => node.type === ComponentsPanel).props.lines[1].formula, 'BASIC * 20%')

    host.button('Save template').props.onClick(); await host.settle()
    const approval = { effectiveMonth: '2026-12', reviewToken: 'review-token' }
    await prompt().props.revision.onApply(approval); await host.settle()
    assert.deepEqual(saves, [[[], structure, approval]])
    assert.equal(host.all(node => node.type?.displayName === 'SalaryTemplateApplyEmployees').length, 0)
  } finally { fixture.close() }
})

test('Skip saves the salary template and the reopened Designer offers its shared revision badge', async () => {
  const saved = { id: 70, clientId: '42', name: 'Saved Main template', active: true, lines }
  const revisionStore = { template: null, version: null }
  const options = { permissions: ['settings.manage', 'employees.manage'], revisionStore }
  const fixture = await designer(saved, options)
  try {
    const { host, saves, structure } = fixture
    const prompt = () => host.one(node => node.type?.displayName === 'SalaryTemplateApplyEmployees')
    host.one(node => node.type === ComponentsPanel).props.onUpdate('2', { formula: 'BASIC * 20%' })
    host.render()
    host.button('Save template').props.onClick(); await host.settle()
    await prompt().props.revision.onSaveWithoutRevision(); await host.settle()
    assert.deepEqual(saves, [[[], structure, undefined, true]])
    assert.equal(revisionStore.template.lines[1].formula, 'BASIC * 20%')
    assert.deepEqual(revisionStore.expected, revisionStore.template)
    assert.equal(host.all(node => node.type?.displayName === 'SalaryTemplateApplyEmployees').length, 0)
  } finally { fixture.close() }

  const reopened = await designer(saved, options)
  try {
    const { host, saves } = reopened
    assert.equal(host.one(node => node.type === ComponentsPanel).props.lines[1].formula, 'BASIC * 20%')
    assert.equal(host.button('Save template').props.disabled, true)
    host.button('Save template').props.onClick(); await host.settle()
    assert.equal(saves.length, 0)
    const expected = structuredClone(revisionStore.expected)
    host.one(node => node.type === ComponentsPanel).props.onUpdate('2', { formula: 'BASIC * 25%' })
    host.render()
    host.button('Save template').props.onClick(); await host.settle()
    assert.deepEqual(saves, [[[], expected, undefined, true]])
    assert.equal(revisionStore.template.lines[1].formula, 'BASIC * 25%')
    assert.equal(host.all(node => node.type?.displayName === 'SalaryTemplateApplyEmployees').length, 0)
  } finally { reopened.close() }

  const later = await designer(saved, options)
  try {
    const { host, saves } = later
    const badge = host.one(node => node.type === RevisionBadge)
    assert.equal(badge.props.clientId, 42)
    assert.equal(badge.props.templateId, 70)
    assert.equal(host.all(node => node.type === antd.Button && node.props.children === 'Apply revision').length, 0)
    assert.deepEqual(saves, [])
  } finally { later.close() }
})

test('Bulk assign shows the sole template revision and shares edits and clearing with Designer', async () => {
  const fixture = await designer(true, { permissions: ['settings.manage', 'employees.manage'] })
  try {
    const assignment = mount('EmployeeBulkSalaryAssignmentModal', {
      clientId: 42, clientName: 'Synthetic client', employees: [], locations: [], templates: [], loading: true,
      filtered: false, canRemoveTestPayroll: false, onCancel() {}, onAssign() { assert.fail('Revision is saved separately from assignment.') },
    }, {
      './EmployeeLocationScopePicker': { default: symbol('EmployeeLocationScopePicker') },
      './SalaryTemplateRevisionBadge': { default: RevisionBadge },
    })
    assignment.setProps({ templates: [fixture.structure], loading: false })
    assignment.render()
    const fromDesigner = fixture.host.one(node => node.type === RevisionBadge).props
    const fromAssignment = assignment.one(node => node.type === RevisionBadge).props
    assert.equal(assignment.one(node => node.type === antd.Select).props.value, '70')
    assert.equal(assignment.all(node => node.type === antd.Input && node.props.type === 'month').length, 0)
    assert.equal(fromAssignment.templateId, fromDesigner.templateId)
    assert.equal(fromAssignment.clientId, fromDesigner.clientId)

    let saved = { effectiveMonth: '2026-11', version: 'initial', pending: false }
    const listeners = new Set()
    const dependencies = {
      './AuthGate': { useAuthSession: () => ({ user: { permissions: ['employees.manage'] } }) },
      './ToastProvider': { useToast: () => () => {} },
      '../services/employeeMasterChanges': {
        onEmployeeMasterSaved(clientId, callback) { assert.equal(clientId, 42); listeners.add(callback); return () => listeners.delete(callback) },
        notifyEmployeeMasterSaved(clientId) { assert.equal(clientId, 42); listeners.forEach(callback => callback()) },
      },
      '../services/settingsService': {
        async getSalaryTemplateRevisionDate(clientId, id) { assert.equal(clientId, 42); assert.equal(id, 70); return { ok: true, data: saved } },
        async saveSalaryTemplateRevisionDate(clientId, id, month, version) {
          assert.equal(clientId, 42); assert.equal(id, 70); assert.equal(version, saved.version)
          saved = { effectiveMonth: month, version: month, pending: false }
          return { ok: true, data: saved }
        },
      },
    }
    const designerBadge = mount('SalaryTemplateRevisionBadge', { ...fromDesigner, onSaved: undefined, onMonth: undefined }, dependencies)
    const assignmentBadge = mount('SalaryTemplateRevisionBadge', fromAssignment, dependencies)
    await designerBadge.settle(); await assignmentBadge.settle()
    assignmentBadge.button('Revision · Nov 2026').props.onClick(); assignmentBadge.render()
    assert.equal(assignmentBadge.one(node => node.type === antd.Input).props.value, '2026-11')
    assignmentBadge.button('Clear month').props.onClick(); assignmentBadge.render()
    assignmentBadge.button('Save').props.onClick()
    await assignmentBadge.settle(); await designerBadge.settle()
    designerBadge.button('Revision · No date').props.onClick(); designerBadge.render()
    designerBadge.one(node => node.type === antd.Input).props.onChange({ target: { value: '2026-11' } }); designerBadge.render()
    designerBadge.button('Save').props.onClick()
    await designerBadge.settle(); await assignmentBadge.settle()
    assert.ok(assignmentBadge.button('Revision · Nov 2026'))
  } finally { fixture.close() }
})

test('CTC impact starts on the saved revision month and requires review again when it changes', async () => {
  const reviewed = [], applied = []
  const host = mount('EmployeeBulkSalaryAssignmentModal', {
    clientId: 42, clientName: 'Synthetic client', templates: [{ id: 70, clientId: '42', name: 'Main', active: true, lines }],
    initialTemplateId: '70', employees: [], locations: [], loading: false, filtered: false, canRemoveTestPayroll: false,
    onCancel() {}, onAssign() { assert.fail('Salary revision must not submit an assignment workbook.') },
    ctcImpact: {
      effectiveMonth: '2026-11',
      async onReview(month) {
        reviewed.push(month)
        return { reviewToken: month + '-token', rows: [
          { employeeId: 1, employeeCode: 'A1', employeeName: 'Employee', oldCtc: 50000, newCtc: 52000, oldNet: 48000, newNet: 50000 },
        ] }
      },
      async onApply(approval) { applied.push(approval) },
    },
  }, { './EmployeeLocationScopePicker': { default: symbol('EmployeeLocationScopePicker') }, './SalaryTemplateRevisionBadge': { default: RevisionBadge } })
  const monthInput = () => host.one(node => node.type === antd.Input && node.props.type === 'month')
  const month = monthInput().props.value
  assert.equal(month, '2026-11')
  const previousDate = new Date(`${month}-01T00:00:00Z`)
  previousDate.setUTCMonth(previousDate.getUTCMonth() - 1)
  const previousMonth = previousDate.toISOString().slice(0, 7)
  assert.equal(monthInput().props.min, undefined)
  host.button('Review CTC impact').props.onClick(); await host.settle()
  assert.deepEqual(reviewed, [month])
  assert.equal(host.one(node => node.type === antd.Table).props.dataSource.length, 1)
  monthInput().props.onChange({ target: { value: previousMonth } }); host.render()
  assert.equal(host.all(node => node.type === antd.Table).length, 0)
  host.button('Review CTC impact').props.onClick(); await host.settle()
  host.button('Apply to all (1)').props.onClick(); await host.settle()
  assert.deepEqual(reviewed, [month, previousMonth])
  assert.deepEqual(applied, [{ effectiveMonth: previousMonth, reviewToken: previousMonth + '-token' }])
})

test('apply after save offers the existing assignment modal only to the current client’s active employees', async () => {
  const employee = { id: 11, clientId: 42, isActive: true, workLocationId: 2 }
  const locations = [{ id: 2, clientId: 42, state: 'Delhi' }]
  const notify = () => {}
  for (const hasActiveEmployee of [true, false]) {
    const template = { id: 70, clientId: '42', name: 'Saved Main template', active: true, lines }
    const dismissals = [], writes = []
    const host = mount('SalaryTemplateApplyEmployees', { clientId: 42, clientName: 'Synthetic client', template, locations, onClose: () => dismissals.push(true) }, {
      './EmployeeBulkSalaryAssignmentModal': { default: symbol('EmployeeBulkSalaryAssignmentModal') },
      './EmployeeImportJobProgress': { default: symbol('EmployeeImportJobProgress') },
      './ToastProvider': { useToast: () => notify },
      '../services/apiClient': { getJsonResult: async () => ({ ok: true, data: [
        ...(hasActiveEmployee ? [employee] : []), { ...employee, id: 12, isActive: false }, { ...employee, id: 13, clientId: 21 },
      ] }) },
      '../services/employeeSalaryAssignmentService': { prepareEmployeeSalaryAssignment: () => writes.push('prepare') },
      '../services/settingsService': { startEmployeeImport: () => writes.push('start') },
      '../services/employeeMasterChanges': {},
    })
    await host.settle()
    const prompts = host.all(node => node.type?.displayName === 'EmployeeBulkSalaryAssignmentModal')
    assert.equal(prompts.length, hasActiveEmployee ? 1 : 0)
    if (hasActiveEmployee) {
      assert.deepEqual(prompts[0].props.employees, [employee])
      assert.equal(prompts[0].props.locations, locations)
      assert.equal(prompts[0].props.afterTemplateSave, true)
      assert.equal(prompts[0].props.canRemoveTestPayroll, false)
      prompts[0].props.onCancel()
    }
    assert.deepEqual(dismissals, [true])
    assert.deepEqual(writes, [])
  }
})

test('native Main template editor blocks negative BASIC before saving but keeps zero and variable subtraction configurable', async () => {
  const fixture = await designer()
  try {
    const { host } = fixture
    const change = formula => { host.one(node => node.type === ComponentsPanel).props.onUpdate('1', { formula, value: '', calculationType: 'Formula' }); host.render() }
    change('-1')
    assert.equal(host.button('Save template').props.disabled, true)
    host.button('Save template').props.onClick(); await host.settle()
    assert.ok(host.all(node => node.type === antd.Alert && String(node.props.description).includes('salary amount cannot be negative')).length || host.all(node => /cannot be negative/.test(JSON.stringify(node.props.children))).length)
    assert.equal(fixture.saves.length, 0)
    change('0'); assert.equal(host.button('Save template').props.disabled, false)
    change('CTC - 100'); assert.equal(host.button('Save template').props.disabled, false, 'variable subtraction is allowed')
    change('CTC - HRA'); assert.equal(host.button('Save template').props.disabled, true, 'HRA already depends on BASIC')
  } finally { fixture.close() }
})
