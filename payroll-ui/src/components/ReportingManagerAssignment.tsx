import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Checkbox, Form, Modal, Select, Space, Spin } from 'antd'
import { getJsonResult, postJson } from '../services/apiClient'
import type { WorkflowReportingManager } from './ReportingManagerWorkspace'

type AssignmentOptions = {
  locations: { id: number; name: string }[]
  employees: { id: number; employeeCode: string; name: string; workLocationId: number; reportingManagerUserId?: number | null; reportingManagerId?: number | null }[]
}

export default function ReportingManagerAssignment({ clientId, manager, onClose, onSaved }: {
  clientId: number; manager: WorkflowReportingManager; onClose: () => void; onSaved: (message: string) => void
}) {
  const [options, setOptions] = useState<AssignmentOptions>()
  const [locationId, setLocationId] = useState<number>()
  // null selects the entire visible roster. An empty array is an explicit deselection.
  const [selection, setSelection] = useState<number[] | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void getJsonResult<AssignmentOptions>(`/api/workflows/reporting-managers/assignment-options?clientId=${clientId}`,
      { locations: [], employees: [] }, { loader: false, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setOptions(result.data)
      else setError(result.error)
    })
    return () => controller.abort()
  }, [clientId, retry])
  const eligible = useMemo(() => (options?.employees ?? []).filter(row => locationId && row.workLocationId === locationId && row.id !== manager.employeeId),
    [locationId, options, manager.employeeId])
  const selectedSet = selection === null ? null : new Set(selection)
  const selectedRows = selectedSet ? eligible.filter(row => selectedSet.has(row.id)) : eligible
  const selected = selectedRows.map(row => row.id)
  const changingManager = selectedRows.filter(row => row.reportingManagerUserId ? row.reportingManagerUserId !== manager.id
    : row.reportingManagerId && row.reportingManagerId !== manager.employeeId).length
  const employeeOptions = eligible.map(row => ({ value: row.id, label: `${row.employeeCode} · ${row.name}` }))
  const save = async () => {
    if (!locationId || !selected.length || saving) return
    setSaving(true)
    setError('')
    const result = await postJson(`/api/workflows/reporting-managers/${manager.id}/assign`,
      { clientId, workLocationId: locationId, employeeIds: selected }, { assignedCount: 0, selectedCount: 0 }, { loader: false, toast: false })
    setSaving(false)
    if (result.ok) onSaved(`Reporting manager saved for ${result.data.selectedCount} selected ${result.data.selectedCount === 1 ? 'employee' : 'employees'}.`)
    else {
      setSelection(selected)
      setError(result.error)
    }
  }
  return <Modal open title={`Assign employees · ${manager.displayName}`} onCancel={onClose}
    closable={!saving} keyboard={!saving} maskClosable={!saving} cancelButtonProps={{ disabled: saving }}
    okText={`Assign employees (${selected.length})`} okButtonProps={{ disabled: !selected.length }}
    confirmLoading={saving} onOk={() => void save()}>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => {
      setOptions(undefined); setRetry(value => value + 1)
    }}>Refresh choices</Button>} />}
    {!options && !error && <Spin aria-label="Loading employee choices" />}
    {options && <Form component="div" layout="vertical" disabled={saving}>
      <Form.Item label="Work location" htmlFor="reporting-manager-location">
        <Select<number> id="reporting-manager-location" placeholder="Choose a work location" showSearch optionFilterProp="label"
          value={locationId} options={options.locations.map(row => ({ value: row.id, label: row.name }))}
          onChange={value => { setLocationId(value); setSelection(null); setError('') }} />
      </Form.Item>
      <Form.Item label="Employees" htmlFor="reporting-manager-employees" extra={locationId && eligible.length === 0 ? 'No eligible employees at this work location.' : undefined}>
        <Select<number[]> id="reporting-manager-employees" mode="multiple" placeholder="Select employees" disabled={!locationId || saving}
          showSearch optionFilterProp="label" value={selected} options={employeeOptions} maxTagCount={2} onChange={setSelection} />
      </Form.Item>
      {eligible.length > 0 && <Space size="middle" wrap>
        <Checkbox checked={selected.length === eligible.length} indeterminate={selected.length > 0 && selected.length < eligible.length}
          onChange={event => setSelection(event.target.checked ? null : [])}>Select all ({eligible.length})</Checkbox>
        <span>{selected.length} selected</span>
      </Space>}
      {changingManager > 0 && <p>{changingManager} selected {changingManager === 1 ? 'employee will move' : 'employees will move'} from an existing manager to {manager.displayName}.</p>}
    </Form>}
  </Modal>
}
