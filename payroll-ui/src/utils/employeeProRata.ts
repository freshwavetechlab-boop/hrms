import { safeJsonObject } from '../shared/json'
import type { EmployeeProRataChange } from '../types/payroll'

export function employeeProration(json: string, month: string, changes: EmployeeProRataChange[] = []) {
  const history = safeJsonObject<{ earningProRata?: Record<string, Record<string, boolean | null>> }>(json, {}).earningProRata ?? {}
  const settings: Record<string, boolean> = {}
  for (const id of new Set([...Object.keys(history), ...changes.map(change => change.componentId)])) {
    const months = { ...history[id] }
    for (const change of changes) if (change.componentId === id) months[change.fromMonth] = change.enabled
    const from = Object.keys(months).filter(key => key <= month).sort().at(-1)
    if (from && typeof months[from] === 'boolean') settings[id] = months[from]
  }
  return settings
}

export function withProRataChange(changes: EmployeeProRataChange[] = [], change: EmployeeProRataChange) {
  return [...changes.filter(item => item.componentId !== change.componentId || item.fromMonth !== change.fromMonth), change]
}
