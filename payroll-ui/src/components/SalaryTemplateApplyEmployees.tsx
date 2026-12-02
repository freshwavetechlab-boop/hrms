import { useEffect, useRef, useState } from 'react'
import { getJsonResult } from '../services/apiClient'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { prepareEmployeeSalaryAssignment } from '../services/employeeSalaryAssignmentService'
import { startEmployeeImport } from '../services/settingsService'
import type { Employee, Structure, WorkLocation } from '../types/payroll'
import EmployeeBulkSalaryAssignmentModal, { type SalaryAssignmentRequest, type SalaryAssignmentReview } from './EmployeeBulkSalaryAssignmentModal'
import EmployeeImportJobProgress, { type TrackedEmployeeJob } from './EmployeeImportJobProgress'
import { useToast } from './ToastProvider'

export default function SalaryTemplateApplyEmployees({ clientId, clientName, template, locations, onClose }: {
  clientId: number; clientName: string; template: Structure; locations: WorkLocation[]; onClose: () => void
}) {
  const notify = useToast()
  const [employees, setEmployees] = useState<Employee[]>([])
  const [job, setJob] = useState<TrackedEmployeeJob>()
  const requestScope = useRef<AbortController | null>(null)
  const dismiss = useRef(onClose)
  dismiss.current = onClose

  useEffect(() => {
    const controller = new AbortController()
    requestScope.current = controller
    void getJsonResult<Employee[]>('/api/employees', [], { loader: false, toast: false, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      if (!result.ok || !Array.isArray(result.data)) {
        notify('Template saved. Employee assignments could not be loaded. Apply it later from Employee Master.', 'warning')
        dismiss.current()
        return
      }
      const activeEmployees = result.data.filter(employee => employee.clientId === clientId && employee.isActive)
      if (activeEmployees.length) setEmployees(activeEmployees)
      else dismiss.current()
    })
    return () => controller.abort()
  }, [clientId, notify])

  const onAssign = async (assignment: SalaryAssignmentRequest): Promise<SalaryAssignmentReview | undefined> => {
    const scope = requestScope.current
    if (!scope || scope.signal.aborted) return
    const ids = new Set(assignment.employeeIds)
    const selected = employees.filter(employee => ids.has(employee.id))
    if (assignment.templateId !== String(template.id) || selected.length !== ids.size)
      throw new Error('The selected employees or template changed. Review the selection again.')

    const prepared = await prepareEmployeeSalaryAssignment(clientId, selected, template, false)
    if (scope.signal.aborted) return
    const { ready, alreadyAssigned, blocked, file, reviewToken, decisions } = prepared
    if (!ready && !blocked.length) {
      notify(`${alreadyAssigned} employees already have this salary template.`, 'info')
      onClose()
      return
    }

    const apply = async () => {
      if (scope.signal.aborted) return
      const result = await startEmployeeImport(clientId, file, 'update', reviewToken, decisions)
      if (result.ok && result.data?.jobId) {
        window.dispatchEvent(new Event('hrms:actions-changed'))
        if (!scope.signal.aborted) setJob({ id: result.data.jobId, clientId, scope: String(clientId), initial: result.data, assignment: { alreadyAssigned, blocked }, operation: 'update' })
      } else if (!scope.signal.aborted) {
        throw new Error(result.data?.errors?.join(' ') || result.error || 'The assignment job could not be started.')
      }
    }
    if (blocked.length) return { ready, alreadyAssigned, blocked, apply }
    await apply()
  }

  if (job) return <EmployeeImportJobProgress tracked={job} launch={{ open: false, state: 'uploading', percent: 0, summary: { totalRows: 0 } }} open onClose={onClose}
    onFinished={result => {
      if (result.jobId !== job.id) return
      if (result.updated) notifyEmployeeMasterSaved(clientId)
      window.dispatchEvent(new Event('hrms:actions-changed'))
    }} />
  if (!employees.length) return null
  return <EmployeeBulkSalaryAssignmentModal clientId={clientId} clientName={clientName} employees={employees} locations={locations}
    templates={[template]} initialTemplateId={String(template.id)} afterTemplateSave loading={false} filtered={false}
    canRemoveTestPayroll={false} onCancel={onClose} onAssign={onAssign} />
}
