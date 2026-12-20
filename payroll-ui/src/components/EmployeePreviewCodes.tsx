import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Input, Popconfirm, Space } from 'antd'
import { reviewEmployeeCodes, type EmployeeImportCodeSuggestion } from '../services/settingsService'
import { captureEmployeeCodeHints, employeeCodeColumn, employeeCodeRowName, employeeDraftPrefix, resolveDraftEmployeeCodes, type EmployeeCodeHintSnapshot } from '../utils/employeePreviewCodes'
import { downloadEmployeeIssueRows, employeeRowFindings } from '../utils/employeeImportIssues'
import { inferEmployeeCodeDigits, nextEmployeeCodePreview, type BulkImportOperation } from '../utils/smartBulkImport'
import { buildXlsxBlob } from '../utils/xlsx'
import type { BulkUploadPreviewSheet } from './BulkUploadPreviewModal'
import './EmployeePreviewCodes.css'

export default function EmployeePreviewCodes(p: { sheet: BulkUploadPreviewSheet; clientId: number; clientCode: string; reserved: string[]; operation: BulkImportOperation; onApply: (rows: string[][], mode: BulkImportOperation) => void; onHints?: (snapshot: EmployeeCodeHintSnapshot) => void;
  autoResolve?: boolean; autoResolveKey?: string; initialPrefix?: string; codeDigits?: number }) {
  const column = employeeCodeColumn(p.sheet.headers)
  const codes = p.sheet.rows.map(row => row[column] ?? '')
  const [prefix, setPrefix] = useState(() => p.initialPrefix || employeeDraftPrefix(codes, p.clientCode || employeeDraftPrefix(p.reserved, '')))
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [resolution, setResolution] = useState<{
    plan: ReturnType<typeof resolveDraftEmployeeCodes>
    byNumber: Map<number, string[]>
    reserved: string[]
  } | null>(null)
  const current = useRef(p.sheet.rows)
  current.current = p.sheet.rows
  const scope = useRef({ clientId: p.clientId, headers: p.sheet.headers, name: p.sheet.name, operation: p.operation })
  scope.current = { clientId: p.clientId, headers: p.sheet.headers, name: p.sheet.name, operation: p.operation }
  const mounted = useRef(true)
  const autoAttempt = useRef('')
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const blanks = codes.filter((value, i) => !value.trim() && p.sheet.rows[i].some(cell => cell?.trim())).length
  useEffect(() => {
    if (!p.autoResolve || !p.autoResolveKey || !blanks || autoAttempt.current === p.autoResolveKey) return
    autoAttempt.current = p.autoResolveKey
    void resolve(p.operation)
  }, [p.autoResolve, p.autoResolveKey, blanks, p.operation]) // eslint-disable-line react-hooks/exhaustive-deps
  const result = resolution?.plan.rows === p.sheet.rows ? resolution : null
  if (column < 0 || !blanks && !result) return null

  async function resolve(mode: BulkImportOperation) {
    const originalRows = p.sheet.rows
    const requestScope = scope.current
    const isCurrent = () => mounted.current && current.current === originalRows && scope.current.clientId === requestScope.clientId
      && scope.current.headers === requestScope.headers && scope.current.name === requestScope.name && scope.current.operation === requestScope.operation
    setWorking(true)
    setError('')
    setResolution(null)
    try {
      const file = new File([buildXlsxBlob([{ name: 'Employees', rows: [p.sheet.headers, ...originalRows] }])], 'employee-code-review.xlsx')
      const response = await reviewEmployeeCodes(p.clientId, file, mode === 'insert' ? 'insert' : 'upsert')
      if (!isCurrent()) return
      if (!response.ok) throw new Error(response.error || 'Could not check employee identities.')
      const review = response.data.rows.filter(row => row.sheet.toLowerCase() === 'employees' && row.rowNumber > 1)
      const reserved = [...p.reserved, ...(response.data.reservedEmployeeCodes ?? [])]
      const plan = resolveDraftEmployeeCodes(p.sheet, review, mode, prefix, reserved, p.codeDigits)
      p.onHints?.({ ...captureEmployeeCodeHints(p.clientId, p.sheet, review), prefix, reserved: response.data.reservedEmployeeCodes })
      setResolution({ plan, reserved, byNumber: new Map(plan.rows.map((row, i) => [i + 2, row])) })
      if (plan.rows !== originalRows) p.onApply(plan.rows, mode === 'upsert' && !plan.generated ? p.operation : mode)
    } catch (error) {
      if (isCurrent()) setError(error instanceof Error ? error.message : 'Could not check employee identities.')
    } finally { if (mounted.current) setWorking(false) }
  }
  const reserved = [...(result?.reserved ?? p.reserved), ...codes]
  const digits = p.codeDigits ?? inferEmployeeCodeDigits(prefix, reserved)
  const downloadIssues = () => {
    if (!result) return
    try {
      downloadEmployeeIssueRows(p.sheet.headers, result.byNumber, result.plan.issues)
      setError('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not download the issues. Try again.')
    }
  }
  return <Alert type={error || result?.plan.issues.length ? 'error' : blanks ? 'info' : 'success'}
    className="employee-code-resolution"
    message={blanks ? `${blanks} ${blanks === 1 ? 'row needs' : 'rows need'} an employee code` : 'Employee codes ready'}
    description={<>
    {blanks > 0 && <Space wrap>
      <label>Code prefix <Input size="small" aria-label="Employee code prefix" style={{ width: 110 }} disabled={working} value={prefix} onChange={event => { setPrefix(event.target.value.trim().toUpperCase()); setResolution(null); setError('') }} /></label>
      {prefix && p.operation !== 'update' && <span>Next code for eligible new employees · {nextEmployeeCodePreview(prefix, digits, reserved)}</span>}
      <Button size="small" loading={working} disabled={!p.clientId || p.operation !== 'update' && !prefix} onClick={() => void resolve(p.operation)}>{p.operation === 'update' ? 'Resolve missing codes' : 'Resolve and generate missing codes'}</Button>
      {p.operation === 'update' && !!result?.plan.newCount && <Button size="small" disabled={working || !prefix} onClick={() => void resolve('upsert')}>Switch to add new + update existing and generate codes</Button>}
    </Space>}
    {error && <div role="alert">{error}</div>}
    {result && <div className="employee-code-resolution-summary">
      <span role="status">{result.plan.recovered} existing codes filled · {result.plan.generated} new codes generated · {result.plan.issues.length} unresolved</span>
      {!!result.plan.issues.length && <Button data-testid="employee-code-download-issues" onClick={downloadIssues}>Download exceptions ({result.plan.issues.length})</Button>}
    </div>}
    {!!result?.plan.issues.length && <ul className="employee-code-issues" aria-label="Unresolved employee codes">
      {result.plan.issues.map(row => <li key={row.rowNumber}>
        <b>Row {row.rowNumber} · {employeeCodeRowName(p.sheet.headers, result.byNumber.get(row.rowNumber)!)}</b>
        <div>{employeeRowFindings(row, p.sheet.headers, result.byNumber).map(finding =>
          <div key={finding.column + finding.message}><strong>{finding.column}</strong> · {finding.message}</div>)}</div>
      </li>)}
    </ul>}
  </>} />
}

