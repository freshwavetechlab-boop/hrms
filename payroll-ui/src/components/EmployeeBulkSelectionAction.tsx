import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Form, Input, Modal, Space, Spin, Tag } from 'antd'
import { setEmployeeAnnualCtc } from '../services/employeeBulkAnnualCtc'
import { applyBulkEmployeeDelete, previewBulkEmployeeDelete, unlinkBulkEmployeeDependencies } from '../services/employeeBulkDelete'
import DataTable from './DataTable'
import EmployeeBlockingLinks from './EmployeeBlockingLinks'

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
  const [loginLinks, setLoginLinks] = useState(false)
  const [attendanceMappings, setAttendanceMappings] = useState(false)
  const [unlinking, setUnlinking] = useState(false)
  const [unlinkNotice, setUnlinkNotice] = useState('')
  const [cleanupRows, setCleanupRows] = useState<{ rows: DeletePreview['employees']; all: boolean }>()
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
  const canApply = !busy && !unlinking && !loading && !completed && !cleanupRows && (deleting ? eligibleCount > 0 : amountValid)
  const unlink = async () => {
    if (!preview?.unlinkReviewToken || (!loginLinks && !attendanceMappings) || pending.current || loading) return
    pending.current = true
    setUnlinking(true); setError(''); setUnlinkNotice('')
    try {
      const result = await unlinkBulkEmployeeDependencies(clientId, preview.unlinkReviewToken, loginLinks, attendanceMappings)
      if (!result.ok || !result.data) throw Error(result.error || 'Could not remove the selected links. Review them again.')
      setLoginLinks(false); setAttendanceMappings(false)
      setUnlinkNotice(`${result.data.loginLinks} employee login links removed · ${result.data.attendanceMappings} attendance mappings removed`)
      setPreview(null); setLoading(true); setRetry(value => value + 1)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not remove the selected links. Review them again.')
      setLoginLinks(false); setAttendanceMappings(false)
      setPreview(null)
    } finally {
      pending.current = false
      setUnlinking(false)
    }
  }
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

  const linked = reviewRows.filter(row => row.groups?.length)
  return <Modal open title={deleting ? 'Review permanent employee deletion' : 'Set Annual CTC'} width={deleting ? 'min(960px, 96vw)' : 'min(460px, 96vw)'}
    bodyStyle={{ maxHeight: '65dvh', overflowY: 'auto' }} closable={!busy && !unlinking} maskClosable={!busy && !unlinking} keyboard={!busy && !unlinking}
    onCancel={() => { if (!pending.current && !cleanupRows) onClose() }} confirmLoading={busy} onOk={() => void apply()}
    okText={deleting ? `Permanently delete${eligibleCount ? ` (${eligibleCount})` : ''}` : `Apply to ${employeeIds.length}`}
    okButtonProps={{ danger: deleting, disabled: !canApply }} cancelButtonProps={{ disabled: busy || unlinking }}
    footer={completed ? <Button onClick={onClose}>Close</Button> : undefined}>
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <Space wrap><strong>{clientName}</strong><Tag>{employeeIds.length} selected employees</Tag></Space>
      {error && <Alert type="error" showIcon message={error} action={deleting && !preview && !loading ? <Button size="small" onClick={() => setRetry(value => value + 1)}>Retry review</Button> : undefined} />}
      {loading && <div role="status"><Spin size="small" /> Checking employee mappings…</div>}
      {ctcResult && <Alert type="success" showIcon message={`${ctcResult.updated} updated · ${ctcResult.unchanged} already had this CTC`} />}
      {deleteResult && <Alert type={blocked ? 'warning' : 'success'} showIcon message={`${deleteResult.deletedEmployeeIds.length} permanently deleted · ${blocked} blocked`} />}
      {preview && !deleteResult && eligibleCount > 0 && <Alert type="warning" showIcon message="This permanently removes the eligible employee records." />}
      {preview && !deleteResult && <Space wrap><Tag color="green">{eligibleCount} eligible</Tag>{blocked > 0 && <Tag color="orange">{blocked} blocked</Tag>}
        {!!linked.length && <Button disabled={busy || unlinking} onClick={() => setCleanupRows({ rows: linked, all: false })}>View groups</Button>}
        {!!linked.length && preview.canReviewLinks && <Button danger disabled={busy || unlinking} onClick={() => setCleanupRows({ rows: linked, all: true })}>
          Bulk delete linked records ({linked.length} {linked.length === 1 ? 'employee' : 'employees'})
        </Button>}
      </Space>}
      {cleanupRows && preview && <EmployeeBlockingLinks clientId={clientId} clientName={clientName}
        employeeIds={cleanupRows.rows.map(row => row.employeeId)} startWithAll={cleanupRows.all} onClose={() => setCleanupRows(undefined)}
        onRefresh={notice => {
          setCleanupRows(undefined); setLoginLinks(false); setAttendanceMappings(false); setUnlinkNotice(notice)
          setPreview(null); setLoading(true); setRetry(value => value + 1)
        }} />}
      {unlinkNotice && <Alert type="success" showIcon message={unlinkNotice} />}
      {preview?.unlinkReviewToken && !deleteResult && <Alert type="warning" showIcon message="Remove links from selected employees"
        description={<Space direction="vertical" size="small">
          {!!preview.unlinkableLoginLinks && <Checkbox checked={loginLinks} disabled={busy || unlinking}
            onChange={event => setLoginLinks(event.target.checked)}>
            Unlink {preview.unlinkableLoginLinks} employee login accounts
          </Checkbox>}
          {!!preview.unlinkableAttendanceMappings && <Checkbox checked={attendanceMappings} disabled={busy || unlinking}
            onChange={event => setAttendanceMappings(event.target.checked)}>
            Remove {preview.unlinkableAttendanceMappings} attendance policy mappings
          </Checkbox>}
          {loginLinks && <small>Linked users will be signed out. Their login accounts will be kept.</small>}
          {attendanceMappings && <small>Attendance policies and recorded attendance will be kept.</small>}
          <Button danger size="small" loading={unlinking} disabled={busy || unlinking || (!loginLinks && !attendanceMappings)}
            onClick={() => void unlink()}>Remove selected links</Button>
        </Space>} />}
      {reviewRows.length > 0 && <DataTable rows={reviewRows} getRowId={row => row.employeeId} hideExport pageSizeOptions={[10, 25, 50]}
        actions={!deleteResult && linked.length ? row => row.groups?.length ? <Button size="small" disabled={busy || unlinking}
          danger={preview?.canReviewLinks} onClick={() => setCleanupRows({ rows: [row], all: false })}>
          {preview?.canReviewLinks ? 'Delete links' : 'Review links'}</Button> : null : undefined} actionsWidth={136} columns={[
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
