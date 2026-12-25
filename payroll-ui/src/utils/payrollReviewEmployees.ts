import type { ImportPreviewSheet } from './importPreview'

type EmployeeIdentity = { id: number; clientId: number; employeeCode: string }

// The URL narrows the authorized directory. An invalid link must never expand to every employee.
export function payrollReviewEmployees<T extends EmployeeIdentity>(rows: T[], params: URLSearchParams, clientId: number) {
  const ids = new Set((params.get('employeeIds') ?? '').split(',').map(Number))
  if (!clientId || String(clientId) !== params.get('clientId') ||
      !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(params.get('payPeriod') ?? '') ||
      [...ids].some(id => !Number.isSafeInteger(id) || id <= 0)) return []
  return rows.filter(row => row.clientId === clientId && ids.has(row.id))
}

export function checkPayrollReviewUpload(sheets: ImportPreviewSheet[], employees: EmployeeIdentity[]) {
  const input = sheets.filter(sheet => !['references', 'instructions'].includes(sheet.name.trim().toLowerCase()))
  if (input.length !== 1 || input[0].name.trim().toLowerCase() !== 'employees' || !input[0].rows.length)
    throw Error('Download the employee update template and fill in the Employees sheet.')
  const { headers, rows } = input[0]
  const fields = headers.map(header => header.trim().toLowerCase().replaceAll(' ', ''))
  const id = fields.indexOf('employeeid'), code = fields.indexOf('employeecode')
  if (id < 0 || code < 0 || fields.lastIndexOf('employeeid') !== id || fields.lastIndexOf('employeecode') !== code)
    throw Error('Keep both Employee ID and Employee Code from the template.')
  const allowed = new Map(employees.map(row => [String(row.id), row.employeeCode.trim().toUpperCase()]))
  rows.forEach((row, index) => {
    const key = row[id]?.trim()
    if (!allowed.has(key) || allowed.get(key) !== row[code]?.trim().toUpperCase())
      throw Error(`Row ${index + 2} does not match this payroll review. Check Employee ID and Employee Code.`)
    allowed.delete(key)
  })
}
