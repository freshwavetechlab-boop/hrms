import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftOutlined, DeleteOutlined, FolderOpenOutlined } from '@ant-design/icons'
import { Alert, Button, Modal, Space, Spin, Tag } from 'antd'
import { applyEmployeeCleanup, blockingRecordGroups, previewEmployeeCleanup, type BulkEmployeeDeleteRow, type EmployeeCleanupPreview } from '../services/employeeBulkDelete'
import DataTable from './DataTable'
import './ClientDataCleanup.css'

type Props = {
  clientId: number
  clientName: string
  employees: BulkEmployeeDeleteRow[]
  cleanupKeys: string[]
  onClose: () => void
  onRefresh: (notice: string) => void
}

const labels: Record<string, string> = {
  'daily-attendance': 'Daily attendance', 'monthly-attendance': 'Monthly attendance', adjustments: 'Payroll adjustments',
  'attendance-policy': 'Attendance policy mappings', logins: 'Employee logins', payroll: 'Pay run records',
}

export default function EmployeeBlockingLinks({ clientId, clientName, employees, cleanupKeys, onClose, onRefresh }: Props) {
  const groups = useMemo(() => blockingRecordGroups(employees), [employees])
  const [group, setGroup] = useState<typeof groups[number]>()
  const [plan, setPlan] = useState<EmployeeCleanupPreview>()
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const label = group && (labels[group.key] ?? group.label)
  const affected = plan?.rows.filter(row => row.removable > 0).length ?? 0
  const total = plan?.rows.reduce((sum, row) => sum + row.count, 0) ?? 0

  useEffect(() => {
    if (!group) return
    const request = new AbortController()
    void previewEmployeeCleanup(clientId, group.employeeIds, group.key, request.signal).then(result => {
      if (request.signal.aborted) return
      if (!result.ok || !result.data) throw Error(result.error || 'Unable to review this record group.')
      setPlan(result.data)
    }).catch(failure => {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to review this record group.')
    })
    return () => request.abort()
  }, [clientId, group])

  const remove = async () => {
    if (!confirming || pending.current || !plan?.reviewToken || !plan.removable) return
    pending.current = true
    setBusy(true)
    try {
      const result = await applyEmployeeCleanup(clientId, plan.reviewToken)
      if (!result.ok || !result.data) throw Error(result.error || 'Deletion could not be verified. Refresh the review.')
      onRefresh(`${label} · ${result.data.deleted} records deleted. Employee records were kept.`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Refresh the review before retrying.')
      setPlan(undefined)
      setConfirming(false)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const back = () => { setGroup(undefined); setPlan(undefined); setError(''); setConfirming(false) }
  return <Modal open className="cleanup-modal" title={<Space><FolderOpenOutlined />Blocking links</Space>} width="min(820px, 96vw)"
    closable={!busy} maskClosable={!busy} keyboard={!busy} onCancel={() => { if (!pending.current) onClose() }}
    bodyStyle={{ maxHeight: '65dvh', overflowY: 'auto' }}
    footer={<Space wrap>
      {group && !confirming && <Button disabled={busy} onClick={back} icon={<ArrowLeftOutlined />}>Record groups</Button>}
      {confirming ? <Button disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
        : <Button onClick={onClose}>Close</Button>}
      {error && <Button onClick={() => onRefresh('')}>Refresh review</Button>}
      {!!plan?.removable && !!plan.reviewToken && <Button type="primary" danger loading={busy} icon={<DeleteOutlined />}
        onClick={() => confirming ? void remove() : setConfirming(true)}>
        {confirming ? `Permanently delete ${plan.removable} records` : `Delete records (${plan.removable})`}
      </Button>}
    </Space>}>
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <div className="cleanup-context"><strong>{clientName}</strong><Tag>{employees.length === 1 ? employees[0].employeeCode : `${employees.length} employees`}</Tag>
        {label && <Tag color="blue">{label}</Tag>}</div>
      {!group && <>
        <Alert showIcon type="info" message="Review one record group at a time. Employee deletion is a separate step." />
        <div className="cleanup-rows">{groups.map(row => {
          const canReview = cleanupKeys.includes(row.key)
          const title = labels[row.key] ?? row.label
          return <div className="cleanup-group" key={row.key}>
            <div className="cleanup-row">
              <Button type="text" className="cleanup-label" disabled={!canReview} onClick={() => setGroup(row)}>
                <strong>{title}</strong>
                <small>{row.employeeIds.length} {row.employeeIds.length === 1 ? 'employee' : 'employees'}</small>
              </Button>
              <strong className="cleanup-count">{row.count.toLocaleString('en-IN')}</strong>
              {canReview ? <Button size="small" danger icon={<DeleteOutlined />} aria-label={`Review ${title} for deletion`}
                onClick={() => setGroup(row)}>Review</Button> : <Tag>Protected</Tag>}
            </div>
            {!canReview && <div className="cleanup-note">{['logins', 'attendance-policy'].includes(row.key)
              ? 'Check the available unlink options in the previous window.'
              : ['daily-attendance', 'monthly-attendance', 'adjustments'].includes(row.key)
                ? 'Administrator access to this group is required.' : 'Review these records in their own module.'}</div>}
          </div>
        })}</div>
      </>}
      {error && <Alert type="error" showIcon message={error} />}
      {group && !plan && !error && <Space role="status"><Spin size="small" />Checking records…</Space>}
      {plan && <>
        <Space wrap><Tag color="orange">{plan.removable} removable</Tag><Tag>{total - plan.removable} protected</Tag>
          {total !== group?.count && <Tag color="gold">Only current records for this client are shown</Tag>}</Space>
        {confirming && <Alert type="warning" showIcon
          message={`Permanently delete ${plan.removable} records from ${label} for ${affected} employees at ${clientName}?`}
          description="This applies to all removable records across pages, including those hidden by search. It cannot be undone." />}
        <DataTable rows={plan.rows} getRowId={row => row.employeeId} hideExport columns={[
          { key: 'employeeCode', label: 'Code', width: 120 },
          { key: 'period', label: 'Period', width: 190, wrap: true, value: row => row.firstPeriod === row.lastPeriod ? row.firstPeriod : `${row.firstPeriod} – ${row.lastPeriod}` },
          { key: 'count', label: 'Total', width: 85 },
          { key: 'removable', label: 'Removable', width: 120 },
          { key: 'protection', label: 'Why kept', width: 180, wrap: true, value: row => row.protection || '—' },
        ]} />
      </>}
    </Space>
  </Modal>
}
