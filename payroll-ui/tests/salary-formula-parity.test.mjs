import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const modules = new Map()
function load(name) {
  if (modules.has(name)) return modules.get(name)
  const exports = {}; modules.set(name, exports)
  const code = ts.transpileModule(readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, path => load(path.replace('./', '')))
  return exports
}
const { evaluatePayrollFormula: evaluate, inspectPayrollFormula, payrollFormulaErrorKind } = load('payrollFormula')
const { validateSalaryTemplateFormula: validate, suggestSalaryTemplateFormula: suggest } = load('salaryTemplateFormulaValidation')
const { calculateSalaryDetails, calculateSalaryTotals } = load('salary')

test('one template switch covers monthly, prorated and dependent amounts while old templates keep paise', () => {
  const { templateRounding, withTemplateRounding } = load('salaryTemplateInput')
  const fresh = { id: 0, lines: [] }
  assert.equal(templateRounding(fresh), 'TemplateRupee')
  assert.equal(templateRounding(withTemplateRounding(fresh, false)), 'TemplatePaise')
  const components = [
    { id: 1, code: 'BASIC', category: 'Earning', formula: '100.50', proRata: true },
    { id: 2, code: 'PHONE', category: 'Earning', formula: '65.4' },
    { id: 3, code: 'PF', category: 'Deduction', formula: 'BASIC_EARNED * 13%' },
    { id: 4, code: 'ER_PF', category: 'Benefit', formula: '65.499' },
  ].map(c => ({ ...c, calculationType: 'Formula', active: true }))
  const original = { id: 17, lines: components.map(c => ({ componentId: String(c.id) })) }
  const calc = template => calculateSalaryDetails(0, components, template, {}, { payrollDays: 30, payableDays: 15 })
  const rounded = calc(withTemplateRounding(original, true))
  assert.deepEqual(rounded.map(r => [r.monthly, r.earned]), [[101, 50], [65, 65], [7, 7], [65, 65]])
  assert.equal(calculateSalaryTotals(rounded, 'earned').net, 108)
  assert.deepEqual(calc(withTemplateRounding(original, false)).map(r => r.earned), [50.25, 65.4, 6.53, 65.50])
  assert.equal(calc(original)[0].monthly, 100.50)
  assert.equal(load('salary').money(32470.42), 'Rs 32,470.42')
})

test('PF inputs use the selected month and employee switch without saving calculated wages', () => {
  const basic = { id: '1', code: 'BASIC', active: true, category: 'Earning', proRata: true, calculationType: 'Formula',
    formula: '(MONTHLY_CTC - IF(PF_INCLUDED, ROUND(MIN(MONTHLY_CTC / 2.13, PF_MONTHLY_CEILING) * 13%, 0), 0)) / 2' }
  const template = { lines: [{ componentId: '1' }] }
  const preview = context => calculateSalaryDetails(41950 * 12, [basic], template, {}, context)[0]
  assert.equal(preview({ pfMonthlyCeiling: 15000 }).pfBased, true)
  assert.equal(preview({ pfMonthlyCeiling: 15000 }).monthly, 20000)
  assert.equal(preview({ pfMonthlyCeiling: 15000, pfIncluded: 0 }).monthly, 20975)
  assert.equal(preview({ pfMonthlyCeiling: 25000 }).monthly, 19695)
  assert.match(preview({}).error, /PF_MONTHLY_CEILING/)
  assert.equal(load('salary').calculateSalaryJson(41950 * 12, [basic], template), '{}')
})

