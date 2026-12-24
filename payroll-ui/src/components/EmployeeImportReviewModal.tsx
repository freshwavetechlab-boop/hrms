import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Drawer, Empty, Modal, Space, Tag } from 'antd'
import { EmployeeConflictList, EmployeeConflictValues } from './EmployeeImportChecks'
import { employeeConflictCells, type EmployeeConflictCell } from '../utils/employeeImportIssues'
import type { BulkUploadPreviewSheet } from './BulkUploadPreviewModal'
import { ArrowRightOutlined, CheckCircleOutlined, DownloadOutlined, ExclamationCircleOutlined, SafetyCertificateOutlined, StopOutlined } from '@ant-design/icons'
import type {
  EmployeeImportCandidateEmployee,
  EmployeeImportDecision,
  EmployeeImportDuplicateGroup,
  EmployeeImportIdentityEvidence,
  EmployeeImportPreflight,
  EmployeeImportReviewChange,
  EmployeeImportReviewRow
} from '../services/settingsService'
import type { BulkImportOperation } from '../utils/smartBulkImport'
import './EmployeeImportReviewModal.css'

type DecisionAction = EmployeeImportDecision['action']
type FieldChoice = 'keepExisting' | 'useImported'

type Props = {
  open: boolean
  fileName: string
  operation: BulkImportOperation
  mappedSalaryImport?: boolean
  review: EmployeeImportPreflight | null
  busy?: boolean
  startError?: string
  onCancel: () => void
  onDownloadIssues?: (rows: EmployeeImportReviewRow[]) => Promise<void>
  uploadSheet?: BulkUploadPreviewSheet
  onClearConflicts?: (rows: EmployeeImportReviewRow[], individual?: boolean) => void
  onResolveManagers?: () => void
  onConfirm: (decisions: EmployeeImportDecision[]) => void
}

