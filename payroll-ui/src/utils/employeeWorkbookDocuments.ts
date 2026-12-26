import { getEffectiveAttachmentConfigurationsResult, getEntityAttachmentsResult } from '../services/attachmentService'
import type { Employee } from '../types/payroll'
import type { XlsxSheet } from './xlsx'

export async function employeeWorkbookReferences(clientId: number, sourceEmployees: Employee[], templates: { id: number; name: string }[]): Promise<XlsxSheet> {
  const employees = sourceEmployees.filter(employee => employee.clientId === clientId)
  const results = await Promise.all(['EMPLOYEE_CREATE_EDIT', 'EMPLOYEE_PROFILE'].map(form =>
    getEffectiveAttachmentConfigurationsResult(clientId, 'EMPLOYEE', form)))
  const configurations = [...new Map(results.filter(result => result.ok).flatMap(result =>
    result.data.map(field => [field.id, field] as const))).values()]
  const rows: XlsxSheet['rows'] = [
    ['Reference Type', 'Id'],
    ['Client', String(clientId)],
    [],
    ['Salary templates'],
    ['Salary Template Id', 'Salary Template'],
    ...templates.map(template => [String(template.id), template.name]),
    [],
    ...(employees.length ? [
      ['Saved Basic Pay'],
      ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Template', 'Annual CTC', 'Saved component amounts'],
      ...employees.map(employee => [String(employee.id), employee.employeeCode, employee.salaryStructureId,
        employee.salaryTemplateName || templates.find(template => String(template.id) === employee.salaryStructureId)?.name || '', String(employee.annualCtc),
        employee.salaryComponents ? JSON.stringify(employee.salaryComponents) : employee.salaryJson || '']),
      [],
    ] : []),
    ['DOCS · configured document fields'],
    ['Document field', 'Required'],
    ...configurations.map(field => [field.fieldLabel, field.isRequired ? 'Yes' : 'No']),
    ...(results.some(result => !result.ok) ? [['Some document fields could not be loaded.']] : []),
    [],
    ['DOCS · saved documents'],
    ['Employee ID', 'Employee Code', 'Document', 'File name', 'Status', 'Document number', 'Issue date', 'Expiry date'],
  ]
  for (let offset = 0; offset < employees.length; offset += 8) {
    const batch = await Promise.all(employees.slice(offset, offset + 8).map(async employee => {
      const result = await getEntityAttachmentsResult('EMPLOYEE', employee.id)
      const identity = [String(employee.id), employee.employeeCode]
      if (!result.ok) return [[...identity, '', '', 'Unavailable']]
      return result.data.filter(file => file.clientId === clientId && file.entityId === employee.id
        && file.entityType === 'EMPLOYEE' && file.isCurrent !== false && !file.isDeleted)
        .map(file => [...identity, file.fieldLabel, file.originalFileName, file.verificationStatus, file.documentNumber, file.issueDate ?? '', file.expiryDate ?? ''])
    }))
    rows.push(...batch.flat())
  }
  return { name: 'References', rows, columnWidths: [22, 28, 30, 38, 20, 31, 18, 18], textColumns: [0, 1, 5] }
}