test('Salary Rules edit only the chosen IF branch and preserve the previous formula and other dimension', () => {
  const { employeeRuleBranch, employeeRuleTokens, withEmployeeRule } = load('employeeSalaryRules')
  const old = 'IF(SKILL_IS_TEAM_LEADER, 8000, IF(REVISED_CTC = 0, MONTHLY_CTC, REVISED_CTC) * HARDSHIP_RATE%)'
  const token = 'DESIGNATION_IS_ENGINEER'
  const combined = withEmployeeRule(old, token, 'ROUND(MONTHLY_CTC * 12%, 0)')
  assert.deepEqual(employeeRuleTokens(combined), [token, 'SKILL_IS_TEAM_LEADER'])
  assert.equal(employeeRuleBranch(combined, token).remove(), old)
  const modified = withEmployeeRule(combined, 'SKILL_IS_TEAM_LEADER', '9250')
  assert.equal(modified, combined.replace('8000', '9250'))
  assert.equal(employeeRuleBranch(modified, token).value, 'ROUND(MONTHLY_CTC * 12%, 0)')
  assert.equal(employeeRuleBranch(modified, 'SKILL_IS_TEAM_LEADER').remove(),
    'IF(DESIGNATION_IS_ENGINEER, ROUND(MONTHLY_CTC * 12%, 0), IF(REVISED_CTC = 0, MONTHLY_CTC, REVISED_CTC) * HARDSHIP_RATE%)')
  assert.equal(employeeRuleBranch('IF(SKILL_IS_FIXED, 1, 0) + ROUND(BASIC, 0)', 'SKILL_IS_FIXED'), undefined)
  assert.equal(withEmployeeRule('0', token, '750'), 'IF(DESIGNATION_IS_ENGINEER, 750, 0)')
})

test('employee type halves a daily wage once without changing the skill or the designation', () => {
  const { employeeTypeToken } = load('employeeSkillFormula')
  const { employeeRuleBranch, withEmployeeRule } = load('employeeSalaryRules')
  const token = employeeTypeToken(' Part-Time ')
  assert.equal(token, 'EMPLOYEE_TYPE_IS_PART_TIME')
  assert.equal(employeeTypeToken('Part Time'), token)
  const daily = 'IF(SKILL_IS_SEMI_SKILLED, 933, 1024) * PAYABLE_DAYS'
  const formula = withEmployeeRule(daily, token, '(' + daily + ') / 2')
  assert.equal(employeeRuleBranch(formula, token).remove(), daily)
  const item = { id: '1', code: 'BASIC', category: 'Earning', active: true, proRata: false, calculationType: 'Formula', formula }
  const pay = employmentType => calculateSalaryDetails(120000, [item], { lines: [{ componentId: '1' }] }, {}, {
    payrollDays: 31, payableDays: 21, skillCategory: 'Semi-skilled', designation: 'Gardener', employmentType
  })[0].earned
  assert.equal(pay('Part-Time'), 9796.5)
  assert.equal(pay('Full-Time'), 19593)
  assert.equal(pay(undefined), 19593)
})

test('designation and employee category use distinct flags in Basic Pay and validate both branches', () => {
  const { employeeDesignationToken } = load('employeeSkillFormula')
  const { calculateSalaryTemplateForValidation } = load('salaryTemplateFormulaValidation')
  const token = employeeDesignationToken(' Team Leader ')
  assert.equal(token, 'DESIGNATION_IS_TEAM_LEADER')
  assert.notEqual(token, employeeDesignationToken('Team-Leader'))
  const item = { id: '1', code: 'PAY', category: 'Earning', active: true, proRata: true, calculationType: 'Formula',
    formula: 'IF(SKILL_IS_FIXED, 0, IF(DESIGNATION_IS_TEAM_LEADER, 8000, 1000))' }
  const template = { lines: [{ componentId: '1' }] }
  const pay = (skillCategory, designation) => calculateSalaryDetails(120000, [item], template, {}, { payrollDays: 30, payableDays: 15, skillCategory, designation })[0].earned
  assert.equal(pay('Fixed', 'Team Leader'), 0)
  assert.equal(pay('Regular', 'team leader'), 4000)
  assert.equal(pay('Team Leader', 'Engineer'), 500)
  assert.equal(pay('Regular', undefined), 500)
  const flags = [{ token: 'SKILL_IS_FIXED', meaning: 'Fixed', source: 'Employee category' },
    { token: 'SKILL_IS_REGULAR', meaning: 'Regular', source: 'Employee category' }]
  assert.deepEqual(calculateSalaryTemplateForValidation(template, [item], flags).unknownTokens, [token])
  flags.push({ token, meaning: 'Team Leader', source: 'Designation' })
  assert.deepEqual(calculateSalaryTemplateForValidation(template, [item], flags).rows.map(row => row.monthly), [0, 0, 8000, 1000])
})

