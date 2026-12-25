import { useEffect, useRef, useState } from 'react'
import { getJsonResult } from '../services/apiClient'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { prepareEmployeeSalaryAssignment } from '../services/employeeSalaryAssignmentService'
import { reviewSalaryTemplateCtcImpact, startEmployeeImport, type SalaryTemplateRevisionApproval } from '../services/settingsService'
import type { Employee, Structure, WorkLocation } from '../types/payroll'
import EmployeeBulkSalaryAssignmentModal, { type SalaryAssignmentRequest, type SalaryAssignmentReview } from './EmployeeBulkSalaryAssignmentModal'
import EmployeeImportJobProgress, { type TrackedEmployeeJob } from './EmployeeImportJobProgress'
import { useToast } from './ToastProvider'

export default function SalaryTemplateApplyEmployees({ clientId, clientName, template, locations, onClose, revision }: {
  clientId: number; clientName: string; template: Structure; locations: WorkLocation[]; onClose: () => void
  revision?: { expected: Structure; effectiveMonth?: string | null; draftVersion?: string; onApply: (approval: SalaryTemplateRevisionApproval) => Promise<void>; onSaveWithoutRevision?: () => Promise<void> }
}) {
  const notify = useToast()
  const [employees, setEmployees] = useState<Employee[]>([])
  const [job, setJob] = useState<TrackedEmployeeJob>()
  const requestScope = useRef<AbortController | null>(null)
  const dismiss = useRef(onClose)
  dismiss.current = onClose
  const reviewingRevision = !!revision

  useEffect(() => {
    const controller = new AbortController()
    requestScope.current = controller
    if (!reviewingRevision) void getJsonResult<Employee[]>('/api/employees', [], { loader: false, toast: false, signal: controller.signal }).then(result => {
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
  }, [clientId, notify, reviewingRevision])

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
      notify(`${template.name} is already assigned to all ${alreadyAssigned} selected employees.`, 'info')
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

  if (job) return <EmployeeImportJobProgress tracked={job} open onClose={onClose}
    onFinished={result => {
      if (result.jobId !== job.id) return
      if (result.updated) notifyEmployeeMasterSaved(clientId)
      window.dispatchEvent(new Event('hrms:actions-changed'))
    }} />
  if (!employees.length && !revision) return null
  return <EmployeeBulkSalaryAssignmentModal clientId={clientId} clientName={clientName} employees={employees} locations={locations}
    templates={[template]} initialTemplateId={String(template.id)} afterTemplateSave={!revision} loading={false} filtered={false}
    canRemoveTestPayroll={false} onCancel={onClose} onAssign={onAssign}
    ctcImpact={revision ? {
      effectiveMonth: revision.effectiveMonth,
      onSaveWithoutRevision: revision.onSaveWithoutRevision,
      onReview: async effectiveMonth => {
        const result = await reviewSalaryTemplateCtcImpact(clientId, template, revision.expected, effectiveMonth, requestScope.current?.signal, revision.draftVersion)
        if (!result.ok || !result.data || !Array.isArray(result.data.rows) || !result.data.reviewToken)
          throw new Error(result.error || 'Unable to load the CTC impact. Review the template again.')
        return result.data
      },
      onApply: async approval => {
        await revision.onApply(approval)
        notifyEmployeeMasterSaved(clientId, { salaryTemplateRevisionChanged: true })
      },
    } : undefined} />
}
