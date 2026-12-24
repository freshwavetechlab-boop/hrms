export type Contact = { displayName: string; email: string; mobile: string }
export type WorkflowReportingManager = Contact & {
  id: number; employeeId: number | null; assignedCount: number; canEdit: boolean; canRemove: boolean; canResetPassword: boolean
}
const managersUrl = '/api/workflows/reporting-managers'
export const managerUrl = (clientId: number, id?: number, permanent = false) => `${managersUrl}${id ? `/${id}` : ''}${permanent ? '/permanent' : ''}?clientId=${clientId}`