test('birthday eligibility is reserved, calculated for the selected month and checked in both Designer branches', () => {
  const { validateSalaryComponent } = load('salaryComponentConfig')
  const { calculateSalaryTemplateForValidation } = load('salaryTemplateFormulaValidation')
  const token = 'BIRTHDAY_MONTH_ELIGIBLE'
  const allowance = { id: '1', code: 'BIRTHDAY_ALLOWANCE', name: 'Birthday allowance', active: true, category: 'Earning',
    proRata: false, calculationType: 'Formula', formula: 'IF(BIRTHDAY_MONTH_ELIGIBLE, 1000, 0)' }
  const deduction = { ...allowance, id: '2', code: 'DEDUCTION', category: 'Deduction', formula: 'BIRTHDAY_ALLOWANCE * 10%' }
  const template = { lines: [{ componentId: '1' }, { componentId: '2' }] }
  const components = [allowance, deduction]
  assert.deepEqual(validateSalaryComponent(allowance, []), [])
  assert.match(validateSalaryComponent({ ...allowance, code: token }, []).join(' '), /reserved/)
  const preview = birthdayMonthEligible => calculateSalaryDetails(0, components, template, {}, { birthdayMonthEligible })
  assert.equal(calculateSalaryTotals(preview(1)).net, 900)
  assert.equal(calculateSalaryTotals(preview(0)).net, 0)
  assert.equal(calculateSalaryTotals(preview()).net, 0)
  assert.ok(preview(1).every(row => row.birthdayBased))
  const legacy = { ...allowance, category: 'Benefit' }
  const cash = calculateSalaryDetails(0, [legacy, deduction], template, {}, { birthdayMonthEligible: 1 })
  assert.equal(calculateSalaryTotals(cash).net, 900)
  assert.equal(legacy.category, 'Benefit')
  assert.deepEqual(calculateSalaryTemplateForValidation(template, components, []).rows.map(r => r.monthly), [0, 0, 1000, 100])
  allowance.formula = 'IF(BIRTHDAY_MONTH_ELIGIBLE, MISSING_TOKEN, 0)'
  assert.ok(calculateSalaryTemplateForValidation(template, components, []).rows.some(r => r.error?.includes('MISSING_TOKEN')))
})

test('month tokens allow same month, next month and December rollover with a profile opt-out', () => {
  const { isBirthdayAllowance } = load('salaryTemplateInput')
  const { validateSalaryComponent } = load('salaryComponentConfig')
  const { calculateSalaryTemplateForValidation } = load('salaryTemplateFormulaValidation')
  const gift = { id: '1', code: 'GIFT', name: 'Birthday allowance', active: true, category: 'Benefit',
    proRata: false, calculationType: 'Formula', formula: 'IF(DOB_MONTH = IF(PAYROLL_MONTH = 12, 1, PAYROLL_MONTH + 1), 750, 0)' }
  const template = { lines: [{ componentId: '1' }] }
  assert.deepEqual(validateSalaryComponent(gift, []), [])
  for (const code of ['DOB_MONTH', 'PAYROLL_MONTH'])
    assert.match(validateSalaryComponent({ ...gift, code }, []).join(' '), /reserved/)
  assert.equal(isBirthdayAllowance(gift), true)
  assert.equal(isBirthdayAllowance({ ...gift, formula: 'IF(PAYROLL_MONTH=12, 500, 0)' }), false)
  const net = (dobMonth, payrollMonth, birthdayAllowanceIncluded = true) => calculateSalaryTotals(
    calculateSalaryDetails(0, [gift], template, {}, { dobMonth, payrollMonth, birthdayAllowanceIncluded })).net
  assert.equal(net(12, 11), 750)
  assert.equal(net(12, 11, false), 0)
  assert.equal(net(11, 11), 0)
  assert.equal(net(1, 12), 750)
  assert.equal(net(0, 12), 0)
  assert.deepEqual(calculateSalaryTemplateForValidation(template, [gift], []).rows.map(row => row.monthly), [0, 0, 750, 750])
  gift.formula = 'IF(DOB_MONTH = PAYROLL_MONTH, 750, 0)'
  assert.equal(net(11, 11), 750)
  assert.equal(net(11, 11, false), 0)
  assert.equal(net(0, 0), 0)
})

