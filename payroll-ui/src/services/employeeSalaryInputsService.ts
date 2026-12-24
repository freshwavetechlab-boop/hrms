import { getJsonResult, postJson } from './apiClient'
import type { SalaryPreviews } from '../utils/employeeSalarySheet'
import { getLocationSalaryRules } from './locationSalaryRulesService'
import type { Employee, Setup } from '../types/payroll'
import type { EmployeeSalaryComponentsContext } from '../utils/employeeSalaryComponentsWorkbook'

const salaryInputReadOptions = { loader: false, toast: false, timeoutMs: 30000 } as const

export async function loadSalaryPreviews(clientId: number, employees: Employee[], signal?: AbortSignal) {
  const previews: SalaryPreviews = {}
  for (let start = 0; start < employees.length; start += 1000) {
    const ids = employees.slice(start, start + 1000).map(employee => employee.id)
    const result = await postJson('/api/employees/salary-components/preview?clientId=' + clientId,
      ids, {} as SalaryPreviews, { ...salaryInputReadOptions, timeoutMs: 180000, signal })
    if (!result.ok || !result.data) throw Error(result.error || 'Could not load full-month salary. Please try again.')
    Object.assign(previews, result.data)
  }
  return previews
}

export async function loadEmployeeSalaryInputsSetup(clientId: number, signal?: AbortSignal) {
  const options = { ...salaryInputReadOptions, signal }
  const [setup, locationRules] = await Promise.all([
    getJsonResult<Setup | null>(`/api/setup?clientId=${clientId}&employeeSalaryInputs=true`, null, options),
    getLocationSalaryRules(clientId, options),
  ])
  if (!setup.ok || !setup.data || !Array.isArray(setup.data.salaryStructures) || !Array.isArray(setup.data.salaryComponents))
    throw Error(setup.error || 'Salary templates could not be loaded. Retry before downloading.')
  if (!locationRules.ok) throw Error(locationRules.error || 'Location formulas could not be checked. Retry before downloading.')
  return { clientId, setup: setup.data, locationRules: locationRules.data }
}

export async function loadEmployeeSalaryInputsContext(clientId: number): Promise<EmployeeSalaryComponentsContext> {
  const [context, employees] = await Promise.all([
    loadEmployeeSalaryInputsSetup(clientId),
    getJsonResult<Employee[]>('/api/employees', [], salaryInputReadOptions),
  ])
  if (!employees.ok || !Array.isArray(employees.data)) throw Error(employees.error || 'Employees could not be loaded.')
  return { ...context, employees: employees.data.filter(employee => employee.clientId === clientId) }
}
