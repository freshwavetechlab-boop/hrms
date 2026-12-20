import { useEffect, useState } from 'react'
import { Alert } from 'antd'
import { preflightEmployeeImport, type EmployeeImportReviewRow } from '../services/settingsService'
import { employeeConflictCells, employeeRowFindings, includeEmployeePreviewIssues, type EmployeeConflictCell } from '../utils/employeeImportIssues'
import { employeeCodeRowName } from '../utils/employeePreviewCodes'
import { buildXlsxBlob } from '../utils/xlsx'
import type { BulkUploadPreviewSheet } from './BulkUploadPreviewModal'
import type { BulkImportOperation } from '../utils/smartBulkImport'

type Props = { sheet: BulkUploadPreviewSheet; clientId: number; operation: BulkImportOperation }
type Check = Props & { issues: EmployeeImportReviewRow[]; error?: string }

export function EmployeeConflictValues({ cells, showClear }: { cells: EmployeeConflictCell[]; showClear: boolean }) {
  if (!cells.length) return null
  return <dl className="employee-conflict-values" aria-label="Conflicting values in this upload" data-testid="employee-import-conflict-values">
    {cells.map(({ column, value, clearable }, index) => <div key={index}>
      <dt>{column}</dt>
      <dd><bdi>{value}</bdi>{showClear && clearable && <small>Will clear</small>}</dd>
    </div>)}
  </dl>
}

export function EmployeeConflictList({ issues, sheet, showFields = false }: {
  issues: EmployeeImportReviewRow[]; sheet: BulkUploadPreviewSheet; showFields?: boolean
}) {
  const rows = new Map(sheet.rows.map((row, i) => [i + 2, row]))
  return <ul className="employee-code-issues" aria-label="Employees with issues">
    {issues.map(issue => {
      const name = issue.importedEmployeeName || employeeCodeRowName(sheet.headers, rows.get(issue.rowNumber) ?? [])
      const findings = employeeRowFindings(issue, sheet.headers, rows)
      return <li key={issue.rowNumber}>
        <b>Row {issue.rowNumber} · {name}</b>
        <div>{findings.map(({ column, message }) =>
          <div key={column + message}><strong>{column}</strong> · {message}</div>)}
          <EmployeeConflictValues cells={employeeConflictCells(issue, sheet.headers, rows, findings)} showClear={showFields} />
        </div>
      </li>
    })}
  </ul>
}

export default function EmployeeImportChecks({ sheet, clientId, operation }: Props) {
  const [result, setResult] = useState<Check>()
  useEffect(() => {
    if (!clientId || !sheet.rows.length) return
    let current = true
    const timer = window.setTimeout(async () => {
      try {
        const file = new File([buildXlsxBlob([{ name: 'Employees', rows: [sheet.headers, ...sheet.rows] }])], 'employee-preview.xlsx')
        const response = await preflightEmployeeImport(clientId, file, operation, false, false, false, true)
        if (!current) return
        if (!response.ok || !response.data?.rows?.length) throw Error()
        includeEmployeePreviewIssues(response.data, sheet.issues ?? [])
        const issues = response.data.rows.filter(row => row.blockingReasons.length || row.duplicateGroup || row.matchStatus === 'ProbableDuplicate')
        setResult({ sheet, operation, clientId, issues })
      } catch {
        if (current) setResult({ sheet, operation, clientId, issues: [], error: 'Could not finish the preview. Import will check the file again before saving.' })
      }
    }, 450)
    return () => { current = false; window.clearTimeout(timer) }
  }, [sheet, operation, clientId])
  if (!clientId || !sheet.rows.length) return null
  if (!result || result.sheet !== sheet || result.clientId !== clientId || result.operation !== operation)
    return <span role="status">Checking employee details…</span>
  if (result.error) return <Alert type="warning" showIcon message={result.error} />
  if (!result.issues.length) return <span role="status">Employee checks complete. Click Import to continue.</span>
  return <Alert type="error" className="employee-code-resolution" showIcon
    message={result.issues.length + (result.issues.length === 1 ? ' row needs attention' : ' rows need attention')}
    description={<>Click Import to review master values and employee issues before saving.
      <EmployeeConflictList sheet={sheet} issues={result.issues} />
    </>} />
}