test('Basic Pay uses the resolved daily wage once and allows fixed categories without a rate', () => {
  const basic = { id: '1', code: 'BASIC', category: 'Earning', active: true, proRata: true, calculationType: 'Formula',
    formula: 'IF(SKILL_IS_FIXED, 20000, WAGE_RATE * PAYROLL_DAYS / IF(EMPLOYEE_TYPE_IS_PART_TIME, 2, 1))' }
  const row = (skillCategory, employmentType, wageRate) => calculateSalaryDetails(0, [basic], { lines: [{ componentId: '1' }] }, {},
    { payrollDays: 30, payableDays: 15, skillCategory, employmentType, wageRate })[0]
  assert.equal(row('Skilled', 'Full Time', 1024).earned, 15360)
  assert.equal(row('Skilled', 'Part-Time', 1024).earned, 7680)
  assert.equal(row('Fixed', 'Full Time').earned, 10000)
  assert.match(row('Skilled', 'Full Time').error, /WAGE_RATE/)
  const { calculateSalaryJson } = load('salary')
  assert.equal(calculateSalaryJson(0, [basic], { lines: [{ componentId: '1' }] }, { 2: '500' }), '{"2":"500"}')
})

test('Employee Master Basic Pay uses the selected employee category with the same half-month calculation as payroll', () => {
  const component = { id: '1', code: 'BASIC', active: true, category: 'Earning', proRata: true, calculationType: 'Formula',
    formula: 'MONTHLY_CTC * IF(SKILL_IS_SKILLED, 13%, IF(SKILL_IS_SEMI_SKILLED, 14%, 5%))' }
  const deduction = { ...component, id: '2', code: 'DEDUCTION', category: 'Deduction', formula: 'BASIC * 10%' }
  const template = { lines: [{ componentId: '1' }, { componentId: '2' }] }
  const rows = skillCategory => calculateSalaryDetails(120000, [component, deduction], template, {}, { payrollDays: 30, payableDays: 15, skillCategory })
  assert.equal(rows('Skilled')[0].earned, 650)
  for (const label of ['Semi-skilled', 'Semi Skilled', 'Semiskilled', 'Semi–Skilled']) assert.equal(rows(label)[0].earned, 700)
  assert.equal(rows('Highly skilled')[0].earned, 250)
  assert.ok(rows('Skilled').every(row => row.categoryBased))
  assert.match(rows('')[0].error, /employee category/i)
  const { employeeSkillToken } = load('employeeSkillFormula')
  const categories = ['Semi-skilled', 'A-B', 'A B', 'A_B', 'श्रेणी', 'LABEL A']
  assert.equal(new Set(categories.map(employeeSkillToken)).size, categories.length)
})

