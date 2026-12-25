import type { Component, Drop, PayrollAdjustment } from '../types/payroll'

// Legacy adjustment ComponentId is INT; imported component masters also use BIGINT.
// ComponentCode is the existing native identity for those master components.
export function payrollAdjustmentPayload(row: PayrollAdjustment): PayrollAdjustment {
  if (row.componentId <= 2147483647) return row
  if (!Number.isSafeInteger(row.componentId) || !row.componentCode.trim()) throw Error('Select a valid salary component code before saving this adjustment.')
  return { ...row, componentId: 0 }
}

export function resolveAdjustmentComponentId(row: Pick<PayrollAdjustment, 'componentId' | 'componentCode'>, components: readonly Pick<Component, 'id' | 'code'>[]): number {
  if (components.some(component => component.id === row.componentId)) return row.componentId
  const code = row.componentCode.trim().toUpperCase()
  if (!code) return row.componentId
  return components.find(component => component.code.trim().toUpperCase() === code)?.id ?? row.componentId
}

export function adjustmentReasonKey(reason: string): string {
  return reason.trim().toUpperCase().replace(/[\s_]+/g, '_')
}

export function clientAdjustmentReasonLabels(masters: readonly Pick<Drop, 'clientId' | 'type' | 'value' | 'isActive'>[], clientId: number) {
  const labels = new Map<string, string>()
  if (!clientId) return labels
  for (const master of masters) {
    if (master.clientId !== clientId || !master.isActive || master.type !== 'Adjustment Reason') continue
    const label = master.value.trim()
    const code = adjustmentReasonKey(label)
    if (code && (!labels.has(code) || labels.get(code) === code)) labels.set(code, label)
  }
  return labels
}

export function resolveAdjustmentReasonCode(reason: string, labels: ReadonlyMap<string, string>): string {
  const code = adjustmentReasonKey(reason)
  return labels.has(code) ? code : reason
}

export function adjustmentReasonOptions(labels: ReadonlyMap<string, string>, selected: string) {
  const defaults = ['Arrears', 'Recovery/Correction', 'Bonus/Incentive', 'Overtime', 'Missed Salary', 'Reimbursement']
  const options = new Map(defaults.map(label => [adjustmentReasonKey(label), { value: label, label }]))
  for (const [code, label] of labels) options.set(code, { value: code, label })
  if (selected && !options.has(adjustmentReasonKey(selected))) {
    options.set(adjustmentReasonKey(selected), { value: selected, label: selected })
  }
  return [...options.values()]
}
