import type { EmployeeImportPreflight } from '../services/settingsService'

export function normalizeEmployeeImportPreflight(value: EmployeeImportPreflight): EmployeeImportPreflight {
  const rows = Array.isArray(value?.rows) ? value.rows.map((row, index) => ({
    ...row,
    rowNumber: Number(row?.rowNumber || index + 2),
    sheet: String(row?.sheet || 'Employees'),
    proposedEmployeeCode: String(row?.proposedEmployeeCode || ''),
    matchStatus: String(row?.matchStatus || 'New'),
    matchedEmployeeId: Number(row?.matchedEmployeeId || 0) || null,
    matchedEmployeeCode: row?.matchedEmployeeCode ? String(row.matchedEmployeeCode) : null,
    matchedEmployeeName: row?.matchedEmployeeName ? String(row.matchedEmployeeName) : null,
    matchReasons: Array.isArray(row?.matchReasons) ? row.matchReasons.map(String).filter(Boolean) : [],
    blockingReasons: Array.isArray(row?.blockingReasons) ? row.blockingReasons.map(String).filter(Boolean) : [],
    changes: Array.isArray(row?.changes) ? row.changes.map(change => ({
      ...change,
      field: String(change?.field || ''),
      label: String(change?.label || change?.field || 'Field'),
      oldValue: change?.oldValue === null || change?.oldValue === undefined ? '' : String(change.oldValue),
      newValue: change?.newValue === null || change?.newValue === undefined ? '' : String(change.newValue),
      sensitive: Boolean(change?.sensitive),
      payrollImpact: Boolean(change?.payrollImpact)
    })) : [],
    candidateEmployees: Array.isArray(row?.candidateEmployees) ? row.candidateEmployees.map(candidate => ({
      employeeId: Number(candidate?.employeeId || 0),
      employeeCode: String(candidate?.employeeCode || ''),
      employeeName: String(candidate?.employeeName || ''),
      matchReasons: Array.isArray(candidate?.matchReasons) ? candidate.matchReasons.map(String).filter(Boolean) : [],
      changes: Array.isArray(candidate?.changes) ? candidate.changes.map(change => ({
        ...change,
        field: String(change?.field || ''),
        label: String(change?.label || change?.field || 'Field'),
        oldValue: change?.oldValue === null || change?.oldValue === undefined ? '' : String(change.oldValue),
        newValue: change?.newValue === null || change?.newValue === undefined ? '' : String(change.newValue),
        sensitive: Boolean(change?.sensitive),
        payrollImpact: Boolean(change?.payrollImpact)
      })) : []
    })).filter(candidate => candidate.employeeId > 0) : [],
    identityEvidence: Array.isArray(row?.identityEvidence) ? row.identityEvidence.map(evidence => ({
      field: String(evidence?.field || ''),
      label: String(evidence?.label || evidence?.field || 'Identifier'),
      uploadedValue: String(evidence?.uploadedValue || ''),
      sensitive: Boolean(evidence?.sensitive),
      candidates: Array.isArray(evidence?.candidates) ? evidence.candidates.map(candidate => ({
        employeeId: Number(candidate?.employeeId || 0),
        employeeCode: String(candidate?.employeeCode || ''),
        employeeName: String(candidate?.employeeName || ''),
        existingValue: String(candidate?.existingValue || '')
      })).filter(candidate => candidate.employeeId > 0) : []
    })) : [],
    canResolveConflict: Boolean(row?.canResolveConflict)
  })) : []
  return {
    reviewToken: String(value?.reviewToken || ''),
    totalRows: Number(value?.totalRows || rows.length),
    canImport: value?.canImport === true,
    requiresConfirmation: Boolean(value?.requiresConfirmation),
    rows,
    errors: Array.isArray(value?.errors) ? value.errors.map(String).filter(Boolean) : []
  }
}
