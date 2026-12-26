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

test('Salary Profile drawer lists the full template but previews only the chosen profile inputs', () => {
  const { profileBreakdown } = evaluate('components/SalaryProfileDrawer.tsx', {
    '../shared/json': evaluate('shared/json.ts'),
    '../utils/employeeCtc': evaluate('utils/employeeCtc.ts'),
    '../utils/employeeSalaryImport': evaluate('utils/employeeSalaryImport.ts', {
      './salaryTemplateInput': evaluate('utils/salaryTemplateInput.ts'),
    }),
  })
  const employee = { salaryStructureId: '99', salaryComponents: { 42: 50000 }, annualCtc: 750000 }
  const templates = [{ id: 13, active: true, name: 'Prior template', lines: [
    { componentId: '42', formula: '0' }, { componentId: '43', formula: '0' }, { componentId: '45', formula: 'TEL*12%' },
  ] }]
  const props = { employee, templates, components: [
    ...components.map(c => ({ ...c, active: true })),
    { id: 45, name: 'Staff share', code: 'CUSTOM_SHARE', active: true, category: 'Deduction', calculationType: 'Formula', statutoryType: 'PF Employee' },
  ] }
  const historical = profileBreakdown({ ...props, row: { ...record, status: 'Historical' } })
  assert.equal(historical.payPeriod, '2025-03')
  assert.equal(historical.annual, 120000.25)
  assert.equal(historical.hasPf, true)
  assert.deepEqual(historical.inputs, { 42: 991.1255, 43: 0 })
  assert.deepEqual(historical.items.map(item => [item.key, item.amount]), [['42', 991.1255], ['43', 0], ['45', undefined], ['99', 450.8234]])
  const scheduled = profileBreakdown({ ...props, row: { ...record, status: 'Scheduled',
    dataJson: JSON.stringify({ salaryStructureId: '13', annualCtc: 600000, salaryComponents: '{"42":1234}' }) } })
  assert.equal(scheduled.payPeriod, '2025-01')
  assert.deepEqual(scheduled.inputs, { 42: 1234 })
  assert.equal(scheduled.monthly, 50000)
  const empty = profileBreakdown({ ...props, row: { ...record, status: 'Historical', dataJson: '{}' } })
  assert.deepEqual(empty.items, [])
  assert.equal(empty.template, undefined)
})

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

test('Salary Profile and Basic Pay share the same deduction defaults, PF detection and ceiling lock', () => {
  const { isPfDeduction, canChangeEmployeePf, readEmployeeDeductions } = evaluate('components/EmployeePfApplicability.tsx', {
    '../shared/json': evaluate('shared/json.ts'),
  })
  assert.equal(isPfDeduction({ code: 'CUSTOM_SHARE', statutoryType: 'PF Employee' }), true)
  assert.equal(isPfDeduction({ code: 'EPF', statutoryType: 'None' }), true)
  assert.equal(isPfDeduction({ code: 'MED_DED', statutoryType: 'None' }), false)
  const inputs = value => [{ name: 'PF_MONTHLY_CEILING', value: 25000 }, { name: 'PF_MONTHLY_WAGE', value }]
  assert.equal(canChangeEmployeePf(), false)
  assert.equal(canChangeEmployeePf(inputs(18810)), false)
  assert.equal(canChangeEmployeePf(inputs(25000)), false)
  assert.equal(canChangeEmployeePf(inputs(25001)), true)
  assert.deepEqual(readEmployeeDeductions('{}'), {})
  assert.deepEqual(readEmployeeDeductions('{"statutoryDeductions":{"3":false,"PT":true}}'), { 3: false, PT: true })
})

test('birthday inclusion follows the formula and saves only the employee choice', async () => {
  const { isBirthdayAllowance } = evaluate('utils/salaryTemplateInput.ts')
  const gift = { category: 'Benefit', code: 'CUSTOM', calculationType: 'Formula', formula: 'BIRTHDAY_MONTH_ELIGIBLE * 750' }
  assert.equal(isBirthdayAllowance(gift), true)
  assert.equal(isBirthdayAllowance({ ...gift, category: 'Earning' }), true)
  assert.equal(isBirthdayAllowance(gift, { formula: '0' }), false)
  assert.equal(isBirthdayAllowance({ ...gift, category: 'Deduction' }), false)
  const calls = []
  const { saveBirthdayAllowance } = evaluate('services/settingsService.ts', {
    './apiClient': { postJson: (url, body) => calls.push({ url, body }) },
  })
  await saveBirthdayAllowance(5, 11, false)
  await saveBirthdayAllowance(5, 11, true)
  assert.deepEqual(calls, [false, true].map(included => ({
    url: '/api/employees?infotypeCode=0008&birthdayAllowanceIncluded=' + included, body: { id: 5, clientId: 11 },
  })))
})

