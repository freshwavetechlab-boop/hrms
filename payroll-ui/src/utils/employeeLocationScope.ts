import type { Employee, WorkLocation } from '../types/payroll'

export type EmployeeLocationScope = { state: string; locationIds: number[]; employeeIds: number[] | null }

export const emptyEmployeeLocationScope: EmployeeLocationScope = { state: '', locationIds: [], employeeIds: null }

const stateKey = (state?: string | null) => (state || '').trim().replace(/\s+/g, ' ').toLowerCase()

export function employeeLocationSelection(clientId: number, employees: readonly Employee[], locations: readonly WorkLocation[], scope: EmployeeLocationScope) {
  const clientLocations = locations.filter(location => clientId > 0 && location.clientId === clientId && location.id > 0)
  const states = new Map<string, string>()
  for (const location of clientLocations) {
    const key = stateKey(location.state)
    if (key && !states.has(key)) states.set(key, location.state.trim())
  }
  const stateOptions = [...states].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  const state = stateKey(scope.state)
  const matchingLocations = clientLocations.filter(location => !state || stateKey(location.state) === state)
  const matchingLocationIds = new Set(matchingLocations.map(location => location.id))
  const selectedLocationIds = new Set(scope.locationIds)
  const hasGeographicFilter = !!state || selectedLocationIds.size > 0
  const locationsAreValid = scope.locationIds.every(id => matchingLocationIds.has(id))
  const allowedLocationIds = selectedLocationIds.size ? selectedLocationIds : matchingLocationIds
  const matchingEmployees = locationsAreValid ? employees.filter(employee => clientId > 0 && employee.clientId === clientId
    && (!hasGeographicFilter || allowedLocationIds.has(employee.workLocationId))) : []
  const selectedIds = scope.employeeIds === null ? null : new Set(scope.employeeIds)
  const selectedEmployees = selectedIds ? matchingEmployees.filter(employee => selectedIds.has(employee.id)) : matchingEmployees

  return { stateOptions, matchingLocations, matchingEmployees, selectedEmployees }
}
