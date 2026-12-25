import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
const exports={}
new Function('exports',ts.transpileModule(readFileSync(new URL('../src/utils/payrollAdjustmentIdentity.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(exports)
const {payrollAdjustmentPayload:payload,resolveAdjustmentComponentId:resolveComponentId,
 adjustmentReasonOptions, clientAdjustmentReasonLabels, resolveAdjustmentReasonCode}=exports
test('BIGINT component codes retain legacy transaction identity without truncation or amount changes',()=>{
 const row={id:0,componentId:1700000000001,componentCode:'EXTRA_DUTY',componentName:'Extra duty',amount:123.45,employeeId:11,clientId:9,payPeriod:'2026-09',adjustmentType:'Earning'}
 assert.deepEqual(payload(row),{...row,componentId:0});assert.equal(row.componentId,1700000000001)
 for(const id of [0,109,2147483647]){const native={...row,componentId:id};assert.equal(payload(native),native)}
 assert.throws(()=>payload({...row,componentCode:''}),/component code/)
 assert.throws(()=>payload({...row,componentId:Number.MAX_SAFE_INTEGER+1}),/component code/)
})

test('adjustment edit resolves a BIGINT salary component from the saved code', () => {
 const components = [{ id: 1791277117578, code: 'CONVEYANCE' }, { id: 109, code: 'OTHER' }]
 assert.equal(resolveComponentId({ componentId: 0, componentCode: ' conveyance ' }, components), 1791277117578)
 assert.equal(resolveComponentId({ componentId: 109, componentCode: 'OLD_OTHER' }, components), 109)
 assert.equal(resolveComponentId({ componentId: 0, componentCode: 'REMOVED' }, components), 0)
 assert.equal(resolveComponentId({ componentId: 502, componentCode: 'REMOVED' }, components), 502)
})

test('RRU historical codes use one label and one selectable value per client reason', () => {
 const master = (value, clientId = 28, isActive = true) => ({ value, clientId, isActive, type: 'Adjustment Reason' })
 const labels = clientAdjustmentReasonLabels([
   master('DIWALI_ADVANCE_RECOVERY'), master('Diwali Advance Recovery'),
   master('Transportation Deduction'), master('RRU Allowance'),
   master('Other client reason', 29), master('Inactive reason', 28, false)
 ], 28)
 assert.deepEqual([...labels], [
   ['DIWALI_ADVANCE_RECOVERY', 'Diwali Advance Recovery'],
   ['TRANSPORTATION_DEDUCTION', 'Transportation Deduction'],
   ['RRU_ALLOWANCE', 'RRU Allowance']
 ])
 const options = adjustmentReasonOptions(labels, 'Diwali Advance Recovery')
 assert.deepEqual(options.filter(option => option.value === 'DIWALI_ADVANCE_RECOVERY'),
   [{ value: 'DIWALI_ADVANCE_RECOVERY', label: 'Diwali Advance Recovery' }])
 assert.equal(resolveAdjustmentReasonCode('Transportation Deduction', labels), 'TRANSPORTATION_DEDUCTION')
 assert.equal(resolveAdjustmentReasonCode('RRU_ALLOWANCE', labels), 'RRU_ALLOWANCE')
 assert.equal(resolveAdjustmentReasonCode('Unknown historical code', labels), 'Unknown historical code')
 assert.equal(resolveAdjustmentReasonCode('Other client reason', labels), 'Other client reason')
 assert.ok(adjustmentReasonOptions(labels, 'UNMAPPED').some(option => option.value === 'UNMAPPED'))
})
