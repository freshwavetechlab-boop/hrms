import type { Employee, WorkLocation } from '../types/payroll'

export type OrgBranch = {
  key: string
  label: string
  kind: 'employee' | 'manager' | 'group'
  employee?: Employee
  representative?: Employee
  children: OrgBranch[]
}

const employeeKey = (id: number) => `employee:${id}`
const nameOf = (employee: Employee) => `${employee.firstName} ${employee.lastName}`.trim() || employee.employeeCode

export function buildEmployeeOrgHierarchy(clientId: number, employees: Employee[]): OrgBranch[] {
  const nodes = new Map<string, OrgBranch>()
  const parents = new Map<string, string>()
  const active = employees.filter(row => row.clientId === clientId && row.isActive)
  for (const row of active) {
    const key = employeeKey(row.id)
    nodes.set(key, { key, label: nameOf(row), kind: 'employee', employee: row, children: [] })
  }
  const group = (key: string, label: string, representative?: Employee) => {
    if (!nodes.has(key)) nodes.set(key, { key, label, kind: representative ? 'manager' : 'group', representative, children: [] })
    return key
  }
  for (const row of active) {
    const employee = employeeKey(row.id)
    let parent: string | undefined
    if (row.reportingManagerUserId) {
      // A login may be a standalone manager or link to an employee. The directory
      // resolves these two identifiers after checking the manager's client access.
      if (row.reportingManagerPhotoUserId === row.reportingManagerUserId) {
        const person = employeeKey(row.reportingManagerPhotoEmployeeId ?? 0)
        parent = nodes.has(person) ? person : group(`login:${row.reportingManagerUserId}`, row.reportingManagerName?.trim() || `Reporting manager #${row.reportingManagerUserId}`, row)
      } else parent = group('unavailable', 'Reporting manager unavailable')
    } else if (row.reportingManagerId) {
      const person = employeeKey(row.reportingManagerId)
      parent = nodes.has(person) ? person : group('unavailable', 'Reporting manager unavailable')
    }
    if (parent && parent !== employee) parents.set(employee, parent)
  }
  // Imported reporting chains can contain a loop. Keep everyone in the tree
  // by omitting a single edge when a chain returns to one of its own members.
  const complete = new Set<string>()
  for (const start of parents.keys()) {
    const chain = new Set<string>()
    let next: string | undefined = start
    while (next && !complete.has(next)) {
      if (chain.has(next)) { parents.delete(next); break }
      chain.add(next)
      next = parents.get(next)
    }
    for (const key of chain) complete.add(key)
  }
  for (const [child, parent] of parents) nodes.get(parent)!.children.push(nodes.get(child)!)
  for (const row of active) {
    const key = employeeKey(row.id)
    if (!parents.has(key) && !nodes.get(key)!.children.length && !row.reportingManagerId && !row.reportingManagerUserId) {
      const unassigned = group('unassigned', 'No reporting manager assigned')
      nodes.get(unassigned)!.children.push(nodes.get(key)!)
      parents.set(key, unassigned)
    }
  }
  const compare = (a: OrgBranch, b: OrgBranch) => a.label.localeCompare(b.label) ||
    (a.employee?.employeeCode ?? a.key).localeCompare(b.employee?.employeeCode ?? b.key)
  for (const node of nodes.values()) node.children.sort(compare)
  return Array.from(nodes.values()).filter(node => !parents.has(node.key))
    .sort((a, b) => Number(a.kind === 'group') - Number(b.kind === 'group') || compare(a, b))
}

export function orgWorkLocationOptions(clientId: number, employees: Employee[], locations: WorkLocation[]) {
  const counts = new Map<number, number>()
  const names = new Map<number, string>()
  for (const row of employees) {
    if (!row.isActive || row.clientId !== clientId) continue
    const id = row.workLocationId || 0
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  for (const location of locations) {
    if (location.clientId === clientId && (location.isActive || counts.has(location.id))) names.set(location.id, location.name)
  }
  for (const id of counts.keys()) {
    if (!names.has(id)) names.set(id, id ? `Work location #${id}` : 'Unassigned')
  }
  return [{ value: 'all', label: 'All work locations' }, ...[...names]
    .sort(([a, nameA], [b, nameB]) => Number(!a) - Number(!b) || nameA.localeCompare(nameB) || a - b)
    .map(([id, name]) => ({ value: String(id), label: `${name} (${counts.get(id) ?? 0})` }))]
}

// Include a manager from another location when needed to connect a matching
// employee to the team, and count only employees who actually match the filter.
export function orgTeamsAtLocation(roots: OrgBranch[], locationId: number | null) {
  function visit(node: OrgBranch): { root: OrgBranch; count: number } {
    const matches = node.employee && (locationId === null || (node.employee.workLocationId || 0) === locationId)
    const reports = node.children.map(visit).filter(report => report.count > 0)
    return {
      root: locationId === null ? node : { ...node, children: reports.map(report => report.root) },
      count: reports.reduce((count, report) => count + report.count, matches ? 1 : 0),
    }
  }
  return roots.map(visit)
}

export function employeeOrgManagerName(row: Employee, employees: Employee[]): string {
  if (row.reportingManagerUserId) return row.reportingManagerPhotoUserId === row.reportingManagerUserId
    ? row.reportingManagerName?.trim() || `Reporting manager #${row.reportingManagerUserId}` : 'Reporting manager unavailable'
  if (!row.reportingManagerId) return 'Not assigned'
  const manager = employees.find(candidate => candidate.clientId === row.clientId && candidate.id === row.reportingManagerId && candidate.isActive)
  return manager ? nameOf(manager) : 'Reporting manager unavailable'
}
