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
    useLayoutEffect: (effect, deps) => {
      const index = cursor++
      if (!slots[index] || changed(slots[index].deps, deps)) {
        slots[index]?.cleanup?.()
        slots[index] = { deps, cleanup: effect() }
      }
    },
    useMemo: (build, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: build() }; return slots[index].value },
  }
  const exports = {}
  new Function('exports', 'require', source)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd') return { Button: 'Button', Input: { TextArea: 'TextArea' }, Modal: 'Modal', Pagination: 'Pagination' }
    if (path === '@ant-design/icons') return { UserDeleteOutlined: 'UserDeleteOutlined', SearchOutlined: 'SearchOutlined', FileExcelOutlined: 'FileExcelOutlined' }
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
  assert.equal(h.button('Export Excluded Employees').disabled, true)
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
  assert.equal(h.button('Exclude matched (1)'), undefined)
  h.search('absent')
  assert.match(h.text(), /No matching employees/)
  assert.deepEqual(h.emissions, [])
})

test('pasted codes match exactly across whitespace, Excel rows and commas and preserve prior exclusions', () => {
  const h = mount({ employees: [employee(1), employee(2), employee(3), employee(4), employee(5, { employeeCode: 'EMP010' }),
    employee(6, { clientId: 8 }), employee(7, { isActive: false }), employee(8), employee(9, { employeeCode: ' emp08 ' })],
    includedIds: [1, 2, 5, 8, 9] })
  h.open()
  h.search('  emp01  EMP02,\r\nEMP03\temp02, EMP06 EMP07 EMP08  ')
  assert.deepEqual(h.employeeRows().map(row => row['data-employee-id']), [1, 2, 3])
  assert.match(h.text(), /3 matched/)
  assert.match(h.text(), /Not found in this run · EMP06, EMP07/)
  assert.match(h.text(), /Multiple employees share these codes · EMP08/)
  assert.deepEqual(h.emissions, [])
  h.button('Exclude matched (2)').onClick(); h.render()
  assert.deepEqual(h.emissions, [[5, 8, 9]])
  assert.match(h.text(), /3 matched · 3 already excluded/)
  assert.equal(h.button('Exclude matched (0)'), undefined)
  h.search('')
  assert.equal(h.row(4).checked, true)
  assert.equal(h.row(5).checked, false)
})

test('bulk exclude spans roster pages and ignores a stale search or a blocked action', () => {
  const employees = Array.from({ length: 83 }, (_, index) => employee(index + 1))
  const h = mount({ employees, includedIds: employees.map(row => row.id) })
  h.open()
  h.search('EMP01 EMP02')
  const stale = h.button('Exclude matched (2)').onClick
  h.search(employees.slice(2).map(row => row.employeeCode).join(' '))
  stale()
  const bulk = h.button('Exclude matched (81)').onClick
  h.update({ loading: true })
  bulk()
  assert.deepEqual(h.emissions, [])
  h.update({ loading: false })
  assert.equal(h.employeeRows().length, 40)
  h.button('Exclude matched (81)').onClick(); h.render()
  assert.deepEqual(h.emissions, [[1, 2]])
})

test('one click excludes exactly the 17 pasted codes and the export sees only those 17', async () => {
  const employees = Array.from({ length: 283 }, (_, i) => employee(i + 1))
  const expected = employees.filter(row => row.id % 16 === 0)
  let exported
  const h = mount({ employees, includedIds: employees.map(row => row.id), onExport: async rows => { exported = rows } })
  h.open()
  h.search(expected.map(row => row.employeeCode).join(' '))
  h.button('Exclude matched (17)').onClick(); h.render()
  assert.match(h.text(), /266 included · 17 excluded/)
  await h.button('Export Excluded Employees (17)').onClick()
  assert.deepEqual(exported, expected)
  assert.deepEqual(h.emissions, [employees.filter(row => row.id % 16 !== 0).map(row => row.id)])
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

test('export includes all 17 exclusions across pages and search, leaving all 266 included', async () => {
  const roster = Array.from({ length: 283 }, (_, i) => employee(i + 1))
  const includedIds = roster.filter(row => row.id % 16).slice(0, 266).map(row => row.id)
  const calls = []
  let finish
  const h = mount({ employees: [...roster, employee(16), employee(300, { clientId: 8 }), employee(301, { isActive: false })],
    includedIds, onExport: rows => new Promise(resolve => { calls.push(rows.map(row => row.id)); finish = resolve }) })
  h.open()
  h.search('EMP16 ')
  const button = () => h.button('Export Excluded Employees (17)')
  const click = button().onClick
  const pending = click()
  await click()
  h.render()
  assert.equal(button().loading, true)
  assert.equal(h.row(16).disabled, true)
  assert.equal(h.button('Clear exclusions').disabled, true)
  assert.deepEqual(calls, [Array.from({ length: 17 }, (_, i) => (i + 1) * 16)])
  finish()
  await pending
  h.render()
  assert.equal(button().disabled, false)
  assert.match(h.text(), /266 included · 17 excluded/)
  assert.equal(h.modal().open, true)
  assert.deepEqual(h.emissions, [])
})

test('download failures leave the selection intact and changing scope cancels an in-flight export', async () => {
  const h = mount({ includedIds: [1], onExport: async () => { throw Error('EMP02 · Review salary') } })
  h.open()
  const button = () => h.button('Export Excluded Employees (1)')
  await button().onClick()
  h.render()
  assert.match(h.text(), /EMP02 · Review salary/)
  let signal
  h.update({ onExport: async (_, request) => { signal = request } })
  const pending = button().onClick()
  h.update({ includedIds: [2] })
  await pending
  h.render()
  assert.equal(signal.aborted, true)
  assert.equal(h.one(p => p.role === 'alert'), undefined)
  assert.deepEqual(h.emissions, [])
})
