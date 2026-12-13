import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/RegularPayrollEmployeePicker.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const employee = (id, extras = {}) => ({ id, clientId: 7, employeeCode: `EMP${String(id).padStart(2, '0')}`, firstName: `Employee ${id}`, lastName: 'Synthetic', isActive: true, ...extras })
const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''

function mount(extra = {}) {
  const slots = [], emissions = []
  let cursor = 0, tree, dirty = true, props
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const value = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(value, slots[index])) { slots[index] = value; dirty = true } }] },
    useRef: initial => { const index = cursor++; return slots[index] ||= { current: initial } },
    useMemo: (build, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: build() }; return slots[index].value },
  }
  const exports = {}
  new Function('exports', 'require', source)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd') return { Button: 'Button', Input: 'Input', Modal: 'Modal', Pagination: 'Pagination' }
    if (path === '@ant-design/icons') return { UserDeleteOutlined: 'UserDeleteOutlined', SearchOutlined: 'SearchOutlined' }
    if (path.endsWith('.css')) return {}
    throw Error(`Unexpected runtime dependency ${path}`)
  })
  props = { clientId: 7, employees: [employee(1), employee(2)], includedIds: [1, 2], ...extra, onChange: ids => { emissions.push(ids); props = { ...props, includedIds: ids }; dirty = true } }
  const render = () => {
    let iterations = 0
    do { dirty = false; cursor = 0; tree = exports.default(props); if (++iterations > 25) throw Error('Picker hooks did not settle') } while (dirty)
  }
  const all = (predicate, node) => Array.isArray(node) ? node.flatMap(child => all(predicate, child)) : node?.props
    ? [...(predicate(node.props, node) ? [node.props] : []), ...all(predicate, [node.props.children, node.props.footer])] : []
  const one = predicate => all(predicate, tree)[0]
  const button = label => one((p, n) => n.type === 'Button' && text(p.children) === label)
  const trigger = () => one(p => p['data-testid'] === 'regular-exclude-employees')
  const employeeRows = () => all(p => p['data-employee-id'] != null, tree)
  const row = id => one(p => p['data-employee-id'] === id)
  const open = () => { trigger().onClick(); render() }
  const toggle = (id, checked = !row(id).checked) => { row(id).onChange({ target: { checked } }); render() }
  render()
  return { render, emissions, update: next => { props = { ...props, ...next }; dirty = true; render() },
    one, trigger, open, row, toggle, employeeRows, button,
    search: value => { one(p => p['aria-label'] === 'Search employee name or code').onChange({ target: { value } }); render() },
    modal: () => one((_, n) => n.type === 'Modal'), text: () => text(tree) }
}

test('Exclude employees opens the popup with the payroll-ready employees included by default', () => {
  const h = mount()
  assert.equal(h.modal().open, false)
  assert.equal(h.trigger().icon.type, 'UserDeleteOutlined')
  assert.equal(text(h.trigger().children), 'Exclude employees')
  h.open()
  assert.equal(h.modal().open, true)
  assert.ok(h.employeeRows().every(row => !row.checked))
  assert.match(h.text(), /2 included · 0 excluded/)
  h.button('Done').onClick(); h.render()
  assert.equal(h.modal().open, false)
  assert.deepEqual(h.emissions, [])
})

test('checking excludes only that employee, and reopening preserves the exclusion', () => {
  const h = mount(); h.open()
  h.toggle(1)
  assert.deepEqual(h.emissions, [[2]])
  assert.equal(text(h.trigger().children), 'Exclude employees (1)')
  h.button('Done').onClick(); h.render()
  h.open()
  assert.match(h.row(1)['aria-label'], /^Exclude Employee 1 Synthetic/)
  assert.equal(h.row(1).checked, true)
  assert.equal(h.row(2).checked, false)
  h.toggle(1)
  assert.deepEqual(h.emissions, [[2], [2, 1]])
  assert.match(h.text(), /2 included · 0 excluded/)
})

test('clearing exclusions restores eligible ready employees only', () => {
  const h = mount({ employees: [employee(1), employee(2), employee(1), employee(3, { clientId: 8 }), employee(4, { isActive: false }), employee(0)], includedIds: [1, 2] }); h.open()
  assert.deepEqual(h.employeeRows().map(row => row['data-employee-id']), [1, 2])
  assert.equal(h.button('Select all (2)'), undefined)
  assert.equal(h.button('Clear exclusions').disabled, true)
  h.toggle(1)
  h.toggle(2)
  assert.deepEqual(h.emissions, [[2], []])
  assert.match(h.text(), /0 included · 2 excluded/)
  h.button('Clear exclusions').onClick(); h.render()
  assert.deepEqual(h.emissions, [[2], [], [1, 2]])
})

test('a row handler captured in another client scope cannot change the new selection', () => {
  const h = mount(); h.open()
  const oldChange = h.row(1).onChange
  h.update({ clientId: 8, employees: [employee(3, { clientId: 8 })], includedIds: [] })
  oldChange({ target: { checked: true } }); h.render()
  assert.deepEqual(h.emissions, [])
  h.toggle(3)
  assert.deepEqual(h.emissions, [[3]])
})

test('disabled or loading controls reject even previously captured event handlers', () => {
  for (const state of [{ disabled: true }, { loading: true }]) {
    const h = mount({ includedIds: [1] }); h.open()
    const select = h.row(1).onChange, clear = h.button('Clear exclusions').onClick
    h.update(state)
    assert.equal(h.trigger().disabled, true)
    assert.equal(h.row(1).disabled, true)
    select({ target: { checked: true } }); clear(); h.render()
    assert.deepEqual(h.emissions, [])
  }
})

test('an empty or entirely out-of-scope roster has no exclusion button', () => {
  const h = mount({ employees: [] })
  assert.equal(h.trigger(), undefined)
  h.update({ employees: [employee(3, { clientId: 8 }), employee(4, { isActive: false })] })
  assert.equal(h.trigger(), undefined)
  assert.deepEqual(h.emissions, [])
})

test('employee names and codes are searchable without changing exclusions', () => {
  const h = mount(); h.open()
  assert.match(h.text(), /Employee 1 SyntheticEMP01/)
  h.search(' emp02 ')
  assert.deepEqual(h.employeeRows().map(row => row['data-employee-id']), [2])
  h.search('EMPLOYEE 2')
  assert.deepEqual(h.employeeRows().map(row => row['data-employee-id']), [2])
  h.search('absent')
  assert.match(h.text(), /No matching employees/)
  assert.deepEqual(h.emissions, [])
})

test('Excluded only reaches exclusions on later roster pages and supports re-inclusion', () => {
  const includedIds = Array.from({ length: 59 }, (_, i) => i + 1)
  const h = mount({ employees: [...includedIds, 60].map(id => employee(id)), includedIds }); h.open()
  assert.equal(h.employeeRows().length, 40)
  assert.equal(h.row(60), undefined)
  const excludedOnly = h.one((p, n) => n.type === 'input' && p.type === 'checkbox' && p['data-employee-id'] == null)
  excludedOnly.onChange({ target: { checked: true } }); h.render()
  assert.deepEqual(h.employeeRows().map(row => row['data-employee-id']), [60])
  h.toggle(60)
  assert.match(h.text(), /No employees excluded/)
  assert.deepEqual(h.emissions, [[...includedIds, 60]])
})
