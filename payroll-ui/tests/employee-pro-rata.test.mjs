import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

function load(file, dependencies = {}) {
  const input = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, name => dependencies[name])
  return exports
}

const helpers = load('utils/salaryTemplateInput.ts')
const { employeeProration, withProRataChange } = load('utils/employeeProRata.ts', { '../shared/json': load('shared/json.ts') })
const { EmployeeProRata } = load('components/EmployeeProRata.tsx', {
  'react/jsx-runtime': jsx, '../utils/salaryTemplateInput': helpers,
  antd: { Switch: props => jsx.jsx('button', { role: 'switch', 'aria-checked': props.checked, disabled: props.disabled }) },
})
const phone = { id: 12, active: true, category: 'Earning', name: 'Phone', calculationType: 'Formula', formula: '1000', proRata: true }
const props = { component: phone, month: '2026-11', line: { componentId: '12' } }
const render = values => renderToStaticMarkup(React.createElement(EmployeeProRata, { ...props, ...values }))

test('Basic Pay and profile switch inherit component then line, and can resume following the template', () => {
  assert.match(render({}), /aria-checked="true"/)
  assert.match(render({ line: { componentId: '12', proRataOverride: 'false' } }), /aria-checked="false"/)
  assert.match(render({ override: false }), /Use template/)
  assert.match(render({ disabled: true }), /disabled/)
  let change
  const element = EmployeeProRata({ ...props, onChange: value => { change = value } })
  const toggle = element.props.children.find(child => typeof child.type === 'function')
  toggle.props.onChange(false)
  assert.deepEqual(change, { componentId: '12', fromMonth: '2026-11', enabled: false })
  toggle.props.onChange(true)
  assert.equal(change.enabled, null)
})

test('Employee Edit opens with null or omitted API changes and accepts the first Basic Pay change', () => {
  const json = JSON.stringify({ earningProRata: { 12: { '2026-11': false }, 18: { '2026-10': true } } })
  const change = { componentId: '12', fromMonth: '2026-12', enabled: null }
  for (const changes of [null, undefined, []]) {
    assert.deepEqual(employeeProration('{}', '2026-11', changes), {})
    assert.deepEqual(employeeProration(json, '2026-11', changes), { 12: false, 18: true })
    const pending = withProRataChange(changes, change)
    assert.deepEqual(pending, [change])
    assert.deepEqual(employeeProration(json, '2026-11', pending), { 12: false, 18: true })
    assert.deepEqual(employeeProration(json, '2026-12', pending), { 18: true })
  }
})

test('Pending changes have the same effective month boundaries as stored choices', () => {
  const json = JSON.stringify({ earningProRata: { 12: { '2026-11': false, '2027-02': true } } })
  const change = { componentId: '12', fromMonth: '2026-12', enabled: null }
  const pending = withProRataChange([{ ...change, enabled: true }], change)
  assert.equal(pending.length, 1)
  assert.deepEqual(employeeProration(json, '2026-10', pending), {})
  assert.deepEqual(employeeProration(json, '2026-11', pending), { 12: false })
  assert.deepEqual(employeeProration(json, '2027-01', pending), {})
  assert.deepEqual(employeeProration(json, '2027-02', pending), { 12: true })
})

test('No switch for deductions, daily rates or already attendance-based earnings', () => {
  for (const rule of [{ category: 'Deduction' }, { calculationType: 'Daily Rate' }, { formula: 'OT_HOURS*10' },
    { formula: 'BASIC_EARNED*0.5' }, { formula: 'WAGE_RATE*PAYROLL_DAYS' }, { formula: 'HARDSHIP_RATE*CTC' }])
    assert.equal(render({ component: { ...phone, ...rule } }), '')
})
