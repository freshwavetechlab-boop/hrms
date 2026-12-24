import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/PayRunBillingTable.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function mount(status = 'Draft') {
  let result, cleanup, called
  const run = { id: 137, clientId: 7, payPeriod: '2026-11', status }
  const exports = {}
  const react = {
    useState: value => value === 0 ? [0, () => {}] : [result, value => { result = value }],
    useEffect: effect => { cleanup ??= effect() },
  }
  const services = { runReportResult: (...args) => new Promise(resolve => { called = { args, resolve } }) }
  new Function('exports', 'require', source)(exports, path => ({
    react, 'react/jsx-runtime': jsx, antd: { Alert: 'Alert', Button: 'Button' }, './DataTable': { default: 'Table' },
    '../services/reportingService': services, '../utils/salary': { money: amount => String(amount) },
  })[path])
  const render = () => exports.default({ run })
  render()
  return { render, called, cleanup, rows: async rows => {
    called.resolve({ ok: true, data: { columns: Object.keys(rows[0]), rows } })
    await Promise.resolve()
    return render()
  } }
}

const row = { 'Pay Run Id': 137, 'Pay Period': '2026-11', 'Employee Code': 'EMP1', 'GST Amount': 180, 'Final Billable Amount': 1180 }
test('billing uses the reviewed client, period and exact run even before approval', async () => {
  const h = mount()
  assert.deepEqual(h.called.args.slice(0, 3), ['client-billing-report', 7, { month: '2026-11', payRunId: 137 }])
  const { props } = (await h.rows([row])).props.children
  assert.deepEqual(props.rows, [row])
  assert.equal(props.columns.find(column => column.label === 'GST Amount').value(row), 180)
  assert.match(props.exportFileName, /7-2026-11-run-137/)
})

test('no billing reads for uncalculated runs and discarded reads cannot replace the table', async () => {
  for (const status of ['Failed', 'AwaitingProcessing', 'Processing', 'Queued']) assert.equal(mount(status).called, undefined)
  const h = mount()
  h.cleanup()
  assert.equal(h.called.args[3].signal.aborted, true)
  assert.equal((await h.rows([row])).props.role, 'status')
})

test('rejects unexpected pay runs or months without showing or exporting other data', async () => {
  for (const patch of [{ 'Pay Run Id': 138 }, { 'Pay Period': '2026-10' }]) {
    const result = await mount().rows([row, { ...row, ...patch }])
    assert.equal(result.type, 'Alert')
    assert.match(result.props.message, /does not match/)
  }
})
