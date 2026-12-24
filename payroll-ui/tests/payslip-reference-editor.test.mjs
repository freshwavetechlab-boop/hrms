import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/PayslipReferenceEditor.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function find(node, type, match = () => true) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = find(child, type, match)
      if (result) return result
    }
  } else if (node?.props) {
    if (node.type === type && match(node.props)) return node.props
    return find(node.props.children, type, match)
  }
}

test('only eligible Master IDs are preselected and manual choices survive review until explicit save', async () => {
  const run = { id: 137, clientId: 7, payPeriod: '2026-11' }
  const locations = [
    { workLocationId: 10, workLocationName: 'West', selectable: true },
    { workLocationId: 11, workLocationName: 'East', selectable: true },
    { workLocationId: 12, workLocationName: 'Closed', selectable: false },
  ]
  const issues = [10, 99, 12, 11, 0, 10].map((masterLocationId, i) => ({
    employeeId: i + 1, masterLocationId, masterLocationName: ['Old name', 'West', 'Closed', 'East', '', 'West'][i],
    locations, version: i === 5 ? null : 'v' + i,
  }))
  const state = [], writes = [], exports = {}
  let cursor
  const react = {
    useRef: current => ({ current }),
    useState(initial) {
      const i = cursor++
      if (!(i in state)) state[i] = initial
      return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value }]
    },
  }
  new Function('exports', 'require', source)(exports, path => ({
    react, 'react/jsx-runtime': jsx, antd: { Button: 'Button', Table: 'Table', Space: 'Space', Alert: 'Alert' },
    '@ant-design/icons': { EnvironmentOutlined: 'Icon' }, './SearchSelect': { default: 'SearchSelect' },
    '../services/payslipService': { savePayslipLocations: async (draft, rows) => {
      writes.push({ draft, rows })
      return { ok: true, data: { payRunId: run.id, clientId: 7, payPeriod: run.payPeriod, savedCount: 2, masterChanges: 1 } }
    } },
  })[path])
  const render = () => {
    cursor = 0
    return exports.default({ run, issues, onSaving() {}, onSaved() {} })
  }
  const table = () => find(render(), 'Table')
  const field = row => table().columns[2].render(null, row).props
  const primary = () => find(render(), 'Button', props => props.type === 'primary')
  assert.deepEqual(issues.map(row => field(row).value), [10, undefined, undefined, 11, undefined, undefined])
  field(issues[3]).onChange('')
  field(issues[1]).onChange('11')
  primary().onClick()
  assert.deepEqual(table().dataSource.map(row => row.employeeId), [1, 2])
  find(render(), 'Button', props => props.children === 'Back').onClick()
  assert.deepEqual(issues.map(row => field(row).value), [10, 11, undefined, undefined, undefined, undefined])
  primary().onClick()
  assert.equal(writes.length, 0)
  primary().onClick()
  await Promise.resolve()
  assert.deepEqual(writes, [{ draft: run, rows: [
    { employeeId: 1, workLocationId: 10, version: 'v0' },
    { employeeId: 2, workLocationId: 11, version: 'v1' },
  ] }])
})
