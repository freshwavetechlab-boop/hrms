import type { BillingSalaryComponent, ClientBillingCostRuleLine } from '../types/payroll'

/** Keep a saved code readable after deactivation, while offering only active components for new selections. */
export function billingComponentOptions(components: BillingSalaryComponent[], savedCode = '') {
  const options = components.map(component => ({
    value: component.code.toUpperCase() === savedCode.toUpperCase() ? savedCode : component.code,
    label: `${component.name} (${component.code})`,
    disabled: false,
  }))
  if (savedCode && !options.some(option => option.value === savedCode)) {
    options.push({ value: savedCode, label: `${savedCode} (inactive)`, disabled: true })
  }
  return options
}

export function billingServiceChargeSummary(lines: ClientBillingCostRuleLine[], components: BillingSalaryComponent[]): string {
  const charges = lines.filter(line => line.isActive && line.lineType.toLowerCase() === 'commission')
  if (!charges.length) return 'No service charge'
  if (charges.length > 1) return `${charges.length} service charge lines`
  const [charge] = charges
  const rateType = charge.rateType.toLowerCase()
  if (rateType === 'fixed' && Number.isFinite(charge.rateValue)) {
    return `₹${charge.rateValue.toLocaleString('en-IN', { maximumFractionDigits: 4 })} fixed`
  }

  let base = charge.baseType.trim()
  const legacyBasic = base.toLowerCase() === 'basic pay'
  if (legacyBasic || base.toLowerCase() === 'salary component') {
    const code = legacyBasic ? 'BASIC' : charge.matchValue.trim()
    const component = components.find(item => item.code.toUpperCase() === code.toUpperCase())
    base = component?.name.trim() || (legacyBasic ? 'Basic Pay' : code)
    if (component && components.some(item => item !== component && item.name.trim().toLowerCase() === base.toLowerCase())) {
      base = `${base} (${component.code})`
    }
  } else if (!['billable salary', 'employer cost', 'gross pay', 'net pay', 'monthly ctc'].includes(base.toLowerCase())) {
    return 'Custom calculation'
  }
  if (base && rateType === 'percent' && Number.isFinite(charge.rateValue)) return `${charge.rateValue}% on ${base}`
  if (base && rateType === 'actual') return `Actual ${base}`
  return 'Custom calculation'
}

export function billingInvoiceOptions(components: BillingSalaryComponent[], saved: string[], selected: string[]) {
  const names = new Set(['service charge', 'gst'])
  const duplicateNames = new Set<string>()
  for (const { name } of components) {
    const key = name.trim().toLowerCase()
    if (names.has(key)) duplicateNames.add(key)
    names.add(key)
  }
  const options = components.map(({ code, name }) => {
    const key = `component:${code}`
    const label = `${name} (${code})`
    return {
      value: saved.find(item => item.toLowerCase() === key.toLowerCase()) ?? key,
      label, displayName: duplicateNames.has(name.trim().toLowerCase()) ? label : name,
    }
  })
  options.push(
    { value: 'service-charge', label: 'Service Charge', displayName: 'Service Charge' },
    { value: 'gst', label: 'GST', displayName: 'GST' },
  )
  // Keep a retired component removable while it is selected.
  for (const item of saved) {
    if (selected.includes(item) && !options.some(option => option.value === item)) {
      const code = item.replace(/^component:/i, '')
      options.push({ value: item, label: `${code} (saved)`, displayName: code })
    }
  }
  return options
}

export function billingInvoiceFormulaLabel(items: string[] | null | undefined, options: ReturnType<typeof billingInvoiceOptions>) {
  if (!items?.length) return 'Standard billable total'
  return items.map(item => options.find(option => option.value.toLowerCase() === item.toLowerCase())?.displayName ?? item.replace(/^component:/i, '')).join(' + ')
}

export function changedBillingInvoiceItems(saved: string[], next: string[]) {
  return saved.length === next.length && saved.every((value, index) => value === next[index]) ? undefined : next
}
