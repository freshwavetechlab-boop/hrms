import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'

function evaluate(file, dependencies = {}) {
  const input = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, name => dependencies[name])
  return exports
}

const { default: Preview } = evaluate('components/EmployeeBasicPayHistoryPreview.tsx', {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  antd: {
    Alert: ({ message, description, action }) => jsxRuntime.jsxs('header', { children: [message, description, action] }),
    Button: ({ children, onClick }) => jsxRuntime.jsx('button', { onClick, children }),
  },
  '../shared/json': evaluate('shared/json.ts'),
  '../utils/salaryTemplateContext': evaluate('utils/salaryTemplateContext.ts'),
})

const record = {
  id: 2, employeeId: 5, clientId: 11, infotypeCode: '0008', effectiveFrom: '2025-01-01T00:00:00', effectiveTo: '2025-03-31T00:00:00',
  dataJson: JSON.stringify({ SalaryStructureId: 13, AnnualCtc: '120000.25', SalaryComponents: { 42: 991.1255, HARDSHIP: 0, 99: '450.8234' } }),
}
const components = [
  { id: 42, code: 'TEL', name: 'Telephone', calculationType: 'Formula', formula: 'BASIC*0.35' },
  { id: 43, code: 'HARDSHIP', name: 'Hardship', calculationType: 'Flat' },
  { id: 44, code: 'NEW', name: 'Added later', calculationType: 'Flat' },
]
const render = templates => renderToStaticMarkup(React.createElement(Preview, { record, templates, components, onBack: () => {} }))

test('Basic Pay defaults PF to included and respects saved exclusions and preview changes', () => {
  const { default: Include } = evaluate('components/EmployeePfApplicability.tsx', {
    'react/jsx-runtime': jsxRuntime, '../shared/json': evaluate('shared/json.ts'),
    antd: { Checkbox: ({ checked }) => checked ? 'ON' : 'OFF' },
  })
  const renderInclude = (personalJson, change) => renderToStaticMarkup(React.createElement(Include, { personalJson, change }))
  assert.equal(renderInclude('{}'), 'ON')
  assert.equal(renderInclude('{"pfApplicable":false}'), 'OFF')
  assert.equal(renderInclude('{"pfApplicable":false}', { applicable: true }), 'ON')
  assert.equal(renderInclude('{}', { applicable: false }), 'OFF')
})

test('Basic Pay and worksheet keep a zero template value ahead of the master formula', () => {
  const { salaryRuleExpression } = evaluate('utils/salaryTemplateInput.ts')
  assert.equal(salaryRuleExpression({ value: 0 }, components[0]), '0')
  assert.equal(salaryRuleExpression({ formula: ' ', value: '0' }, components[0]), '0')
  assert.equal(salaryRuleExpression({ formula: 'BASIC * 12%', value: '0' }, components[0]), 'BASIC * 12%')
  assert.equal(salaryRuleExpression({}, components[0]), 'BASIC*0.35')
})

test('Basic Pay history shows exact saved amounts without current formulas or unsaved template lines', () => {
  const markup = render([{ id: 13, name: 'Previous template', clientId: '11', active: false, lines: [{ componentId: '44' }] }])
  for (const expected of ['Previous template', '2025-01-01 to 2025-03-31', '120000.25', 'Telephone', '991.1255', 'Hardship', 'Rs 0', '99', '450.8234', 'Read-only', 'Back to current Basic Pay']) {
    assert.ok(markup.includes(expected), expected)
  }
  assert.doesNotMatch(markup, /Added later|BASIC\*0.35|<input/)
})

test('Basic Pay history keeps saved components visible when the template is unavailable to the client', () => {
  const markup = render([{ id: 13, name: 'Another client template', clientId: '12' }])
  assert.match(markup, /Template #13/)
  assert.match(markup, /Saved component/)
  assert.match(markup, /450\.8234/)
  assert.doesNotMatch(markup, /Another client template/)
})

// Render the actual editor and row actions with the data table and inputs isolated.
const page = ts.createSourceFile('EmployeePage.tsx', readFileSync(new URL('../src/pages/EmployeePage.tsx', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const editorSource = page.statements.filter(node => ts.isFunctionDeclaration(node)
  && ['SalaryProfileEditor', 'InfotypeHistory', 'refId'].includes(node.name?.text)).map(node => node.getText(page)).join('\n')
const controls = {
  useState: React.useState, ...evaluate('shared/json.ts'), employeeInfotypes: [], infotypeHistoryColumns: () => [],
  employeeSalaryInputFields: () => [{ code: 'SALARY_INPUT:42', label: 'Telephone' }],
  EmployeeCtcInput: ({ annualCtc }) => String(annualCtc), BasicPayAmountInput: ({ value }) => value,
  Select: ({ value }) => 'Template ' + value, F: ({ l, children }) => jsxRuntime.jsxs('label', { children: [l, children] }),
  Button: ({ children, disabled }) => jsxRuntime.jsx('button', { disabled, children }),
  Alert: ({ message }) => message, dateText: value => value, statusRank: () => 0,
  DataTable: ({ rows, actions }) => rows.map(row => React.createElement('div', { key: row.id }, actions(row))),
}
const editorJs = ts.transpileModule(editorSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const { SalaryProfileEditor, InfotypeHistory } = new Function('exports', 'require', ...Object.keys(controls),
  editorJs + '\nreturn { SalaryProfileEditor, InfotypeHistory }')({}, () => jsxRuntime, ...Object.values(controls))
const employee = { id: 5, clientId: 11, annualCtc: 320000 }
const editor = row => renderToStaticMarkup(React.createElement(SalaryProfileEditor, {
  employee, row, templates: [{ id: 13, active: true }], components, history: [],
}))

test('Basic Pay edits the selected dated salary and blocks saving backwards legacy dates', () => {
  const html = editor(record)
  for (const value of ['Edit salary profile', '2025-01-01', '2025-03-31', 'Template 13', '120000.25', '991.1255', 'Save profile'])
    assert.ok(html.includes(value), value)
  assert.doesNotMatch(html, /320000|disabled/)
  assert.match(editor({ ...record, effectiveTo: '2024-12-31' }), /disabled=""[^>]*>Save profile/)
})

test('Basic Pay offers Edit for ordinary rows and View only for closed imports', () => {
  const html = renderToStaticMarkup(React.createElement(InfotypeHistory, {
    employee, infotypeCode: '0008', onEditSalary() {},
    infotypes: [record, { ...record, id: 3, actionType: 'Closed Excel Salary' }, { ...record, id: 4, actionType: 'Salary Template Revision' }],
  }))
  assert.deepEqual(html.match(/<button>\w+<\/button>/g), ['<button>Edit</button>', '<button>View</button>'])
  assert.doesNotMatch(html, /Apply/)
})