test('Basic Pay estimate uses payable-day earnings, payroll formulas and fixed non-prorated amounts', () => {
  const component = (id, code, category, calculationType, value, proRata = false) => ({ id, code, category, calculationType, value, proRata, active: true })
  const components = [component('1', 'BASIC', 'Earning', 'Fixed Amount', '30000', true),
    component('2', 'WAGES', 'Earning', 'Daily Rate', '100'),
    component('3', 'PHONE', 'Earning', 'Fixed Amount', '1000'),
    component('4', 'PF', 'Deduction', 'Formula', 'BASIC_EARNED*12%')]
  const template = { lines: components.map(({ id }) => ({ componentId: id })) }
  const rows = days => calculateSalaryDetails(0, components, template, { '1': '36000' }, { payrollDays: 30, payableDays: days })
  assert.equal(calculateSalaryTotals(rows(22.5), 'earned').net, 27010)
  assert.equal(calculateSalaryTotals(rows(22.5)).net, 36760)
  assert.equal(calculateSalaryTotals(rows(0), 'earned').net, 1000)
  assert.equal(calculateSalaryTotals(rows(30), 'earned').net, 35680)
})
test('employee daily rate zero takes precedence while a blank override uses the template rate', () => {
  const component = { id: '1', code: 'WAGES', calculationType: 'Daily Rate', category: 'Earning', value: '450', active: true }
  const calculate = overrides => calculateSalaryDetails(0, [component], { lines: [{ componentId: '1' }] }, overrides)[0]
  assert.equal(calculate({ '1': 0 }).monthly, 0)
  assert.equal(calculate({ '1': '' }).dailyRate, 450)
  assert.equal(calculate({}).monthly, 13500)
  component.value = '0'
  assert.match(calculate({}).error, /positive configured rate/i)
})
const cases = JSON.parse(readFileSync(new URL('./fixtures/salary-formula-parity.json', import.meta.url), 'utf8'))
for (const fixture of cases) test(`native payroll parity: ${fixture.name}`, () => {
  assert.ok(Math.abs(evaluate(fixture.formula, fixture.values) - fixture.expected) < 1e-8)
  assert.deepEqual(validate(fixture.formula, new Set(Object.keys(fixture.values))), [])
})
test('IF does not resolve its unused input or calculate its unused division', () => {
  assert.equal(evaluate('IF(TRUE,8,MISSING_VALUE)', {}), 8)
  assert.equal(evaluate('IF(1=1,8,1/0)', {}), 8)
  assert.throws(() => evaluate('IF(FALSE,8,MISSING_VALUE)', {}), /Unknown or unresolved/)
})
test('IFERROR catches only numeric calculation errors and not missing inputs', () => {
  assert.equal(evaluate('IFERROR(1/0,7)', {}), 7)
  assert.equal(evaluate('IFERROR(ROUND(1,9),7)', {}), 7)
  assert.throws(() => evaluate('IFERROR(MISSING,7)', {}), /Unknown or unresolved/)
  assert.throws(() => evaluate('IFERROR(UNSUPPORTED(1),7)', {}), /Unsupported native/)
})
test('syntax analysis is non-evaluating and retains all branch dependencies', () => {
  assert.deepEqual(inspectPayrollFormula('IF(BASIC_MONTHLY>21000,0,BASIC_EARNED*0.75%)').variables, ['BASIC_MONTHLY', 'BASIC_EARNED'])
  assert.deepEqual(inspectPayrollFormula('IF(1=0,1/0,HRA)').variables, ['HRA'])
  assert.deepEqual(validate('IF(1=1,0,MISSING)', new Set()), ['Unknown value: MISSING.'])
})
test('real invalid conditional syntax and wrong function arity remain blocking', () => {
  for (const text of ['IF(BASIC>1,2,3', 'IF(1,2,3,4)', 'IF(1,,3)', 'MIN()', 'ROUND(1,2,3)', 'IF(1==1,2,3)', 'BASIC!A1', 'Math.random()', '1;2', 'IF(1,2,UNSUPPORTED(3))']) assert.ok(validate(text, new Set(['BASIC'])).length > 0, text)
})
test('a premature IF bracket can be reviewed without changing the threshold, rates or operands', () => {
  const known = new Set(['BASIC', 'VDA'])
  for (const operator of ['*', '\\*']) {
    const entered = `If(BASIC + VDA)>=25000,125,(BASIC+VDA)${operator}0.5%`
    assert.ok(validate(entered, known).length, 'the typed formula must still be blocked')
    const hint = suggest(entered, known)
    assert.ok(hint?.message.trim())
    const corrected = hint.formula
    assert.ok(corrected, 'offer a validated correction for the typed formula')
    assert.deepEqual(validate(corrected, known), [])
    assert.deepEqual(inspectPayrollFormula(corrected).variables, ['BASIC', 'VDA'])
    for (const [basic, vda, expected] of [[10000, 10000, 100], [24000, 1000, 125], [27000, 3000, 125]]) {
      assert.equal(evaluate(corrected, { BASIC: basic, VDA: vda }), expected)
    }
  }
})
test('a valid nested IF is kept as typed, and ambiguous IF input never gets a guessed branch', () => {
  const known = new Set(['BASIC', 'VDA'])
  const valid = 'IF(BASIC>=25000,125,IF(VDA>0,(BASIC+VDA)*0.5%,0))'
  assert.deepEqual(validate(valid, known), [])
  assert.equal(suggest(valid, known), undefined)
  for (const entered of ['IF(BASIC + VDA)>=25000,125,', 'IF(BASIC + VDA)>=25000,125,0,7',
    'IF(BASIC + UNKNOWN)>=25000,125,0', 'IF(BASIC + VDA)>=25000,125,NOT_SUPPORTED(0)']) {
    assert.ok(validate(entered, known).length, entered)
    assert.ok(!suggest(entered, known)?.formula, entered)
  }
})
test('common pasted operators and IF separators offer parser-checked equivalents', () => {
  const known = new Set(['BASIC'])
  for (const [entered, expected] of [
    [String.raw`BASIC\*0.5%`, [100, 125]],
    ['IF(BASIC==25000,125,0)', [0, 125]],
    ['IF(BASIC>=25000;125;0)', [0, 125]],
  ]) {
    assert.ok(validate(entered, known).length)
    const corrected = suggest(entered, known)?.formula
    assert.ok(corrected, entered)
    assert.deepEqual(validate(corrected, known), [])
    assert.deepEqual([20000, 25000].map(BASIC => evaluate(corrected, { BASIC })), expected)
  }
})
test('top-level booleans are not silently returned as monetary output', () => {
  for (const text of ['TRUE', 'FALSE', '1=1', 'AND(TRUE,FALSE)', 'IF(FALSE,1)']) assert.throws(() => evaluate(text, {}), /must be numeric/)
  assert.equal(evaluate('IF(AND(TRUE,FALSE),1,0)', {}), 0)
})

