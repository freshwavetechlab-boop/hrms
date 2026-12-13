import type { Client, Employee } from '../types/payroll'
import type { PayrollScopeOption } from '../components/PayrollScopeSelect'

/** Use the live count for the loaded roster and count summaries for other clients. */
export function employeeClientOptions(clients: (Pick<Client, 'id' | 'name' | 'isActive'> & { activeEmployeeCount?: number; code?: string; logoDataUrl?: string })[], employees: Pick<Employee, 'id' | 'clientId' | 'isActive'>[], { loadedClientId, includeAll = false }: { loadedClientId?: number; includeAll?: boolean } = {}): PayrollScopeOption[] {
  const permitted = new Set(clients.filter(client => client.isActive).map(client => client.id))
  const counts = new Map<number, number>(), seen = new Set<number>()
  for (const employee of employees) {
    if (!employee.isActive || !permitted.has(employee.clientId) || !Number.isSafeInteger(employee.id) || employee.id <= 0 || seen.has(employee.id)) continue
    seen.add(employee.id)
    counts.set(employee.clientId, (counts.get(employee.clientId) || 0) + 1)
  }
  for (const client of clients) {
    if (client.id !== loadedClientId && permitted.has(client.id) && Number.isSafeInteger(client.activeEmployeeCount) && Number(client.activeEmployeeCount) >= 0)
      counts.set(client.id, Number(client.activeEmployeeCount))
  }
  return [
    ...(includeAll ? [{ value: 0, label: 'All clients', count: [...counts.values()].reduce((sum, count) => sum + count, 0), hint: 'Active employees' }] : []),
    ...clients.filter(client => permitted.has(client.id)).map(client => ({ value: client.id, label: client.name, kind: 'client' as const, ...(client.code ? { code: client.code } : {}), ...(client.logoDataUrl ? { logoDataUrl: client.logoDataUrl } : {}), count: counts.get(client.id) || 0, hint: 'Active employees' })),
  ]
}
