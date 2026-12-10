import type { Component, Structure } from '../types/payroll'

export const usesEmployeeCategoryFormula = (structure: Structure | undefined, components: Component[]) =>
  !!structure?.lines.some(line => {
    const component = components.find(item => String(item.id) === String(line.componentId))
    const expression = [line.formula, line.value, component?.formula, component?.value].find(value => value?.trim())
    return !!expression && /\bSKILL_IS_/i.test(expression)
  })

// Match EmployeeSkillFormula.Token in the payroll engine.
export function employeeSkillToken(category: string) {
  const label = category.trim().normalize().replace(/[a-z]/g, letter => letter.toUpperCase())
  const standard: Record<string, string> = { SKILLED: 'SKILLED', SEMISKILLED: 'SEMI_SKILLED', HIGHLYSKILLED: 'HIGHLY_SKILLED', UNSKILLED: 'UNSKILLED' }
  const canonical = label.replace(/[\s_\p{Pd}]+/gu, '')
  if (Object.hasOwn(standard, canonical)) return 'SKILL_IS_' + standard[canonical]
  if (/^[A-Z0-9]+(?: [A-Z0-9]+)*$/.test(label) && !label.startsWith('LABEL '))
    return 'SKILL_IS_' + label.replaceAll(' ', '_')
  return 'SKILL_IS_LABEL_' + Array.from(new TextEncoder().encode(label), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

export function employeeSkillValues(expression: string, category: string | undefined, existing: Record<string, number>) {
  const result: Record<string, number> = {}
  for (const token of expression.toUpperCase().match(/\bSKILL_IS_[A-Z0-9_]+\b/g) ?? []) {
    if (Object.hasOwn(existing, token)) continue
    if (!category?.trim()) throw new Error(`Select an employee category to calculate ${token}.`)
    result[token] = token === employeeSkillToken(category) ? 1 : 0
  }
  return result
}
