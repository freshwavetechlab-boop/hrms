import type { Component, Structure, StructureLine, TemplateRounding } from '../types/payroll'

// Empty drafts have no line to carry the choice yet. Once a component is added
// the common setting lives in the versioned lines, including in saved reviews.
export function templateRounding(template: Structure): TemplateRounding | undefined {
  const mode = template.lines[0]?.roundingMode
  if (mode === 'TemplateRupee' || mode === 'TemplatePaise') return mode
  if (!template.lines.length) return template.draftRounding ?? (!template.id ? 'TemplateRupee' : undefined)
}

export function withTemplateRounding(template: Structure, enabled: boolean): Structure {
  const roundingMode = enabled ? 'TemplateRupee' : 'TemplatePaise'
  return { ...template, draftRounding: roundingMode, lines: template.lines.map(line => ({ ...line, roundingMode })) }
}

// Shared templates become new, client-owned drafts. Reflect the create
// endpoint's default in the preview before the user saves a copy.
export function prepareTemplateDraft(template: Structure): Structure {
  return !template.id && template.lines.length && template.lines.every(line => !line.roundingMode?.trim())
    ? withTemplateRounding(template, true) : template
}

export function templateMoneyDigits(line: StructureLine, component: Pick<Component, 'category' | 'code'>) {
  if (!['Earning', 'Reimbursement', 'Deduction', 'Benefit'].includes(component.category) || component.code.toUpperCase() === 'HARDSHIP_RATE') return
  return line.roundingMode === 'TemplateRupee' ? 0 : line.roundingMode === 'TemplatePaise' ? 2 : undefined
}

export const firstSalaryRuleText = (...values: (string | number | undefined)[]) =>
  values.map(value => String(value ?? '').trim()).find(Boolean) || ''

type SalaryRule = { formula?: string; value?: string | number }
export function salaryRuleExpression(line?: SalaryRule, component?: SalaryRule) {
  return firstSalaryRuleText(line?.formula, line?.value, component?.formula, component?.value)
}

export function isBirthdayAllowance(component?: Pick<Component, 'category' | 'statutoryType' | 'calculationType' | 'formula' | 'value'>, line?: StructureLine) {
  const expression = salaryRuleExpression(line, component)
  return !!component && (component.category === 'Earning' || component.category === 'Benefit')
    && (!component.statutoryType || component.statutoryType === 'None')
    && (line?.calculationType || component.calculationType) === 'Formula'
    && (/\bBIRTHDAY_MONTH_ELIGIBLE\b/i.test(expression)
      || /\bDOB_MONTH\b/i.test(expression) && /\bPAYROLL_MONTH\b/i.test(expression))
}

export function supportsProRata(component: Component, line?: StructureLine) {
  return !!line && component.active && component.category === 'Earning'
    && !/^(Daily Rate|Manual Entry|Manual Override|Manual \/ Variable|Balancing Amount|Residual \/ Balancing|Slab Based)$/i.test(line.calculationType || component.calculationType)
    && !/\b(OT_HOURS|HARDSHIP_RATE|WAGE_RATE|PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|GROSS_EARNED|EARNED_EARNINGS_BEFORE_THIS)\b|_EARNED\b/i.test(salaryRuleExpression(line, component))
}

export function templatePfCapping(template: Structure, components: Component[]) {
  if (template.pfCappingEnabled != null) return template.pfCappingEnabled
  if (!template.id) return true
  // Templates saved before the switch infer their initial state from the PF formulas.
  const byId = new Map(components.map(component => [String(component.id), component]))
  return template.lines.some(line => {
    const component = byId.get(String(line.componentId))
    return component?.active && ['PF Employee', 'PF Employer'].includes(component.statutoryType || '')
      && /\bMIN\s*\(|\bIF\s*\([^,]*[<>]=?\s*\d/i.test(salaryRuleExpression(line, component))
  })
}

/** Match the payroll engine's calculation aliases while no native result is available. */
export function salaryCalculationKind(value: string) {
  if (value === 'Daily Rate') return 'Daily Rate'
  const kind = value.trim().toLowerCase()
  if (['percentage of ctc', 'percentage of component', 'formula'].includes(kind)) return 'Formula'
  if (['balancing amount', 'residual / balancing'].includes(kind)) return 'Residual / Balancing'
  if (['manual entry', 'manual override', 'manual / variable'].includes(kind)) return 'Manual / Variable'
  return kind === 'slab based' ? 'Slab Based' : 'Fixed Amount'
}

export function salaryInputMethodIsEditable(method: string, configuredType: string, numericConstant: boolean) {
  if (['Fixed Amount', 'Daily Rate', 'Manual / Variable'].includes(method)) return true
  return method === 'Formula' && numericConstant
    && !['percentage of ctc', 'percentage of component'].includes(configuredType.toLowerCase())
}