export default function EmployeeImportReviewModal(p: Props) {
  const rows = useMemo(() => normalizeRows(p.review?.rows), [p.review?.rows])
  const uploadRows = useMemo(() => new Map(p.uploadSheet?.rows.map((row, i) => [i + 2, row])), [p.uploadSheet])
  const [manualSkips, setManualSkips] = useState(new Set<string>())
  const reviewRows = useMemo(() => rows.filter(row => rowNeedsReview(row) || manualSkips.has(rowKey(row))), [rows, manualSkips])
  const previousRows = useRef(new Map<string, EmployeeImportReviewRow>())
  const editingRow = useRef('')
  const [decisions, setDecisions] = useState<Record<string, DecisionAction>>({})
  const [targets, setTargets] = useState<Record<string, number>>({})
  const [fieldChoices, setFieldChoices] = useState<Record<string, Record<string, FieldChoice>>>({})
  const [selectedRows, setSelectedRows] = useState<string[]>([])
  const [acknowledged, setAcknowledged] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const [exportCount, setExportCount] = useState(0)
  const [step, setStep] = useState<'clear' | 'skip' | 'review'>('clear')
  const contentRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!p.open) return
    // A row edit can also resolve its duplicate partner. Carry forward only decisions
    // whose matches, proposed changes and conflicts survived the new preflight.
    const prior = previousRows.current
    const nextDecisions: typeof decisions = {}
    const nextTargets: typeof targets = {}
    const nextChoices: typeof fieldChoices = {}
    const nextSelected: string[] = []
    for (const row of reviewRows) {
      const key = rowKey(row)
      const unchanged = editingRow.current && key !== editingRow.current && prior.has(key) && JSON.stringify(prior.get(key)) === JSON.stringify(row)
      if (!prior.has(key) || selectedRows.includes(key)) nextSelected.push(key)
      if (unchanged) {
        if (decisions[key]) nextDecisions[key] = decisions[key]
        if (targets[key]) nextTargets[key] = targets[key]
        if (fieldChoices[key]) nextChoices[key] = fieldChoices[key]
        continue
      }
      if ((key !== editingRow.current && manualSkips.has(key)) || (isConflict(row) && !duplicateGroup(row) && !canResolve(row)))
        nextDecisions[key] = 'skip'
      if ((!isConflict(row) || duplicateGroup(row)) && positiveNumber(row.matchedEmployeeId))
        nextTargets[key] = Number(row.matchedEmployeeId)
    }
    previousRows.current = new Map(reviewRows.map(row => [rowKey(row), row]))
    if (editingRow.current) {
      const edited = editingRow.current
      setManualSkips(current => { const next = new Set(current); next.delete(edited); return next })
      editingRow.current = ''
    }
    setDecisions(nextDecisions)
    setTargets(nextTargets)
    setFieldChoices(nextChoices)
    setSelectedRows(nextSelected)
    setExportCount(0)
    setExportError('')
    setAcknowledged(false)
  }, [p.open, p.review?.reviewToken])

  const pendingRows = reviewRows.filter(row => rowIsPending(row, decisions[rowKey(row)], targets[rowKey(row)], fieldChoices[rowKey(row)], p.operation))
  const skipped = reviewRows.filter(row => decisions[rowKey(row)] === 'skip').length
  const accepted = reviewRows.length - skipped - pendingRows.length
  const automaticRows = Math.max(0, Number(p.review?.totalRows || rows.length) - reviewRows.length)
  const errors = cleanStrings(p.review?.errors)
  const hasRowConflict = rows.some(isConflict)
  const globallyBlocked = p.review?.canImport === false && !hasRowConflict
  const hasImportableRows = accepted > 0 || automaticRows > 0
  const duplicateChoiceValid = reviewRows.every(row => !duplicateGroup(row)
    || reviewRows.filter(member => duplicateGroup(member)?.key === duplicateGroup(row)!.key && decisions[rowKey(member)] === 'update').length <= 1)
  const canContinue = Boolean(p.review?.reviewToken) && !exporting && !p.busy
    && !globallyBlocked
    && !errors.length
    && !pendingRows.length
    && duplicateChoiceValid
    && acknowledged
    && hasImportableRows
  const selectedKeys = new Set(selectedRows)
  const selectedReviewRows = reviewRows.filter(row => selectedKeys.has(rowKey(row)))
  const bulkDisabled = Boolean(p.busy || exporting || globallyBlocked || errors.length || !p.review?.reviewToken)
  const targetOccurrences = new Map<number, number>()
  for (const row of rows) {
    const targetId = resolvedTargetId(row, targets[rowKey(row)])
    if (targetId && decisions[rowKey(row)] !== 'skip') targetOccurrences.set(targetId, (targetOccurrences.get(targetId) ?? 0) + 1)
  }
  const pendingKeys = new Set(pendingRows.map(rowKey))
  const conflictRows = reviewRows.filter(row => isConflict(row) && (!duplicateGroup(row) || pendingKeys.has(rowKey(row))))
  const selectedPending = selectedReviewRows.filter(row => pendingKeys.has(rowKey(row)))
  const readyUpdates = p.operation === 'insert' ? [] : pendingRows.filter(row => {
    const key = rowKey(row), targetId = resolvedTargetId(row, targets[key])
    if (duplicateGroup(row) && decisions[key] !== 'update') return false
    return decisions[key] !== 'insert' && targetOccurrences.get(targetId) === 1 && safeForBulkImportedChoice(row, targetId)
  })
  const bulkUpdates = readyUpdates.filter(row => selectedKeys.has(rowKey(row)))
  const readyKeys = new Set(readyUpdates.map(rowKey))
  const issueRows = reviewRows.filter(row => decisions[rowKey(row)] === 'skip'
    || pendingKeys.has(rowKey(row)) && !readyKeys.has(rowKey(row)))
  const canExportIssues = p.onDownloadIssues && issueRows.length > 0 && issueRows.every(row => row.rowNumber >= 2 && /^employees?$/i.test(row.sheet))
  const bulkKeepRows = selectedReviewRows.filter(row => decisions[rowKey(row)] !== 'skip'
    && resolvedTargetId(row, targets[rowKey(row)]) > 0 && criticalChanges(row, targets[rowKey(row)]).length > 0)
  const individualReviewCount = selectedPending.length - bulkUpdates.length
  const salaryUpdateMode = p.mappedSalaryImport && p.operation === 'update'
  const matchedSalaryRows = salaryUpdateMode ? selectedReviewRows.filter(row => {
    const key = rowKey(row), targetId = resolvedTargetId(row, targets[key])
    if (decisions[key] === 'skip' || targetOccurrences.get(targetId) !== 1 || !isExactSalaryUpdate(row, targetId)) return false
    const fields = changesFor(row, targetId)
    // Preserve an individual reviewer's decision to keep a current amount.
    return !fields.some(change => fieldChoices[key]?.[change.field] === 'keepExisting')
      && (decisions[key] !== 'update' || fields.some(change => !fieldChoices[key]?.[change.field]))
  }) : []

  const markSkipped = (items: EmployeeImportReviewRow[], skip: boolean) => setManualSkips(current => {
    const next = new Set(current)
    for (const row of items) {
      if (skip) next.add(rowKey(row))
      else next.delete(rowKey(row))
    }
    return next
  })
  const choose = (row: EmployeeImportReviewRow, action: DecisionAction) => {
    const key = rowKey(row)
    const group = duplicateGroup(row)
    if (group && action === 'update') { chooseDuplicate(group, row); return }
    if (isConflict(row) && !canResolve(row) && action !== 'skip') return
    if (action === 'update' && resolvedTargetId(row, targets[key]) <= 0) return
    markSkipped([row], action === 'skip')
    setDecisions(current => ({ ...current, [key]: action }))
  }

  const chooseDuplicate = (group: EmployeeImportDuplicateGroup, retained: EmployeeImportReviewRow) => {
    if (p.busy || p.operation === 'insert' || duplicateGroup(retained)?.key !== group.key) return
    const members = reviewRows.filter(row => duplicateGroup(row)?.key === group.key)
    if (members.length !== group.rows.length || !members.some(row => rowKey(row) === rowKey(retained))) return
    markSkipped([retained], false)
    markSkipped(members.filter(row => rowKey(row) !== rowKey(retained)), true)
    setDecisions(current => ({ ...current, ...Object.fromEntries(members.map(row => [rowKey(row), rowKey(row) === rowKey(retained) ? 'update' as const : 'skip' as const])) }))
    setTargets(current => ({ ...current, [rowKey(retained)]: group.employeeId }))
    setAcknowledged(false)
  }

  const jumpToConflict = () => {
    const target = contentRef.current?.querySelector<HTMLElement>('[data-conflict-target="true"]')
    const scroller = target?.closest<HTMLElement>('.ant-drawer-body')
    if (!target || !scroller) return
    scroller.scrollTo({ top: scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12, behavior: 'smooth' })
    target.focus({ preventScroll: true })
  }

  const chooseTarget = (row: EmployeeImportReviewRow, employeeId: number) => {
    const key = rowKey(row)
    if (!candidateEmployees(row).some(candidate => candidate.employeeId === employeeId)) return
    const group = duplicateGroup(row)
    if (group) { if (employeeId === group.employeeId) chooseDuplicate(group, row); return }
    markSkipped([row], false)
    setTargets(current => ({ ...current, [key]: employeeId }))
    setFieldChoices(current => {
      const next = { ...current }
      delete next[key]
      return next
    })
    setDecisions(current => ({ ...current, [key]: 'update' }))
  }

  const chooseField = (row: EmployeeImportReviewRow, field: string, choice: FieldChoice) => {
    const key = rowKey(row)
    setFieldChoices(current => ({ ...current, [key]: { ...(current[key] ?? {}), [field]: choice } }))
  }

  const selectAll = () => setSelectedRows(reviewRows.map(rowKey))
  const deselectAll = () => setSelectedRows([])
  const toggleRow = (row: EmployeeImportReviewRow, checked: boolean) => {
    const key = rowKey(row)
    setSelectedRows(current => checked ? Array.from(new Set([...current, key])) : current.filter(value => value !== key))
  }

  const applyBulkFields = (choice: FieldChoice, eligible = choice === 'useImported' ? bulkUpdates : bulkKeepRows) => {
    if (bulkDisabled) return
    setFieldChoices(current => {
      const next = { ...current }
      for (const row of eligible) {
        const key = rowKey(row)
        const defaults = Object.fromEntries(criticalChanges(row, targets[key]).map(change => [change.field, choice]))
        next[key] = choice === 'useImported' ? { ...defaults, ...current[key] } : { ...current[key], ...defaults }
      }
      return next
    })
    if (choice === 'useImported') setDecisions(current => ({ ...current, ...Object.fromEntries(eligible.map(row => [rowKey(row), 'update' as const])) }))
    setAcknowledged(false)
  }

  const skipSelected = () => {
    markSkipped(selectedReviewRows, true)
    setDecisions(current => ({ ...current, ...Object.fromEntries(selectedReviewRows.map(row => [rowKey(row), 'skip' as const])) }))
  }

  const popupIssues = issueRows.filter(row => isConflict(row) || isProbable(row))
  const directSkip = !!p.uploadSheet && automaticRows > 0 && popupIssues.length === reviewRows.length
  const skipAndDownload = async () => {
    if (bulkDisabled || !canExportIssues || !p.onDownloadIssues) return
    setExportError('')
    setExporting(true)
    try {
      const skippedRows = p.uploadSheet && step !== 'review' ? popupIssues : issueRows
      await p.onDownloadIssues(skippedRows)
      if (directSkip && step !== 'review') {
        p.onConfirm(skippedRows.map(row => ({ rowNumber: row.rowNumber, sheet: row.sheet, action: 'skip' })))
        return
      }
      applyBulkFields('useImported', readyUpdates)
      markSkipped(skippedRows, true)
      setDecisions(current => ({
        ...current,
        ...Object.fromEntries(skippedRows.map(row => [rowKey(row), 'skip' as const]))
      }))
      setExportCount(skippedRows.length)
      setStep('review')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not download the Excel file. Try again.')
    } finally {
      setExporting(false)
    }
  }

  const acceptSalaryUpdates = () => {
    const acceptedDecisions: Record<string, DecisionAction> = {}
    const acceptedFields: Record<string, Record<string, FieldChoice>> = {}
    for (const row of matchedSalaryRows) {
      const key = rowKey(row)
      acceptedDecisions[key] = 'update'
      acceptedFields[key] = Object.fromEntries(changesFor(row, resolvedTargetId(row, targets[key])).map(change => [change.field, 'useImported']))
    }
    setDecisions(current => ({ ...current, ...acceptedDecisions }))
    setFieldChoices(current => ({ ...current, ...acceptedFields }))
    setAcknowledged(false)
  }

  const submit = () => {
    if (!canContinue) return
    p.onConfirm(reviewRows.map(row => {
      const key = rowKey(row)
      const action = decisions[key] ?? 'skip'
      const employeeId = resolvedTargetId(row, targets[key])
      return {
        rowNumber: row.rowNumber,
        sheet: row.sheet,
        action,
        ...(action === 'update' && employeeId > 0 ? { employeeId } : {}),
        ...(action === 'update' && Object.keys(fieldChoices[key] ?? {}).length ? { fieldChoices: fieldChoices[key] } : {})
      }
    }))
  }

  const clearable = popupIssues.filter(row => row.clearableColumns?.length)
  const clearing = step === 'clear' && clearable.length > 0 && !!p.onClearConflicts
  if (p.open && p.uploadSheet && canExportIssues && popupIssues.length > 0 && step !== 'review') {
    const allBlocked = popupIssues.length === rows.length
    const count = clearable.reduce((total, row) => total + (row.clearableColumns?.length ?? 0), 0)
    return <Modal open centered width={830} className="employee-conflict-dialog" maskClosable={false}
      closable={!p.busy && !exporting} keyboard={!p.busy && !exporting} onCancel={p.onCancel}
      title={<div className="employee-conflict-title"><ExclamationCircleOutlined />
        <div><small>EMPLOYEE IMPORT · {popupIssues.length} OF {rows.length} ROWS FLAGGED</small>
          <div>{clearing ? 'Clear the highlighted values?' : 'Save the exceptions in Excel?'}</div></div></div>}
      footer={<div className="employee-conflict-actions">
        {p.onResolveManagers && <Button disabled={bulkDisabled} onClick={p.onResolveManagers}>Fix reporting managers</Button>}
        {clearing ? <>
          <Button disabled={bulkDisabled} data-testid="employee-keep-values" onClick={() => setStep('skip')}>Keep values</Button>
          <Button type="primary" data-testid="employee-clear-values" loading={p.busy} disabled={bulkDisabled}
            onClick={() => p.onClearConflicts?.(clearable)}>Clear {count} {count === 1 ? 'value' : 'values'} &amp; continue</Button>
        </> : <>
          {!!clearable.length && <Button type="text" disabled={bulkDisabled} onClick={() => setStep('clear')}>Back</Button>}
          <Button data-testid="employee-review-individually" disabled={bulkDisabled} onClick={() => setStep('review')}>Review individually</Button>
          <Button type="primary" data-testid="employee-skip-exceptions" disabled={bulkDisabled} icon={<DownloadOutlined />} loading={exporting}
            onClick={skipAndDownload}>{allBlocked ? 'Download exceptions' : directSkip ? 'Skip, download & import' : 'Skip & download Excel'}</Button>
        </>}
      </div>}>
      <p>{clearing
        ? 'Only the listed cells in this upload will be emptied, including all copies of a duplicate. Blank cells keep saved values. We’ll recheck the rows and continue the import.'
        : (allBlocked ? 'Every row needs review. ' : 'Continue with the other rows after downloading the flagged ones. ') +
          'Correct the Employees sheet using Findings, then upload the Excel file again.'}</p>
      {(exportError || p.startError) && <Alert type="error" showIcon message={exportError || p.startError} />}
      <EmployeeConflictList sheet={p.uploadSheet} issues={clearing ? clearable : popupIssues} showFields={clearing} />
    </Modal>
  }
  return <Drawer
    className="employee-import-review-drawer"
    width="min(1180px, 98vw)"
    placement="right"
    open={p.open}
    closable={!p.busy && !exporting}
    maskClosable={!p.busy && !exporting}
    keyboard={!p.busy && !exporting}
    onClose={p.onCancel}
    title={<>
      <div className="employee-import-review-title">
        <span>EMPLOYEE IDENTITY REVIEW</span>
        <b>Resolve matches before bulk import</b>
        <small>{p.fileName} / {operationLabel(p.operation)}</small>
      </div>
      <section className="employee-import-review-actions" inert={exporting || p.busy}>
        <div>
          <b>{selectedReviewRows.length} selected</b>
          <span>{bulkUpdates.length} matched updates ready to confirm{individualReviewCount > 0 ? ` · ${individualReviewCount} need individual review` : ''}.</span>
          {canExportIssues && readyUpdates.length > 0 && <span>Skip all issues prepares clear matches using Excel values and keeps your individual choices.</span>}
        </div>
        <Space wrap>
          {p.onResolveManagers && <Button disabled={bulkDisabled} onClick={p.onResolveManagers}>Fix reporting managers</Button>}
          <Checkbox data-testid="employee-import-select-all"
            checked={reviewRows.length > 0 && selectedReviewRows.length === reviewRows.length}
            indeterminate={selectedReviewRows.length > 0 && selectedReviewRows.length < reviewRows.length}
            disabled={!reviewRows.length || p.busy}
            onChange={event => event.target.checked ? selectAll() : deselectAll()}>Select all</Checkbox>
          <Button data-testid="employee-import-deselect-all" onClick={deselectAll} disabled={!selectedRows.length}>Deselect all</Button>
          {salaryUpdateMode && reviewRows.some(row => isExactSalaryUpdate(row, resolvedTargetId(row, targets[rowKey(row)]))) && <Button data-testid="employee-import-accept-salary"
            disabled={!matchedSalaryRows.length || !!p.busy || globallyBlocked || !!errors.length || !p.review?.reviewToken}
            onClick={acceptSalaryUpdates}>Accept matched salary updates ({matchedSalaryRows.length})</Button>}
          <Button data-testid="employee-import-bulk-keep" disabled={bulkDisabled || !bulkKeepRows.length} onClick={() => applyBulkFields('keepExisting')}>Keep HRMS values</Button>
          <Button data-testid="employee-import-bulk-import" type="primary" disabled={bulkDisabled || !bulkUpdates.length} onClick={() => applyBulkFields('useImported')}>Use imported values · Confirm {bulkUpdates.length} {bulkUpdates.length === 1 ? 'update' : 'updates'}</Button>
          {(!canExportIssues || selectedReviewRows.length < reviewRows.length) &&
            <Button data-testid="employee-import-bulk-skip" danger icon={<StopOutlined />} disabled={!selectedReviewRows.length || p.busy} onClick={skipSelected}>Skip selected</Button>}
          {canExportIssues && <Button data-testid="employee-import-export-issues" icon={<DownloadOutlined />} loading={exporting} disabled={bulkDisabled} onClick={skipAndDownload}>
            Skip all issues &amp; download Excel ({issueRows.length})
          </Button>}
        </Space>
      </section>
    </>}
    footer={<div className="employee-import-review-footer" inert={exporting || p.busy}>
      <div>
        <b>{accepted} confirmed / {automaticRows} clear / {skipped} skipped</b>
        <span>{pendingRows.length ? `${pendingRows.length} row(s) still need a complete decision` : 'Every flagged row has an explicit decision.'}</span>
      </div>
      <label className={`employee-import-review-ack${globallyBlocked ? ' disabled' : ''}`}>
        <Checkbox data-testid="employee-import-review-acknowledge" checked={acknowledged} disabled={globallyBlocked || p.busy} onChange={event => setAcknowledged(event.target.checked)} />
        <span><b>I reviewed the employee targets and field-level choices shown above.</b><small>Saved Keep HRMS choices are retained when you confirm matched updates.</small></span>
      </label>
      <Space wrap>
        <Button disabled={p.busy} onClick={p.onCancel}>Cancel import</Button>
        <Button data-testid="employee-import-review-confirm" type="primary" loading={p.busy} disabled={!canContinue} onClick={submit}>Import reviewed rows</Button>
      </Space>
    </div>}
  >
    <div ref={contentRef} className="employee-import-review" data-testid="employee-import-review" inert={exporting || p.busy}>
      <section className="employee-import-review-hero">
        <div className="employee-import-review-icon"><SafetyCertificateOutlined /></div>
        <div><h3>No employee will be silently duplicated</h3><p>Compare uploaded identifiers with HRMS candidates, choose the correct employee, and decide every critical field before importing.</p></div>
        <div className="employee-import-review-summary">
          <span><b>{p.review?.totalRows ?? rows.length}</b>Total rows</span>
          <span><b>{reviewRows.length}</b>Need review</span>
          <button type="button" data-testid="employee-import-conflicts-tile" aria-label={`Go to conflict rows (${conflictRows.length})`} disabled={!conflictRows.length} onClick={jumpToConflict}><b>{conflictRows.length}</b>Conflicts</button>
        </div>
      </section>

      {exportCount > 0 && <Alert type="success" showIcon
        message={`Downloaded ${exportCount} ${exportCount === 1 ? 'row' : 'rows'} for correction`}
        description="Use Findings to correct the Employees sheet, then upload the same file again." />}
      {exportError && <Alert type="error" showIcon message={exportError} />}
      {globallyBlocked && <Alert type="error" showIcon message="This import cannot continue" description="The API reported a fatal identity validation error. Correct the spreadsheet and run the review again." />}
      {!exportCount && !globallyBlocked && p.review?.canImport === false && hasRowConflict && <Alert type="warning" showIcon message="All rows need correction"
        description={canExportIssues ? 'Download the rows, fix the issues listed in Findings and upload the file again.' : 'Correct the highlighted errors and review the file again.'} />}
      {!!errors.length && <Alert type="error" showIcon message="Preflight validation failed" description={errors.map(error => <div key={error}>{error}</div>)} />}
      {p.startError && <Alert type="error" showIcon message={p.startError} />}
      {!p.review?.reviewToken && <Alert type="error" showIcon message="Review token is missing" description="Run employee preflight again. Import is blocked without a server-issued review token." />}

      <div className="employee-import-review-list">
        {reviewRows.length ? reviewRows.map(row => {
          const key = rowKey(row)
          const group = duplicateGroup(row)
          return <Fragment key={key}>
            {group && group.rows[0]?.sheet === row.sheet && group.rows[0]?.rowNumber === row.rowNumber && <section className="employee-import-duplicate-group" data-testid="employee-import-duplicate-group" data-conflict-target={group.rows.some(member => pendingKeys.has(`${member.sheet}:${member.rowNumber}`)) ? 'true' : undefined} tabIndex={-1}>
              <header><div><b>Duplicate rows for {group.employeeName || group.employeeCode}</b><span>{group.employeeCode} · {group.rows.map(member => `Row ${member.rowNumber}`).join(' and ')}</span></div><Tag color="gold">Keep one row</Tag></header>
              <p>These upload rows identify the same Employee Master record. Choose the row to use; the other rows will be skipped. Amounts are not combined.</p>
              <div className="employee-import-duplicate-options">{group.rows.map(member => {
                const memberRow = reviewRows.find(item => item.sheet === member.sheet && item.rowNumber === member.rowNumber)
                const kept = decisions[`${member.sheet}:${member.rowNumber}`] === 'update'
                return <Button key={`${member.sheet}:${member.rowNumber}`} data-testid={`employee-import-duplicate-keep-${member.rowNumber}`} type={kept ? 'primary' : 'default'} disabled={p.busy || !memberRow || p.operation === 'insert'} onClick={() => { if (memberRow) chooseDuplicate(group, memberRow) }}>
                  <b>{kept ? 'Keeping' : 'Keep'} row {member.rowNumber}</b><span>{member.employeeName || member.employeeCode || group.employeeName}</span><small>{kept ? 'Other duplicate rows skipped' : `Skip ${group.rows.filter(other => other !== member).map(other => `row ${other.rowNumber}`).join(', ')}`}</small>
                </Button>
              })}</div>
              <small>Review the retained row's salary and sensitive-field choices below before importing.</small>
            </section>}
            <ReviewRow
            row={row}
            cells={p.uploadSheet && isConflict(row) ? employeeConflictCells(row, p.uploadSheet.headers, uploadRows) : []}
            allowClear={!!p.onClearConflicts}
            clearing={!!p.busy && editingRow.current === key}
            onClear={() => {
              if (bulkDisabled || !row.clearableColumns?.length || !p.onClearConflicts) return
              editingRow.current = key
              setStep('review')
              p.onClearConflicts([row], true)
            }}
            operation={p.operation}
            selected={selectedKeys.has(key)}
            targetEmployeeId={targets[key]}
            decision={decisions[key]}
            fieldChoices={fieldChoices[key] ?? {}}
            onSelected={checked => toggleRow(row, checked)}
            onTarget={employeeId => chooseTarget(row, employeeId)}
            onChoose={action => choose(row, action)}
            onFieldChoice={(field, choice) => chooseField(row, field, choice)}
            conflictTarget={conflictRows.some(conflict => rowKey(conflict) === key) && !group}
          /></Fragment>
      }) : <Empty description="No conflicts remain. Confirm below to import the reviewed rows." />}
      </div>
    </div>
  </Drawer>
}

