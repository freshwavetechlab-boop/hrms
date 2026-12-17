import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Form, Input, Modal, Space, Spin, Tag } from 'antd'
import { setEmployeeAnnualCtc } from '../services/employeeBulkAnnualCtc'
import { applyBulkEmployeeDelete, previewBulkEmployeeDelete } from '../services/employeeBulkDelete'
import DataTable from './DataTable'

export type EmployeeBulkSelectionKind = 'annual-ctc' | 'delete'

type Props = {
  kind: EmployeeBulkSelectionKind
  clientId: number
  clientName: string
  employeeIds: number[]
  onClose: () => void
  onApplied: (deletedIds: number[]) => void
}

type DeletePreview = NonNullable<Awaited<ReturnType<typeof previewBulkEmployeeDelete>>['data']>
type DeleteResult = NonNullable<Awaited<ReturnType<typeof applyBulkEmployeeDelete>>['data']>

export default function EmployeeBulkSelectionAction({ kind, clientId, clientName, employeeIds, onClose, onApplied }: Props) {
  const deleting = kind === 'delete'
  const [amount, setAmount] = useState('')
  const [preview, setPreview] = useState<DeletePreview | null>(null)
  const [loading, setLoading] = useState(deleting)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [deleteResult, setDeleteResult] = useState<DeleteResult | null>(null)
  const [ctcResult, setCtcResult] = useState<{ updated: number; unchanged: number } | null>(null)
  const amountValid = /^\d{1,16}(?:\.\d{1,2})?$/.test(amount.trim())

  useEffect(() => {
    if (!deleting) return
    const request = new AbortController()
    setError(''); setPreview(null); setLoading(true)
    const load = async () => {
      try {
        const result = await previewBulkEmployeeDelete(clientId, employeeIds, request.signal)
        if (request.signal.aborted) return
        if (!result.ok || !result.data) throw Error(result.error || 'The deletion review could not be loaded.')
        setPreview(result.data)
      } catch (failure) {
        if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : 'The deletion review could not be loaded.')
      } finally {
        if (!request.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => request.abort()
  }, [clientId, deleting, employeeIds, retry])

  const eligibleCount = preview?.eligibleEmployeeIds.length ?? 0
  const completed = !!deleteResult || !!ctcResult
  const canApply = !busy && !loading && !completed && (deleting ? eligibleCount > 0 : amountValid)
  const apply = async () => {
    if (!canApply || pending.current) return
    pending.current = true
    setBusy(true); setError('')
    try {
      if (deleting && preview) {
        const result = await applyBulkEmployeeDelete(clientId, preview.reviewToken)
        if (!result.ok || !result.data) throw Error(result.error || 'Employee deletion could not be confirmed.')
        setDeleteResult(result.data)
        if (result.data.deletedEmployeeIds.length) onApplied(result.data.deletedEmployeeIds)
      } else {
        const result = await setEmployeeAnnualCtc(clientId, employeeIds, amount.trim())
        if (!result.ok || !result.data) throw Error(result.error || 'Annual CTC could not be updated.')
        setCtcResult(result.data)
        if (result.data.updated) onApplied([])
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The employee update could not be confirmed.')
      if (deleting) setPreview(null)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const reviewRows = deleteResult
    ? [...(preview?.employees.filter(row => !row.canDelete) ?? []), ...deleteResult.blockedEmployees]
    : preview?.employees ?? []
  const blocked = deleteResult ? reviewRows.length : employeeIds.length - eligibleCount

  return <Modal open title={deleting ? 'Review permanent employee deletion' : 'Set Annual CTC'} width={deleting ? 'min(820px, 96vw)' : 'min(460px, 96vw)'}
    bodyStyle={{ maxHeight: '65dvh', overflowY: 'auto' }} closable={!busy} maskClosable={!busy} keyboard={!busy}
    onCancel={() => { if (!busy) onClose() }} confirmLoading={busy} onOk={() => void apply()}
    okText={deleting ? `Permanently delete${eligibleCount ? ` (${eligibleCount})` : ''}` : `Apply to ${employeeIds.length}`}
    okButtonProps={{ danger: deleting, disabled: !canApply }} cancelButtonProps={{ disabled: busy }}
    footer={completed ? <Button onClick={onClose}>Close</Button> : undefined}>
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <Space wrap><strong>{clientName}</strong><Tag>{employeeIds.length} selected employees</Tag></Space>
      {error && <Alert type="error" showIcon message={error} action={deleting && !preview && !loading ? <Button size="small" onClick={() => setRetry(value => value + 1)}>Retry review</Button> : undefined} />}
      {loading && <div role="status"><Spin size="small" /> Checking employee mappings…</div>}
      {ctcResult && <Alert type="success" showIcon message={`${ctcResult.updated} updated · ${ctcResult.unchanged} already had this CTC`} />}
      {deleteResult && <Alert type={blocked ? 'warning' : 'success'} showIcon message={`${deleteResult.deletedEmployeeIds.length} permanently deleted · ${blocked} blocked`} />}
      {preview && !deleteResult && eligibleCount > 0 && <Alert type="warning" showIcon message="This permanently removes the eligible employee records." />}
      {preview && !deleteResult && <Space wrap><Tag color="green">{eligibleCount} eligible</Tag>{blocked > 0 && <Tag color="orange">{blocked} blocked</Tag>}</Space>}
      {reviewRows.length > 0 && <DataTable rows={reviewRows} getRowId={row => row.employeeId} hideExport pageSizeOptions={[10, 25, 50]} columns={[
        { key: 'employeeCode', label: 'Code', width: 120 },
        { key: 'employeeName', label: 'Employee', width: 220, wrap: true },
        { key: 'status', label: 'Status', width: 110, value: row => row.canDelete ? 'Eligible' : 'Blocked' },
        { key: 'links', label: 'Blocking links', width: 280, value: row => row.links.join(', '), wrap: true },
      ]} />}
      {!deleting && !ctcResult && <Form layout="vertical"><Form.Item label="Annual CTC for all selected employees" required>
        <Input aria-label="Annual CTC for all selected employees" inputMode="decimal" prefix="₹" value={amount} disabled={busy}
          onChange={event => setAmount(event.target.value)} status={amount && !amountValid ? 'error' : undefined} />
      </Form.Item></Form>}
    </Space>
  </Modal>
}
