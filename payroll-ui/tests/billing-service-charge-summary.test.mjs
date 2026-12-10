import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/billingComponentOptions.ts', import.meta.url), 'utf8')
const exports = {}
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports)
const summary = exports.billingServiceChargeSummary
const components = [{ code: 'BASIC', name: 'Basic', category: 'Earning' }]
const fee = { lineType: 'Commission', isActive: true, rateType: 'Percent', rateValue: 1.48, baseType: 'Salary Component', matchValue: 'basic' }

test('uses the named component and falls back to its saved code for a retired component', () => {
  assert.equal(summary([fee], components), '1.48% on Basic')
  assert.equal(summary([{ ...fee, matchValue: 'RET_OLD' }], components), '1.48% on RET_OLD')
  assert.equal(summary([fee], [...components, { code: 'BASIC_ALT', name: 'Basic', category: 'Earning' }]), '1.48% on Basic (BASIC)')
})

test('legacy Basic Pay and Billable Salary keep their own basis, including zero percent', () => {
  const legacy = { ...fee, baseType: 'Basic Pay', matchValue: 'Service Charge' }
  assert.equal(summary([legacy], components), '1.48% on Basic')
  assert.equal(summary([legacy], []), '1.48% on Basic Pay')
  assert.equal(summary([{ ...fee, baseType: 'Billable Salary', rateValue: 0 }], components), '0% on Billable Salary')
})

test('reports the percentage on Monthly CTC without a component code', () => {
  assert.equal(summary([{ ...fee, baseType: 'Monthly CTC', matchValue: '' }], []), '1.48% on Monthly CTC')
})

test('counts active commission lines only', () => {
  assert.equal(summary([], components), 'No service charge')
  assert.equal(summary([{ ...fee, isActive: false }, { ...fee, lineType: 'Fixed Charge' }], components), 'No service charge')
  assert.equal(summary([fee, { ...fee, rateValue: 0 }], components), '2 service charge lines')
})

test('distinguishes fixed, actual and custom lines from percentage-based service charges', () => {
  assert.equal(summary([{ ...fee, rateType: 'Fixed', rateValue: 1250.5 }], components), '₹1,250.5 fixed')
  assert.equal(summary([{ ...fee, rateType: 'Actual', baseType: 'Net Pay' }], components), 'Actual Net Pay')
  assert.equal(summary([{ ...fee, baseType: 'Processed Amount' }], components), 'Custom calculation')
  assert.equal(summary([{ ...fee, matchValue: '' }], components), 'Custom calculation')
})

test('invoice items keep codes distinct and preview selected component, service charge and GST names', () => {
  const terms = ['component:BASIC', 'service-charge', 'gst']
  const options = exports.billingInvoiceOptions(components, [], terms)
  assert.equal(exports.billingInvoiceFormulaLabel(terms, options), 'Basic + Service Charge + GST')
  assert.equal(exports.billingInvoiceFormulaLabel(null, options), 'Standard billable total')
  assert.equal(exports.billingInvoiceFormulaLabel(['component:RETIRED', 'gst'], options), 'RETIRED + GST')
  const duplicate = exports.billingInvoiceOptions([...components, { code: 'OTHER', name: 'Basic', category: 'Benefit' }], [], [])
  assert.equal(duplicate.find(item => item.value === 'component:OTHER').displayName, 'Basic (OTHER)')
})

test('archived invoice components are readable and removable without becoming new options', () => {
  const saved = ['component:basic', 'component:RETIRED']
  const options = exports.billingInvoiceOptions(components, saved, saved)
  assert.equal(options.find(option => option.value === 'component:basic').label, 'Basic (BASIC)')
  assert.equal(options.find(option => option.value === 'component:RETIRED').displayName, 'RETIRED')
  assert.ok(!exports.billingInvoiceOptions(components, saved, []).some(option => option.value === 'component:RETIRED'))
})

test('invoice patches omit an unchanged rule, distinguish reset from omission and preserve selected order', () => {
  const saved = ['component:BASIC', 'gst']
  assert.equal(exports.changedBillingInvoiceItems([], []), undefined)
  assert.equal(exports.changedBillingInvoiceItems(saved, [...saved]), undefined)
  assert.deepEqual(exports.changedBillingInvoiceItems(saved, []), [])
  assert.deepEqual(exports.changedBillingInvoiceItems([], saved), saved)
})