type ReviewRowProps = {
  row: EmployeeImportReviewRow
  cells: EmployeeConflictCell[]
  allowClear: boolean
  clearing: boolean
  onClear: () => void
  operation: BulkImportOperation
  selected: boolean
  targetEmployeeId?: number
  decision?: DecisionAction
  fieldChoices: Record<string, FieldChoice>
  conflictTarget?: boolean
  onSelected: (checked: boolean) => void
  onTarget: (employeeId: number) => void
  onChoose: (action: DecisionAction) => void
  onFieldChoice: (field: string, choice: FieldChoice) => void
}

function ReviewRow(p: ReviewRowProps) {
  const { row } = p
  const conflict = isConflict(row)
  const duplicate = duplicateGroup(row)
  const probable = isProbable(row)
  const candidates = candidateEmployees(row)
  const targetId = resolvedTargetId(row, p.targetEmployeeId)
  const target = candidates.find(candidate => candidate.employeeId === targetId)
  const matched = targetId > 0
  const resolvable = conflict && canResolve(row) && candidates.length > 0
  const canConfirm = Boolean(duplicate) || !conflict || (resolvable && matched)
  const confirmAction: DecisionAction = p.operation === 'insert' && probable ? 'insert' : matched ? 'update' : 'insert'
  const confirmLabel = duplicate ? 'Keep this row · skip other duplicates' : confirmAction === 'update' ? 'Use selected employee - Update' : probable ? 'Keep as separate new employee' : 'Confirm new employee'
  const blockingReasons = Array.from(new Set(cleanStrings(row.blockingReasons)))
  const matchReasons = Array.from(new Set(cleanStrings(row.matchReasons))).filter(reason => !blockingReasons.includes(reason))
  const changes = changesFor(row, targetId)
  const evidence = identityEvidence(row).map(item => ({
    ...item, candidates: item.candidates.filter(candidate => candidate.existingValue.trim())
  })).filter(item => item.candidates.length > 0)
  const clearFields = p.allowClear && p.cells.filter(cell => cell.clearable).map(cell => cell.column).join(', ')
  return <article
    className={`employee-import-review-row${conflict ? ' conflict' : probable ? ' probable' : ' matched'}${p.selected ? ' selected' : ''}`}
    data-testid="employee-import-review-row"
    data-row-number={row.rowNumber}
    data-match-status={row.matchStatus}
    data-conflict-target={p.conflictTarget ? 'true' : undefined}
    tabIndex={-1}
  >
    <header>
      <Checkbox data-testid="employee-import-row-select" checked={p.selected} onChange={event => p.onSelected(event.target.checked)} aria-label={`Select review row ${row.rowNumber}`} />
      <div>
        <span>ROW {row.rowNumber} / {row.sheet || 'Employees'}</span>
        <h4>{row.importedEmployeeName && row.importedEmployeeName + ' · '}{row.proposedEmployeeCode || (conflict ? 'No employee code' : 'Employee code will be generated')}</h4>
        {matched && <p>Target employee: <b>{target?.employeeName || row.matchedEmployeeName || target?.employeeCode || row.matchedEmployeeCode || `Employee #${targetId}`}</b></p>}
      </div>
      <Tag color={conflict ? 'red' : probable ? 'gold' : 'green'} icon={conflict ? <StopOutlined /> : probable ? <ExclamationCircleOutlined /> : <CheckCircleOutlined />}>{statusLabel(row)}</Tag>
    </header>

    {conflict && !duplicate && <Alert
      type="error"
      showIcon
      data-testid="employee-import-row-conflict"
      message={resolvable ? `Choose the correct employee for row ${row.rowNumber}` : `Row ${row.rowNumber} needs correction`}
      description={blockingReasons.length
        ? <ul className="employee-import-conflict-reasons">{blockingReasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
        : 'Check the employee matches below.'}
    />}
    {!!p.cells.length && <EmployeeConflictValues cells={p.cells} showClear={p.allowClear} />}
    {!!matchReasons.length && <div className="employee-import-match-reasons">{matchReasons.map(reason => <Tag key={reason}>{reason}</Tag>)}</div>}
    {!!evidence.length && <IdentityEvidence evidence={evidence} selectedTargetId={targetId} />}

    {duplicate && <Alert type={p.decision === 'update' ? 'success' : 'warning'} showIcon message={p.decision === 'update' ? `Row ${row.rowNumber} will be kept for ${duplicate.employeeName || duplicate.employeeCode}` : p.decision === 'skip' ? `Row ${row.rowNumber} will be skipped` : `Duplicate upload row for ${duplicate.employeeName || duplicate.employeeCode}`} description={`${duplicate.employeeCode} appears in rows ${duplicate.rows.map(member => member.rowNumber).join(', ')}. Use the row selector above to keep exactly one.`} />}
    {resolvable && <CandidatePicker row={row} candidates={candidates} selectedTargetId={p.targetEmployeeId} onTarget={p.onTarget} />}
    {!conflict && (probable || isIdentifierMatch(row)) && !matched && <Alert type="warning" showIcon message="Select or correct the existing employee" description="This possible duplicate cannot update until one employee target is known." />}

    {!!changes.length && <div className="employee-import-change-table enhanced">
      <div className="employee-import-change-head"><span>Field</span><span>Current HRMS value</span><span>Imported value</span><span>Decision</span></div>
      {changes.map((change, index) => <ChangeRow
        key={`${change.field}-${index}`}
        change={change}
        choice={p.fieldChoices[change.field]}
        disabled={p.decision === 'skip' || (conflict && !matched)}
        importedBlocked={importedValueOwnedByAnotherEmployee(row, change.field, targetId)}
        onChoice={choice => p.onFieldChoice(change.field, choice)}
      />)}
    </div>}

    <footer>
      <div><b>Row decision</b><span>{clearFields ? <>Clear <strong>{clearFields}</strong> from this upload row only.</> : duplicate ? 'Keep this source row or skip it. Other rows for this employee cannot be imported together.' : conflict && !resolvable ? 'Correct this row in Excel and upload it again, or skip it for this import.' : conflict && !matched ? 'Choose exactly one target employee first.' : matched ? 'Confirm the target and all critical field choices, or skip.' : 'Confirm the new employee or skip.'}</span></div>
      <Space wrap className={clearFields ? 'employee-import-row-actions' : undefined}>
        {canConfirm && <Button data-testid="employee-import-decision-confirm" type={p.decision === confirmAction ? 'primary' : 'default'} disabled={conflict && !matched} onClick={() => p.onChoose(confirmAction)}>{confirmLabel}</Button>}
        {clearFields && <Button data-testid="employee-import-decision-clear" className="employee-import-clear"
          title={'Clear ' + clearFields + ' from row ' + row.rowNumber} loading={p.clearing} onClick={p.onClear}>Clear</Button>}
        <Button data-testid="employee-import-decision-skip" danger={p.decision !== 'skip'} type={p.decision === 'skip' ? 'primary' : 'default'} onClick={() => p.onChoose('skip')}>Skip this row</Button>
      </Space>
    </footer>
  </article>
}

function CandidatePicker({ row, candidates, selectedTargetId, onTarget }: { row: EmployeeImportReviewRow; candidates: EmployeeImportCandidateEmployee[]; selectedTargetId?: number; onTarget: (employeeId: number) => void }) {
  return <section className="employee-import-candidate-picker" data-testid="employee-import-candidate-picker">
    <header><div><b>Choose the employee this row belongs to</b><span>HRMS will not choose between different employees automatically.</span></div><Tag color={row.canResolveConflict ? 'blue' : 'red'}>{candidates.length} candidate(s)</Tag></header>
    <div>{candidates.map(candidate => <button
      type="button"
      key={candidate.employeeId}
      className={selectedTargetId === candidate.employeeId ? 'selected' : ''}
      data-testid="employee-import-candidate-select"
      data-employee-id={candidate.employeeId}
      onClick={() => onTarget(candidate.employeeId)}
    >
      <span>{selectedTargetId === candidate.employeeId ? <CheckCircleOutlined /> : <i />}</span>
      <b>{candidate.employeeName || candidate.employeeCode}</b>
      <small>{candidate.employeeCode} / {cleanStrings(candidate.matchReasons).join(', ') || 'Identity candidate'}</small>
    </button>)}</div>
  </section>
}

function IdentityEvidence({ evidence, selectedTargetId }: { evidence: EmployeeImportIdentityEvidence[]; selectedTargetId: number }) {
  return <section className="employee-import-evidence" data-testid="employee-import-identity-evidence">
    <header><b>Matches in Employee Master</b></header>
    <div>{evidence.map((item, index) => <div className="employee-import-evidence-row" key={`${item.field}-${index}`}>
      <span className="employee-import-evidence-label">{item.label || humanize(item.field)}</span>
      <Tag className="employee-import-evidence-uploaded" data-testid="employee-import-uploaded-identifier" color="blue">{displayValue(item.uploadedValue)}</Tag>
      <ArrowRightOutlined />
      <div>{item.candidates.map(candidate => <Tag
        key={`${item.field}-${candidate.employeeId}`}
        className={selectedTargetId === candidate.employeeId ? 'selected' : ''}
        data-testid="employee-import-candidate-identifier"
        data-employee-id={candidate.employeeId}
        color={selectedTargetId === candidate.employeeId ? 'purple' : 'default'}
      >{candidate.employeeCode || candidate.employeeName}: {displayValue(candidate.existingValue)}</Tag>)}</div>
    </div>)}</div>
  </section>
}

function ChangeRow({ change, choice, disabled, importedBlocked, onChoice }: { change: EmployeeImportReviewChange; choice?: FieldChoice; disabled: boolean; importedBlocked: boolean; onChoice: (choice: FieldChoice) => void }) {
  const sensitive = Boolean(change.sensitive) || inferredSensitive(change.field || change.label)
  const payroll = Boolean(change.payrollImpact) || inferredPayrollImpact(change.field || change.label)
  const critical = sensitive || payroll
  return <div className="employee-import-change-row" data-testid="employee-import-review-change" data-field={change.field}>
    <div><b>{change.label || humanize(change.field)}</b><span>{sensitive && <Tag color="red">Sensitive</Tag>}{payroll && <Tag color="purple">Payroll impact</Tag>}</span></div>
    <code title={stringValue(change.oldValue)}>{displayValue(change.oldValue)}</code>
    <code className="new-value" title={stringValue(change.newValue)}>{displayValue(change.newValue)}</code>
    <div className="employee-import-field-decisions">
      {critical ? <>
        <Button data-testid="employee-import-field-choice-keep" className={choice === 'keepExisting' ? 'selected keep' : ''} type={choice === 'keepExisting' ? 'primary' : 'default'} disabled={disabled} onClick={() => onChoice('keepExisting')}>Keep HRMS</Button>
        <Button data-testid="employee-import-field-choice-import" className={choice === 'useImported' ? 'selected imported' : ''} type={choice === 'useImported' ? 'primary' : 'default'} disabled={disabled || importedBlocked} onClick={() => onChoice('useImported')}>Use imported</Button>
        {importedBlocked && <small data-testid="employee-import-field-choice-blocked">Already belongs to another employee. Keep HRMS.</small>}
      </> : <Tag color="blue">Standard update</Tag>}
    </div>
  </div>
}

function normalizeRows(rows: EmployeeImportReviewRow[] | undefined): EmployeeImportReviewRow[] {
  if (!Array.isArray(rows)) return []
  const normalized = rows.map((row, index) => ({
    ...row,
    rowNumber: Number(row?.rowNumber || index + 2),
    sheet: stringValue(row?.sheet) || 'Employees',
    proposedEmployeeCode: stringValue(row?.proposedEmployeeCode),
    matchStatus: stringValue(row?.matchStatus) || 'New',
    matchReasons: cleanStrings(row?.matchReasons),
    blockingReasons: cleanStrings(row?.blockingReasons),
    changes: normalizeChanges(row?.changes),
    candidateEmployees: Array.isArray(row?.candidateEmployees) ? row.candidateEmployees.map(candidate => ({
      employeeId: Number(candidate?.employeeId || 0),
      employeeCode: stringValue(candidate?.employeeCode),
      employeeName: stringValue(candidate?.employeeName),
      matchReasons: cleanStrings(candidate?.matchReasons),
      changes: normalizeChanges(candidate?.changes)
    })).filter(candidate => candidate.employeeId > 0) : [],
    identityEvidence: Array.isArray(row?.identityEvidence) ? row.identityEvidence.map(evidence => ({
      field: stringValue(evidence?.field),
      label: stringValue(evidence?.label || evidence?.field),
      uploadedValue: stringValue(evidence?.uploadedValue),
      sensitive: Boolean(evidence?.sensitive),
      candidates: identityCandidates(evidence).filter(candidate => candidate.employeeId > 0)
    })) : [],
    canResolveConflict: Boolean(row?.canResolveConflict),
    duplicateGroup: normalizeDuplicateGroup(row?.duplicateGroup)
  }))
  return normalized.map(row => {
    const group = row.duplicateGroup
    if (!group) return row
    const valid = !row.blockingReasons.length && row.matchedEmployeeId === group.employeeId
      && group.rows.some(member => member.sheet === row.sheet && member.rowNumber === row.rowNumber)
      && group.rows.every(member => normalized.some(other => other.sheet === member.sheet && other.rowNumber === member.rowNumber
        && !other.blockingReasons.length && other.matchedEmployeeId === group.employeeId && other.duplicateGroup?.key === group.key))
    return valid ? row : { ...row, duplicateGroup: undefined }
  })
}

function normalizeDuplicateGroup(group: EmployeeImportDuplicateGroup | null | undefined): EmployeeImportDuplicateGroup | undefined {
  if (!group || !stringValue(group.key) || !positiveNumber(group.employeeId) || !Array.isArray(group.rows) || group.rows.length < 2) return undefined
  const rows = group.rows.map(member => ({ rowNumber: Number(member.rowNumber), sheet: stringValue(member.sheet) || 'Employees', employeeCode: stringValue(member.employeeCode), employeeName: stringValue(member.employeeName) }))
  if (rows.some(member => !Number.isSafeInteger(member.rowNumber) || member.rowNumber < 2) || new Set(rows.map(member => `${member.sheet}:${member.rowNumber}`)).size !== rows.length) return undefined
  return { key: stringValue(group.key), employeeId: Number(group.employeeId), employeeCode: stringValue(group.employeeCode), employeeName: stringValue(group.employeeName), rows }
}

function duplicateGroup(row: EmployeeImportReviewRow) {
  return row.duplicateGroup
}

function normalizeChanges(changes: EmployeeImportReviewChange[] | undefined) {
  return Array.isArray(changes) ? changes.map(change => ({
    ...change,
    field: stringValue(change?.field),
    label: stringValue(change?.label || change?.field),
    oldValue: stringValue(change?.oldValue),
    newValue: stringValue(change?.newValue),
    sensitive: Boolean(change?.sensitive),
    payrollImpact: Boolean(change?.payrollImpact)
  })) : []
}

function candidateEmployees(row: EmployeeImportReviewRow) {
  return Array.isArray(row.candidateEmployees) ? row.candidateEmployees : []
}

function identityEvidence(row: EmployeeImportReviewRow) {
  return Array.isArray(row.identityEvidence) ? row.identityEvidence : []
}

function identityCandidates(evidence: EmployeeImportIdentityEvidence) {
  return Array.isArray(evidence?.candidates) ? evidence.candidates.map(candidate => ({
    employeeId: Number(candidate?.employeeId || 0),
    employeeCode: stringValue(candidate?.employeeCode),
    employeeName: stringValue(candidate?.employeeName),
    existingValue: stringValue(candidate?.existingValue)
  })) : []
}

function changesFor(row: EmployeeImportReviewRow, employeeId: number) {
  if (duplicateGroup(row)) return row.changes ?? []
  const candidate = candidateEmployees(row).find(item => item.employeeId === employeeId)
  return candidate?.changes?.length ? candidate.changes : row.changes ?? []
}

function criticalChanges(row: EmployeeImportReviewRow, employeeId?: number) {
  return changesFor(row, Number(employeeId || row.matchedEmployeeId || 0)).filter(change =>
    Boolean(change.sensitive || change.payrollImpact) || inferredSensitive(change.field || change.label) || inferredPayrollImpact(change.field || change.label))
}

function resolvedTargetId(row: EmployeeImportReviewRow, selectedTargetId?: number) {
  if (duplicateGroup(row)) return duplicateGroup(row)!.employeeId
  if (positiveNumber(selectedTargetId)) return Number(selectedTargetId)
  return !isConflict(row) && positiveNumber(row.matchedEmployeeId) ? Number(row.matchedEmployeeId) : 0
}

function isExactSalaryUpdate(row: EmployeeImportReviewRow, targetId: number) {
  if (!safeForBulkImportedChoice(row, targetId)) return false
  if (!['MatchedByEmployeeCode', 'MatchedByEmployeeId', 'DuplicateWorkbookRows'].includes(row.matchStatus)) return false
  const code = identityEvidence(row).find(evidence => evidence.field === 'employeeCode')
  if (!code?.uploadedValue.trim() || code.candidates.length !== 1 || code.candidates[0].employeeId !== targetId) return false
  if (code.uploadedValue.trim().toUpperCase() !== stringValue(row.matchedEmployeeCode).toUpperCase()) return false
  const changes = changesFor(row, targetId)
  return changes.length > 0 && changes.every(change => change.payrollImpact && !change.sensitive
    && (change.field === 'annualCtc' || change.field === 'salaryTemplateId' || /^salaryInput:[1-9]\d*$/.test(change.field)))
}

function canResolve(row: EmployeeImportReviewRow) {
  return Boolean(row.canResolveConflict) && candidateEmployees(row).length > 0
}

function safeForBulkImportedChoice(row: EmployeeImportReviewRow, targetId: number) {
  if (!targetId || targetId !== row.matchedEmployeeId || isConflict(row) && !duplicateGroup(row) || row.canResolveConflict) return false
  if (!['MatchedByEmployeeCode', 'MatchedByEmployeeId', 'MatchedByIdentifiers', 'DuplicateWorkbookRows'].includes(row.matchStatus)) return false
  const candidates = candidateEmployees(row)
  if (candidates.length !== 1 || candidates[0].employeeId !== targetId) return false
  return !identityEvidence(row).some(evidence => evidence.candidates.some(candidate => candidate.employeeId !== targetId))
}

function importedValueOwnedByAnotherEmployee(row: EmployeeImportReviewRow, field: string, targetEmployeeId: number) {
  if (targetEmployeeId <= 0) return false
  const evidence = identityEvidence(row).find(item => normalizedStatus(item.field) === normalizedStatus(field))
  return Boolean(evidence?.candidates.some(candidate => candidate.employeeId > 0 && candidate.employeeId !== targetEmployeeId))
}

function rowIsPending(row: EmployeeImportReviewRow, action: DecisionAction | undefined, selectedTargetId: number | undefined, choices: Record<string, FieldChoice> | undefined, operation: BulkImportOperation) {
  if (action === 'skip') return false
  if (!action) return true
  const targetId = resolvedTargetId(row, selectedTargetId)
  if (action === 'update' && targetId <= 0) return true
  if (isConflict(row) && !duplicateGroup(row) && (!canResolve(row) || targetId <= 0)) return true
  if (action === 'update') {
    const critical = criticalChanges(row, targetId)
    if (critical.some(change => !choices?.[change.field])) return true
  }
  if (operation === 'update' && action === 'insert') return true
  return false
}

function rowNeedsReview(row: EmployeeImportReviewRow) {
  return isConflict(row)
    || isProbable(row)
    || isIdentifierMatch(row)
    || (row.changes ?? []).some(change => Boolean(change.sensitive || change.payrollImpact) || inferredSensitive(change.field || change.label) || inferredPayrollImpact(change.field || change.label))
}

function isConflict(row: EmployeeImportReviewRow) {
  const status = normalizedStatus(row.matchStatus)
  return Boolean(duplicateGroup(row)) || cleanStrings(row.blockingReasons).length > 0 || ['conflict', 'blocked', 'ambiguous', 'multiple', 'duplicateworkbookrows'].some(value => status.includes(value))
}

function isProbable(row: EmployeeImportReviewRow) {
  const status = normalizedStatus(row.matchStatus)
  return ['probable', 'possible', 'similar', 'nameaddress'].some(value => status.includes(value))
}

function isIdentifierMatch(row: EmployeeImportReviewRow) {
  const status = normalizedStatus(row.matchStatus)
  if (['matchedbyidentifier', 'identifiermatch', 'secondaryidentifier', 'identitymatch'].some(value => status.includes(value))) return true
  return cleanStrings(row.matchReasons).some(reason => {
    const key = normalizedStatus(reason)
    return ['mobile', 'phone', 'aadhaar', 'aadhar', 'pan', 'bankaccount', 'nameaddress'].some(value => key.includes(value))
  })
}

function isExisting(row: EmployeeImportReviewRow) {
  const status = normalizedStatus(row.matchStatus)
  return positiveNumber(row.matchedEmployeeId) || candidateEmployees(row).length > 0 || ['existing', 'exact', 'matched', 'update'].some(value => status.includes(value))
}

function statusLabel(row: EmployeeImportReviewRow) {
  if (duplicateGroup(row)) return 'Duplicate upload row'
  if (isConflict(row)) return canResolve(row) ? 'Choose employee' : 'Blocked'
  if (isProbable(row)) return 'Probable duplicate'
  if (isExisting(row)) return 'Existing employee'
  return 'Sensitive change'
}

function normalizedStatus(value: string) {
  return stringValue(value).toLowerCase().replace(/[^a-z0-9]/g, '')
}

function cleanStrings(values: string[] | undefined) {
  return Array.isArray(values) ? values.map(stringValue).filter(Boolean) : []
}

function stringValue(value: unknown) {
  return value === null || value === undefined ? '' : String(value).trim()
}

function displayValue(value: unknown) {
  return stringValue(value) || 'Blank'
}

function positiveNumber(value: unknown) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0
}

function rowKey(row: EmployeeImportReviewRow) {
  return `${row.sheet || 'Employees'}:${row.rowNumber}`
}

function operationLabel(operation: BulkImportOperation) {
  if (operation === 'insert') return 'Add new employees only'
  if (operation === 'update') return 'Update existing employees only'
  return 'Add new + update existing'
}

function inferredSensitive(value: string) {
  const key = normalizedStatus(value)
  return ['mobile', 'phone', 'aadhaar', 'aadhar', 'pan', 'bankaccount', 'ifsc', 'workemail', 'portalaccess', 'active'].some(item => key.includes(item))
}

function inferredPayrollImpact(value: string) {
  const key = normalizedStatus(value)
  return ['salary', 'ctc', 'wage', 'bank', 'payment', 'active', 'portalaccess'].some(item => key.includes(item))
}

function humanize(value: string) {
  return stringValue(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ') || 'Field'
}