test('missing or extra brackets give one-based positions and explicit, validated fixes for simple typos', () => {
  const known = new Set(['BASIC', 'VDA'])
  for (const [typed, corrected, position] of [
    ['MIN(BASIC,25000', 'MIN(BASIC,25000)', 4],
    ['=MAX(BASIC,VDA))', '=MAX(BASIC,VDA)', 16],
    ['IF(BASIC>0,125,0', 'IF(BASIC>0,125,0)', 3],
  ]) {
    const hint = suggest(typed, known)
    assert.match(hint.message, new RegExp('position ' + position + '\\b'))
    assert.equal(hint.formula, corrected)
    assert.deepEqual(validate(corrected, known), [])
    assert.equal(suggest(corrected, known), undefined)
  }
})
test('ambiguous bracket placement or incompletely typed arguments offer a diagnostic without rewriting amounts', () => {
  const known = new Set(['BASIC', 'VDA'])
  for (const typed of [
    'MIN(BASIC,25000*0.5%', 'BASIC+VDA)*5', 'BASIC-VDA+5)', 'MAX(BASIC,SUM(1,2,3)',
    'IF(BASIC>0,125', 'MAX(', 'IF(BASIC>0,125,', 'ROUND(MAX(BASIC,125',
    'MAX(OUTSIDE_THIS_TEMPLATE,125',
  ]) {
    const hint = suggest(typed, known)
    assert.match(hint.message, /bracket.*position|position.*bracket/i, typed)
    assert.equal(hint.formula, undefined, typed)
  }
})
test('bracket and parser diagnostics still work before the token catalogue arrives', () => {
  assert.equal(suggest('MAX(BASIC,VDA)'), undefined)
  assert.match(suggest('MAX(BASIC,VDA').message, /position 4/)
  assert.equal(suggest('MAX(BASIC,VDA').formula, undefined)
  assert.match(suggest('BASIC VDA').message, /syntax/i)
})
test('native formula size/depth/argument limits are retained in preview', () => {
  for (const text of ['1'.repeat(4097), '('.repeat(65) + '1' + ')'.repeat(65), 'SUM(' + Array(257).fill('1').join(',') + ')', Array(513).fill('1').join('+')]) assert.throws(() => inspectPayrollFormula(text))
})
test('errors distinguish incomplete inputs from invalid syntax and arithmetic', () => {
  for (const [text, kind] of [['MISSING', 'unresolved'], ['1/0', 'arithmetic'], ['IF(1,,0)', 'syntax'], ['TRUE', 'result-type']]) {
    try { evaluate(text, {}); assert.fail('Expected error') } catch (error) { assert.equal(payrollFormulaErrorKind(error), kind) }
  }
})
test('a valid source conditional does not create false ESIC and dependent-value errors', () => {
  const components = [
    { id: '1', code: 'BASIC', active: true, calculationType: 'Fixed Amount', category: 'Earning', value: '18000', proRata: true, priority: 1 },
    { id: '2', code: 'ESIC', active: true, calculationType: 'Formula', category: 'Deduction', formula: 'IF(BASIC_MONTHLY>21000,0,BASIC_EARNED*0.75%)', proRata: false, priority: 2 },
    { id: '3', code: 'ESIC_DEPENDENCY', active: true, calculationType: 'Formula', category: 'Information', formula: 'ESIC+1', proRata: false, priority: 3 },
  ]
  const structure = { lines: components.map(c => ({ componentId: c.id, value: c.formula || c.value })) }
  const rows = calculateSalaryDetails(0, components, structure, {}, { payrollDays: 30, payableDays: 15 })
  assert.equal(rows[0].earned, 9000)
  assert.equal(rows[1].monthly, 67.5)
  assert.equal(rows[2].monthly, 68.5)
  assert.ok(rows.every(row => !row.error))
})