export function EmployeePreviewCodeCandidates(p: { candidates: EmployeeImportCodeSuggestion[]; rowNumber: number; disabled?: boolean; isUsed: (code: string) => boolean; onSelect: (code: string) => void;
  newEmployeeCode?: string; onConfirmNew?: (code: string) => void }) {
  if (!p.candidates.length) return null
  return <section className="employee-preview-code-candidates" aria-label={`Existing employee suggestions row ${p.rowNumber}`}>
    <small>Existing employees · selected client</small>
    {p.candidates.map(candidate => {
      const used = p.isUsed(candidate.employeeCode)
      return <article key={candidate.employeeId}>
        <header><b>{candidate.employeeCode}</b><Button size="small" data-testid={`employee-code-suggestion-${p.rowNumber}-${candidate.employeeId}`}
          disabled={p.disabled || used} onClick={() => { if (!p.disabled && !p.isUsed(candidate.employeeCode)) p.onSelect(candidate.employeeCode.trim()) }}>Use code</Button></header>
        <strong>{candidate.employeeName}</strong>
        <div className="employee-preview-code-details">
          {candidate.mobile && <span>Mobile · {candidate.mobile}</span>}
          {candidate.bankAccountNo && <span>Account · {candidate.bankAccountNo}</span>}
        </div>
        <span className="employee-preview-code-reason">{candidate.matchReasons.join(' · ')}</span>
        {used && <span className="employee-preview-code-used">Code already used in another upload row</span>}
      </article>
    })}
    {p.newEmployeeCode && p.onConfirmNew && <Popconfirm title="This is a different employee?" description="Use a new code only after comparing the existing employees above. Existing records are not changed."
      okText="Confirm new employee" cancelText="Review matches" onConfirm={() => { const code = p.newEmployeeCode?.trim(); if (code && !p.disabled && !p.isUsed(code)) p.onConfirmNew?.(code) }}>
      <Button size="small" data-testid={`employee-code-new-${p.rowNumber}`} disabled={p.disabled || p.isUsed(p.newEmployeeCode)}>Different employee · use {p.newEmployeeCode}</Button>
    </Popconfirm>}
    <small>Compare the details before choosing. Identity review still applies.</small>
  </section>
}