test('drawer updates only the selected deduction without reposting a salary profile', async () => {
  const calls = []
  const { saveEmployeeDeduction } = evaluate('services/settingsService.ts', {
    './apiClient': { postJson: (url, body) => calls.push({ url, body }) },
  })
  await saveEmployeeDeduction(5, 11, 'PF', false)
  await saveEmployeeDeduction(5, 11, '42', true)
  await saveEmployeeDeduction(5, 11, 'PT', false)
  assert.ok(calls.every(call => call.url === '/api/employees?infotypeCode=0008&deductionOnly=true'))
  assert.deepEqual(calls.map(call => call.body), [
    { id: 5, clientId: 11, pfApplicabilityChange: { applicable: false } },
    { id: 5, clientId: 11, statutoryDeductionChanges: { 42: true } },
    { id: 5, clientId: 11, statutoryDeductionChanges: { PT: false } },
  ])
})

test('only editable monthly tax deductions on the active salary card allow direct TDS edits', () => {
  const { profileBreakdown } = evaluate('components/SalaryProfileDrawer.tsx', {
    '../shared/json': evaluate('shared/json.ts'),
    '../utils/employeeCtc': evaluate('utils/employeeCtc.ts'),
    '../utils/employeeSalaryImport': evaluate('utils/employeeSalaryImport.ts', {
      './salaryTemplateInput': evaluate('utils/salaryTemplateInput.ts'),
    }),
  })
  const tax = { code: 'WITHHOLDING', name: 'Income Tax', category: 'Deduction', statutoryType: 'TDS', active: true, calculationType: 'Fixed Amount' }
  const components = [
    { ...tax, id: 42 }, { ...tax, id: 43, code: 'PT', statutoryType: 'Professional Tax' },
    { ...tax, id: 44, calculationType: 'Formula', formula: 'BASIC * 0.1' },
    { ...tax, id: 45, category: 'Earning' }, { ...tax, id: 46, calculationType: 'Daily Rate' },
  ]
  const templates = [{ id: 13, active: true, lines: components.map(c => ({ componentId: String(c.id) })) }]
  const breakdown = (status, actionType) => profileBreakdown({ employee: {}, row: { ...record, status, actionType }, templates, components })
  for (const action of ['Salary Profile', 'Recurring Salary Input']) {
    const profile = breakdown('Active', action)
    assert.deepEqual([...profile.editableTds], ['42'])
    assert.equal(profile.inputs['42'], 991.1255)
    assert.equal(breakdown('Historical', action).editableTds.size, 0)
    assert.equal(breakdown('Scheduled', action).editableTds.size, 0)
  }
  assert.equal(breakdown('Active', 'Closed Excel Salary').editableTds.size, 0)
})

test('TDS quick edit only posts the selected component and profile with the expected input', async () => {
  const calls = []
  const { saveSalaryProfileTds } = evaluate('services/settingsService.ts', {
    './apiClient': { postJson: (url, body) => calls.push({ url, body }) },
  })
  const change = { clientId: 11, profileId: -9, templateId: '13', componentId: '42', expectedAmount: 991.1255, amount: 0 }
  await saveSalaryProfileTds(5, change)
  assert.deepEqual(calls, [{ url: '/api/employees/5/salary-profiles/tds', body: change }])
})

test('PF capping inherits the template switch and returning to it clears only the employee override', () => {
  const { EmployeePfCapping } = evaluate('components/EmployeePfApplicability.tsx', {
    'react/jsx-runtime': jsxRuntime, '../shared/json': evaluate('shared/json.ts'),
    antd: { Switch: props => { toggle = props; return null } },
  })
  let toggle, change
  const render = (templateCap, personalJson = '{}') => renderToStaticMarkup(React.createElement(EmployeePfCapping, {
    templateCap, personalJson, change, onChange: next => { change = next },
  }))
  for (const cap of [true, false]) {
    change = undefined
    assert.match(render(cap), /Follow Template/)
    assert.equal(toggle.checked, cap)
    toggle.onChange(!cap)
    assert.deepEqual(change, { enabled: !cap })
    assert.match(render(cap), /Employee/)
    assert.equal(toggle.checked, !cap)
    toggle.onChange(cap)
    assert.equal(change, undefined)
    const saved = JSON.stringify({ pfCappingEnabled: !cap })
    assert.match(render(cap, saved), /Employee/)
    assert.equal(toggle.checked, !cap)
    toggle.onChange(cap)
    assert.deepEqual(change, { enabled: null })
    assert.match(render(cap, saved), /Follow Template/)
    assert.equal(toggle.checked, cap)
  }
})

test('PF toggle follows statutory type even with custom component codes and legacy formula defaults', () => {
  const { templatePfCapping } = evaluate('utils/salaryTemplateInput.ts')
  const template = { id: 17, lines: [{ componentId: '77', formula: 'MIN(WAGES,18000)*12%' }] }
  const custom = { active: true, id: 77, code: 'CUSTOM_SHARE', statutoryType: 'PF Employer' }
  assert.equal(templatePfCapping(template, [custom]), true)
  assert.equal(templatePfCapping({ ...template, pfCappingEnabled: false }, [custom]), false)
  assert.equal(templatePfCapping(template, [{ ...custom, code: 'PF', statutoryType: 'None' }]), false)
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
