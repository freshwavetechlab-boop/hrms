import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Modal, Space } from 'antd'
import { DownloadOutlined, ExclamationCircleFilled, UploadOutlined } from '@ant-design/icons'
import { loadEmployeeSalaryInputsContext, loadSalaryPreviews } from '../services/employeeSalaryInputsService'
import { getWorkLocationsResult } from '../services/settingsService'
import { employeeSalaryComponentsModel, type EmployeeSalaryComponentsContext } from '../utils/employeeSalaryComponentsWorkbook'
import { buildSalarySheet, reviewSalarySheet, type SalaryIssue, type SalaryReview } from '../utils/employeeSalarySheet'
import { emptyEmployeeLocationScope, employeeLocationSelection } from '../utils/employeeLocationScope'
import type { WorkLocation } from '../types/payroll'
import { downloadXlsx } from '../utils/xlsx'
import EmployeeLocationScopePicker from './EmployeeLocationScopePicker'
import EmployeeSalaryColumnPicker from './EmployeeSalaryColumnPicker'
import FileDropZone from './FileDropZone'

type Context = EmployeeSalaryComponentsContext & { locations: WorkLocation[] }

export default function EmployeeBulkSalaryComponents({ clientId, clientName, onClose, onPrepared }: {
  clientId: number; clientName: string; onClose: () => void; onPrepared: (file: File, unchangedRows: number) => Promise<void>
}) {
  const [context, setContext] = useState<Context>()
  const [scope, setScope] = useState(emptyEmployeeLocationScope)
  const [busy, setBusy] = useState(true), [error, setError] = useState('')
  const [hideModelError, setHideModelError] = useState(false)
  const [includeExisting, setIncludeExisting] = useState(false)
  const [summary, setSummary] = useState<SalaryReview>()
  const [downloadIssues, setDownloadIssues] = useState<SalaryIssue[]>([])
  const [file, setFile] = useState<File>()
  const pending = useRef(false), generation = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const run = async (action?: (current: Context) => void | Promise<void>) => {
    if (pending.current) return
    pending.current = true
    const token = generation.current
    setBusy(true); setError(''); setSummary(undefined); setDownloadIssues([])
    try {
      const [salary, locationResult] = await Promise.all([loadEmployeeSalaryInputsContext(clientId), getWorkLocationsResult()
        .catch(() => ({ ok: false, data: [], error: 'Work locations could not be loaded.' }))])
      if (token !== generation.current) return
      const current = { ...salary, locations: locationResult.data.filter(location => location.clientId === clientId) }
      setContext(current)
      setHideModelError(false)
      if (!locationResult.ok) {
        setError(locationResult.error || 'Work locations could not be loaded.')
        if (scope.state || scope.locationIds.length) return
      }
      await action?.(current)
    } catch (failure) {
      if (token === generation.current) setError(failure instanceof Error ? failure.message : 'Salary inputs could not be loaded.')
    } finally {
      if (token === generation.current) { pending.current = false; setBusy(false) }
    }
  }
  useEffect(() => {
    const request = new AbortController()
    generation.current++; pending.current = false; controller.current = request
    queueMicrotask(() => { if (!request.signal.aborted) void run() })
    return () => { generation.current++; pending.current = false; request.abort() }
  }, [clientId]) // eslint-disable-line react-hooks/exhaustive-deps
  const hasScope = !!scope.state || scope.locationIds.length > 0 || scope.employeeIds !== null
  const selectedEmployees = useMemo(() => context ? employeeLocationSelection(clientId, context.employees, context.locations, scope).selectedEmployees : [], [clientId, context, scope])
  const { model, modelError } = useMemo(() => {
    if (!context) return {}
    try { return { model: employeeSalaryComponentsModel({ ...context, employees: selectedEmployees }, true) } }
    catch (failure) { return { modelError: failure instanceof Error ? failure.message : 'Salary columns could not be loaded.' } }
  }, [context, selectedEmployees])
  const message = error || (!hideModelError && modelError)
  const missing = model ? model.employees.length - model.assignments.size : 0
  const uploadReady = file?.name.toLowerCase().endsWith('.xlsx') && selectedEmployees.length > 0
  const review = () => {
    if (!file || !uploadReady) return
    const token = generation.current
    void run(async current => {
      const currentSelection = employeeLocationSelection(clientId, current.employees, current.locations, scope).selectedEmployees
      const allowedEmployees = hasScope ? new Set(currentSelection.map(employee => employee.id)) : undefined
      const previews = await loadSalaryPreviews(clientId, currentSelection, controller.current?.signal)
      const prepared = await reviewSalarySheet(file, current, previews, allowedEmployees)
      if (token !== generation.current || current.clientId !== clientId) return
      if (prepared.file && !prepared.issues.length && !prepared.ignored) await onPrepared(prepared.file, prepared.unchangedRows)
      else setSummary(prepared)
    })
  }
  const download = (ids: string[]) => {
    const token = generation.current
    void run(async current => {
      const employees = employeeLocationSelection(clientId, current.employees, current.locations, scope).selectedEmployees
      const previews = await loadSalaryPreviews(clientId, employees, controller.current?.signal)
      if (token !== generation.current) return
      const result = buildSalarySheet({ ...current, employees }, ids, includeExisting, previews)
      downloadXlsx('employee-salary-components.xlsx', result.sheets)
      setDownloadIssues(result.issues)
    })
  }
  const issues = summary?.issues ?? downloadIssues
  const problem = !!message || !!issues.length || !!summary?.ignored
  const dismiss = () => { setSummary(undefined); setDownloadIssues([]); setError(''); setHideModelError(!!modelError) }
  const proceed = async () => {
    if (!summary?.file || busy) return
    setBusy(true)
    try { await onPrepared(summary.file, summary.unchangedRows); dismiss() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not review these changes.') }
    finally { setBusy(false) }
  }
  return <Modal open title={`Bulk update salary component · ${clientName}`} width={700} onCancel={onClose}
    closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<Space wrap>
      <Button onClick={onClose} disabled={busy}>Close</Button>
      <Button type="primary" icon={<UploadOutlined />} loading={busy} disabled={!uploadReady} onClick={review}>Review salary updates</Button>
    </Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <p>Edit the green cells and upload the same Excel. Blue cells show locked calculations for a full month, before attendance adjustments.</p>
      {context && <EmployeeLocationScopePicker clientId={clientId} employees={context.employees} locations={context.locations}
        scope={scope} disabled={busy} onChange={next => { setScope(next); dismiss(); setHideModelError(false) }} />}
      {model?.columns.length ? <EmployeeSalaryColumnPicker scope={hasScope ? `${clientId}:components-v3:${model.columns.filter(column => !column.required).map(column => column.id).sort().join(',')}` : `${clientId}:components-v3`} columns={model.columns} busy={busy}
        disabled={!model.employees.length} downloadLabel="Download salary components"
        label="Salary Components" downloadExtra={<Checkbox checked={includeExisting} disabled={busy}
          onChange={e => setIncludeExisting(e.target.checked)}>Include existing data</Checkbox>} onDownload={download} /> : null}
      {!!missing && <Alert type="info" showIcon message={`${missing} employees need a salary template for component amounts. You can still update their Monthly CTC.`} />}
      <div inert={busy}><FileDropZone accept=".xlsx" title="Upload completed salary components" hint={hasScope
        ? 'Use a workbook for these employees. Blank keeps the current amount. Enter 0 to clear it.'
        : 'Use the downloaded Excel. Blank keeps the current amount. Enter 0 to clear it.'} fileName={file?.name}
        onFile={selected => { setFile(selected); dismiss(); if (!selected.name.toLowerCase().endsWith('.xlsx')) setError('Upload the downloaded .xlsx workbook.') }} /></div>
      <small>Only changed amounts update the employee’s recurring Basic Pay. Payroll recalculates formulas automatically.</small>
    </Space>
    <Modal open={!!message || !!summary || !!issues.length} centered width={780} maskClosable={false} closable={!busy} keyboard={!busy} onCancel={dismiss}
      title={problem ? <span style={{ color: '#b42318', fontSize: 21 }}><ExclamationCircleFilled /> Check salary components</span> : 'No salary changes to import'}
      footer={<Space wrap>
        {summary?.exceptions && <Button icon={<DownloadOutlined />} onClick={() => {
          try { downloadXlsx('salary-exceptions.xlsx', summary.exceptions!) }
          catch { setError('Could not download the exceptions. Try again.') }
        }}>Download exceptions</Button>}
        <Button disabled={busy} onClick={dismiss}>Close</Button>
        {(!context || modelError) && <Button loading={busy} onClick={() => void run()}>Retry</Button>}
        {summary?.file && <Button type="primary" loading={busy} onClick={() => void proceed()}>Review {summary.changedRows} valid {summary.changedRows === 1 ? 'update' : 'updates'}</Button>}
      </Space>}>
      <div role={problem ? 'alert' : 'status'} style={{ padding: 20, borderRadius: 12, fontSize: 16, lineHeight: 1.6, overflowWrap: 'anywhere',
        ...(problem ? { background: '#fff1f0', border: '2px solid #d92d20', color: '#912018' } : {}) }}>
        {message && <strong style={{ display: 'block', maxHeight: '35vh', overflowY: 'auto', whiteSpace: 'pre-line' }}>{message}</strong>}
        {summary && <div>{summary.changedRows} ready · {summary.unchangedRows} unchanged · Rows to fix {new Set(issues.map(issue => issue.row)).size}</div>}
        {!!summary?.ignored && <strong>Ignored {summary.ignored} {summary.ignored === 1 ? 'change' : 'changes'} to calculated amounts. Edit the green inputs to change the calculation.</strong>}
        {!!issues.length && <>
          <div>{summary ? 'Download the exceptions, correct the rows and upload them again.' : 'The affected rows are marked in the Findings sheet.'}</div>
          <div style={{ maxHeight: '40vh', overflowY: 'auto', marginTop: 12 }}>
            {issues.map((issue, i) => <div key={i} style={{ padding: '10px 0', borderTop: '1px solid #fda29b' }}>
              <strong>Row {issue.row} · {issue.employee} · {issue.field}</strong><div>{issue.message}</div>
            </div>)}
          </div>
        </>}
      </div>
    </Modal>
  </Modal>
}
