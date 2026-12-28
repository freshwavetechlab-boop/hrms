import type { Component, Structure } from '../types/payroll'

const usesEmployeeFlag = (structure: Structure | undefined, components: Component[], flag: RegExp) =>
  !!structure?.lines.some(line => {
    const component = components.find(item => String(item.id) === String(line.componentId))
    const expression = [line.formula, line.value, component?.formula, component?.value].find(value => value?.trim())
    return !!expression && flag.test(expression)
  })

export const usesPfCeiling = (structure: Structure | undefined, components: Component[]) =>
  usesEmployeeFlag(structure, components, /\bPF_MONTHLY_CEILING\b/i)
export const usesPfInput = (structure: Structure | undefined, components: Component[]) =>
  usesEmployeeFlag(structure, components, /\bPF_(INCLUDED|MONTHLY_CEILING)\b/i)
export const usesWageRate = (structure: Structure | undefined, components: Component[]) =>
  usesEmployeeFlag(structure, components, /\bWAGE_RATE\b/i)
export const usesEmployeeCategoryFormula = (structure: Structure | undefined, components: Component[]) =>
  usesEmployeeFlag(structure, components, /\b(?:SKILL_IS_|WAGE_RATE\b)/i)
export const usesEmployeeDesignationFormula = (structure: Structure | undefined, components: Component[]) =>
  usesEmployeeFlag(structure, components, /\bDESIGNATION_IS_/i)
export const usesEmployeeTypeFormula = (structure: Structure | undefined, components: Component[]) =>
  usesEmployeeFlag(structure, components, /\bEMPLOYEE_TYPE_IS_/i)

// Match EmployeeSkillFormula.Token in the payroll engine.
export function employeeSkillToken(category: string) {
  const label = category.trim().normalize().replace(/[a-z]/g, letter => letter.toUpperCase())
  const standard: Record<string, string> = { SKILLED: 'SKILLED', SEMISKILLED: 'SEMI_SKILLED', HIGHLYSKILLED: 'HIGHLY_SKILLED', UNSKILLED: 'UNSKILLED' }
  const canonical = label.replace(/[\s_\p{Pd}]+/gu, '')
  if (Object.hasOwn(standard, canonical)) return 'SKILL_IS_' + standard[canonical]
  return encodeFlag('SKILL_IS_', label)
}

export const employeeDesignationToken = (name: string) =>
  encodeFlag('DESIGNATION_IS_', name.trim().normalize().replace(/[a-z]/g, letter => letter.toUpperCase()))

export function employeeTypeToken(name: string) {
  const label = name.trim().normalize().replace(/[a-z]/g, letter => letter.toUpperCase())
  return encodeFlag('EMPLOYEE_TYPE_IS_', label.replace(/^(FULL|PART)[\s_\p{Pd}]+TIME$/u, '$1 TIME'))
}

function encodeFlag(prefix: string, label: string) {
  if (/^[A-Z0-9]+(?: [A-Z0-9]+)*$/.test(label) && !label.startsWith('LABEL '))
    return prefix + label.replaceAll(' ', '_')
  return prefix + 'LABEL_' + Array.from(new TextEncoder().encode(label), byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

export function employeeSkillValues(expression: string, category: string | undefined, existing: Record<string, number>, designation?: string, employmentType?: string) {
  const result: Record<string, number> = {}
  for (const token of expression.toUpperCase().match(/\b(?:SKILL|DESIGNATION|EMPLOYEE_TYPE)_IS_[A-Z0-9_]+\b/g) ?? []) {
    if (Object.hasOwn(existing, token)) continue
    if (token.startsWith('EMPLOYEE_TYPE_IS_')) {
      result[token] = employmentType?.trim() && token === employeeTypeToken(employmentType) ? 1 : 0
      continue
    }
    if (token.startsWith('DESIGNATION_IS_')) {
      result[token] = designation?.trim() && token === employeeDesignationToken(designation) ? 1 : 0
      continue
    }
    if (!category?.trim()) throw new Error(`Select an employee category to calculate ${token}.`)
    result[token] = token === employeeSkillToken(category) ? 1 : 0
  }
  return result
}