test('GROSS uses payable earnings, including a gross-percentage earning, without a CTC target', () => {
  const components = [
    { id: '1', code: 'FEE', category: 'Deduction', calculationType: 'Formula', value: 'GROSS*10%', active: true },
    { id: '2', code: 'BASIC', category: 'Earning', calculationType: 'Formula', value: 'GROSS*50%', active: true },
    { id: '3', code: 'ALLOWANCE', category: 'Earning', calculationType: 'Fixed Amount', value: '20000', active: true, proRata: true },
  ]
  const template = { lines: components.map(({ id }) => ({ componentId: id })) }
  const rows = calculateSalaryDetails(0, components, template, {}, { payrollDays: 30, payableDays: 15 })
  assert.equal(calculateSalaryTotals(rows, 'earned').gross, 20000)
  assert.equal(rows.find(row => row.component.code === 'BASIC').earned, 10000)
  assert.equal(rows.find(row => row.component.code === 'FEE').earned, 2000)
  Object.assign(components[2], { calculationType: 'Formula', value: 'GROSS-BASIC', proRata: false })
  assert.ok(calculateSalaryDetails(0, components, template).some(row => row.error?.includes('independent')))
})

test('gross-based Basic reconciles percentage allowances to payslip precision', () => {
  const components = [['BASIC', 'GROSS*50%'], ['HRA', 'BASIC*0.4'], ['MED_ALLOW', '1250'],
    ['OTHER_ALLOW', '0'], ['STAT_BONUS', 'BASIC*8.33%'], ['TEL_ALLOW', 'IF(BASIC>21000,2000,1000)']]
    .map(([code, value]) => ({ id: code, code, value, category: 'Earning', calculationType: 'Formula', active: true }))
  const template = { lines: components.map(component => ({ componentId: component.id })) }
  for (const [other, gross, basic] of [[0, 8709.11, 4354.56], [12251, 60000, 30000]]) {
    const rows = calculateSalaryDetails(62200 * 12, components, template, { OTHER_ALLOW: other })
    assert.ok(rows.every(row => !row.error), rows.find(row => row.error)?.error)
    assert.equal(rows[0].earned, basic)
    assert.equal(Math.round(calculateSalaryTotals(rows, 'earned').gross * 100), gross * 100)
  }
  const branching = [{ ...components[0], value: 'IF(GROSS<100,99.99,100)' }]
  assert.match(calculateSalaryDetails(0, branching, { lines: [template.lines[0]] })[0].error, /independent/)
})
