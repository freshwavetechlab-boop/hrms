import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Modal, Space } from 'antd'
import { ReloadOutlined, UploadOutlined } from '@ant-design/icons'
import { loadEmployeeSalaryInputsContext } from '../services/employeeSalaryInputsService'
import { getWorkLocationsResult } from '../services/settingsService'
import { buildEmployeeSalaryComponentsWorkbook, employeeSalaryComponentsModel, prepareEmployeeSalaryComponentsUpload, type EmployeeSalaryComponentsContext } from '../utils/employeeSalaryComponentsWorkbook'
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
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [unchangedRows, setUnchangedRows] = useState<number>()
  const [file, setFile] = useState<File>()
  const pending = useRef(false), generation = useRef(0)
  const run = async (action?: (current: Context) => void | Promise<void>) => {
    if (pending.current) return
    pending.current = true
    const token = generation.current
    setBusy(true); setError('')
    try {
      const [salary, locationResult] = await Promise.all([loadEmployeeSalaryInputsContext(clientId), getWorkLocationsResult()
        .catch(() => ({ ok: false, data: [], error: 'Work locations could not be loaded.' }))])
      if (token !== generation.current) return
      const current = { ...salary, locations: locationResult.data.filter(location => location.clientId === clientId) }
      setContext(current)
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
    generation.current++; pending.current = false
    void run()
    return () => { generation.current++; pending.current = false }
  }, [clientId]) // eslint-disable-line react-hooks/exhaustive-deps
  const hasScope = !!scope.state || scope.locationIds.length > 0 || scope.employeeIds !== null
  const selectedEmployees = useMemo(() => context ? employeeLocationSelection(clientId, context.employees, context.locations, scope).selectedEmployees : [], [clientId, context, scope])
  const { model, modelError } = useMemo(() => {
    if (!context) return {}
    try { return { model: employeeSalaryComponentsModel({ ...context, employees: selectedEmployees }) } }
    catch (failure) { return { modelError: failure instanceof Error ? failure.message : 'Salary columns could not be loaded.' } }
  }, [context, selectedEmployees])
  const missing = model ? model.employees.length - model.assignments.size : 0
  const uploadReady = file?.name.toLowerCase().endsWith('.xlsx') && selectedEmployees.length > 0
  const review = () => {
    if (!file || !uploadReady) return
    const token = generation.current
    setUnchangedRows(undefined)
    void run(async current => {
      const currentSelection = employeeLocationSelection(clientId, current.employees, current.locations, scope).selectedEmployees
      const allowedEmployees = hasScope ? new Set(currentSelection.map(employee => employee.id)) : undefined
      const prepared = await prepareEmployeeSalaryComponentsUpload(file, current, allowedEmployees)
      if (token !== generation.current || current.clientId !== clientId) return
      if (prepared.file) await onPrepared(prepared.file, prepared.unchangedRows)
      else setUnchangedRows(prepared.unchangedRows)
    })
  }
  return <Modal open title={`Bulk update salary component · ${clientName}`} width={700} onCancel={onClose}
    closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<Space wrap>
      <Button onClick={onClose} disabled={busy}>Close</Button>
      <Button type="primary" icon={<UploadOutlined />} loading={busy} disabled={!uploadReady} onClick={review}>Review salary updates</Button>
    </Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <p>Download the Excel with Monthly CTC and editable salary amounts. Update the values and upload the same file.</p>
      {context && <EmployeeLocationScopePicker clientId={clientId} employees={context.employees} locations={context.locations}
        scope={scope} disabled={busy} onChange={next => { setScope(next); setUnchangedRows(undefined); setError('') }} />}
      {model?.columns.length ? <EmployeeSalaryColumnPicker scope={hasScope ? `${clientId}:components:${model.columns.filter(column => !column.required).map(column => column.id).sort().join(',')}` : `${clientId}:components`} columns={model.columns} busy={busy}
        disabled={!model.employees.length} downloadLabel="Download salary components"
        onDownload={ids => void run(current => {
          const employees = employeeLocationSelection(clientId, current.employees, current.locations, scope).selectedEmployees
          downloadXlsx('employee-salary-components.xlsx', buildEmployeeSalaryComponentsWorkbook({ ...current, employees }, ids))
        })} /> : null}
      {!!missing && <Alert type="info" showIcon message={`${missing} employees need a salary template for component amounts. You can still update their Monthly CTC.`} />}
      {!!model?.assignments.size && model.columns.every(column => column.required) && <Alert type="info" showIcon
        message="Only Monthly CTC is editable in this Excel"
        description="The assigned templates supply the other salary amounts through formulas or fixed defaults." />}
      {modelError && <Alert type="error" showIcon message={modelError} />}
      <div inert={busy}><FileDropZone accept=".xlsx" title="Upload completed salary components" hint={hasScope
        ? 'Use a workbook for these employees. Blank keeps the current amount. Enter 0 to clear it.'
        : 'Use the downloaded Excel. Blank keeps the current amount. Enter 0 to clear it.'} fileName={file?.name}
        onFile={selected => { setFile(selected); setUnchangedRows(undefined); setError(selected.name.toLowerCase().endsWith('.xlsx') ? '' : 'Upload the downloaded .xlsx workbook.') }} /></div>
      {unchangedRows !== undefined && <Alert type="info" showIcon message="0 salary changes to import"
        description={`${unchangedRows} unchanged employee ${unchangedRows === 1 ? 'row' : 'rows'}. Enter the new amounts in Excel and upload again.`} />}
      <small>Edited amounts apply to Basic Pay and recur in payroll.</small>
      {error && <Alert type="error" showIcon message={error} action={<Button size="small" icon={<ReloadOutlined />} disabled={busy} onClick={() => void run()}>Retry</Button>} />}
    </Space>
  </Modal>
}
