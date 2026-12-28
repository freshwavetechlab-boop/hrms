import { useEffect, useRef, useState } from 'react'
import { ArrowLeftOutlined, DeleteOutlined, DisconnectOutlined, FolderOpenOutlined, InboxOutlined } from '@ant-design/icons'
import { Alert, Button, Modal, Space, Spin, Tag } from 'antd'
import {
  applyEmployeeCleanup, blockingRecordGroups, previewBulkEmployeeDelete, previewEmployeeCleanup,
  unlinkBulkEmployeeDependencies, type BulkEmployeeDeletePreview, type EmployeeCleanupPreview,
} from '../services/employeeBulkDelete'
import DataTable from './DataTable'
import './ClientDataCleanup.css'

type Props = {
  clientId: number
  clientName: string
  employeeIds: number[]
  onClose: () => void
  onRefresh: (notice: string) => void
}
type Group = ReturnType<typeof blockingRecordGroups>[number]

const labels: Record<string, string> = {
  'daily-attendance': 'Daily attendance', 'monthly-attendance': 'Monthly attendance', adjustments: 'Payroll adjustments',
  'attendance-policy': 'Attendance policy mappings', logins: 'Employee logins', payroll: 'Pay run records',
  'tax-declarations': 'Tax declarations', 'tax-sections': 'Tax sections', 'ess-devices': 'ESS device registrations',
  reporting: 'Reporting employees', 'manager-users': 'Reporting manager accounts', offers: 'Offer mappings',
}
const titleFor = (g: Group) => labels[g.key] ?? g.label.replace(/^linked | record$/g, '').replace(/^./, c => c.toUpperCase())

export default function EmployeeBlockingLinks({ clientId, clientName, employeeIds, onClose, onRefresh }: Props) {
  const [ids] = useState(() => [...employeeIds])
  const [preview, setPreview] = useState<BulkEmployeeDeletePreview>()
  const [trail, setTrail] = useState<Group[]>([])
  const [plan, setPlan] = useState<EmployeeCleanupPreview>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [changed, setChanged] = useState(false)
  const attempted = useRef(false)
  const root = trail[0]
  const group = trail[trail.length - 1]
  const login = root?.key === 'logins'
  const unlink = login || root?.key === 'attendance-policy'
  const groups = blockingRecordGroups(preview?.employees ?? [])
  const verb = plan?.action === 'unlink' ? 'Unlink' : plan?.action === 'archive' ? 'Archive' : 'Delete'
  const legacy = !preview?.canReviewLinks && !!preview?.cleanupKeys?.includes(root?.key)
  const denied = !!root && preview?.canReviewLinks === false && !legacy
  const eligibleRuns = groups.find(row => row.key === 'payroll')
  const relatedPayroll = eligibleRuns?.employeeIds.filter(id => root?.employeeIds.includes(id)) ?? []
  const confirmation = verb === 'Archive' ? 'The file stays in storage. Its active link will be removed.'
    : verb === 'Unlink' ? 'Only the selected mappings will be removed. The linked records will be kept.'
      : root?.key === 'payroll' && trail.length === 1
        ? 'Draft results, tax snapshots and calculation details will be removed. Pending payslip delivery stops, applied adjustments are released and totals are refreshed. This cannot be undone.'
        : 'This cannot be undone.'

  useEffect(() => {
    const request = new AbortController()
    const { signal } = request
    const read = async () => {
      if (!root || unlink) {
        const result = await previewBulkEmployeeDelete(clientId, root?.employeeIds ?? ids, signal)
        if (signal.aborted) return
        if (!result.ok || !result.data) throw Error(result.error || 'Unable to review employee links.')
        if (!root) { setPreview(result.data); return }
        const count = (login ? result.data.unlinkableLoginLinks : result.data.unlinkableAttendanceMappings) ?? 0
        setPlan({ action: 'unlink', rows: [], removable: count, reviewToken: result.data.unlinkReviewToken ?? '',
          reason: count ? (login ? 'Accounts stay in place. Linked sessions will be revoked.' : 'The attendance policies stay in place.')
            : 'No eligible mappings. Check access and client ownership. Your own login cannot be unlinked.' })
        return
      }
      if (denied)
        throw Error('An unrestricted administrator with employee and settings management permissions must review this group.')
      const path = legacy ? undefined : trail.slice(1).map(row => row.key)
      const result = await previewEmployeeCleanup(clientId, root.employeeIds, root.key, signal, path)
      if (signal.aborted) return
      if (!result.ok || !result.data) throw Error(result.error || 'Unable to review this group. Check administrator access.')
      setPlan(result.data)
    }
    void read().catch(failure => {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to review this group.')
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [clientId, ids, root, trail, unlink, login, legacy, denied])

  const open = (next: Group[], message = '') => {
    setPlan(undefined)
    setLoading(true)
    setError('')
    setConfirming(false)
    setNotice(message)
    setTrail(next)
  }
  const close = () => {
    if (pending.current) return
    if (attempted.current) onRefresh(changed ? 'Linked records updated. Review the remaining links before deleting employees.' : '')
    else onClose()
  }
  const remove = async () => {
    if (!confirming || pending.current || !plan?.reviewToken || !plan.removable) return
    pending.current = true
    setBusy(true)
    attempted.current = true
    try {
      const result = unlink ? await unlinkBulkEmployeeDependencies(clientId, plan.reviewToken, login, !login)
        : await applyEmployeeCleanup(clientId, plan.reviewToken)
      if (!result.ok || !result.data) throw Error(result.error || 'Change could not be verified. Refresh the review.')
      const affected = 'deleted' in result.data ? result.data.deleted : result.data.loginLinks + result.data.attendanceMappings
      setChanged(true)
      open(trail.slice(0, -1), `${titleFor(group)} · ${affected} ${verb === 'Unlink' ? 'unlinked' : verb === 'Archive' ? 'archived' : 'deleted'}. Employee records were kept.`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Refresh the review before retrying.')
      setPlan(undefined)
      setConfirming(false)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const list = (items: Group[]) => <div className="cleanup-rows">{items.map(row => {
    const review = () => open([...trail, row])
    return <div className="cleanup-group" key={row.key}>
      <div className="cleanup-row">
        <Button type="text" className="cleanup-label" onClick={review}>
          <strong>{titleFor(row)}</strong>
          {!group && <small>{row.employeeIds.length} {row.employeeIds.length === 1 ? 'employee' : 'employees'}</small>}
        </Button>
        <strong className="cleanup-count">{row.count.toLocaleString('en-IN')}</strong>
        <Button size="small" aria-label={`Review ${titleFor(row)}`} onClick={review}>Review</Button>
      </div>
    </div>
  })}</div>

  return <Modal open className="cleanup-modal" title={<Space><FolderOpenOutlined />Blocking links</Space>} width="min(820px, 96vw)"
    closable={!busy} maskClosable={!busy} keyboard={!busy} onCancel={close}
    footer={<Space wrap>
      {group && !confirming && <Button disabled={busy} onClick={() => open(trail.slice(0, -1))} icon={<ArrowLeftOutlined />}>Back</Button>}
      {confirming ? <Button disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
        : <Button onClick={close}>{changed ? 'Return to employees' : 'Close'}</Button>}
      {error && <Button onClick={() => open([...trail])}>Refresh review</Button>}
      {!!plan?.removable && !!plan.reviewToken && <Button type="primary" danger loading={busy}
        icon={verb === 'Unlink' ? <DisconnectOutlined /> : verb === 'Archive' ? <InboxOutlined /> : <DeleteOutlined />}
        onClick={() => confirming ? void remove() : setConfirming(true)}>
        {confirming ? (verb === 'Delete' ? 'Permanently delete' : 'Confirm ' + verb.toLowerCase()) : verb} ({plan.removable})
      </Button>}
    </Space>}>
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <div className="cleanup-context"><strong>{clientName}</strong><Tag>{ids.length === 1 && preview ? preview.employees[0]?.employeeCode : `${ids.length} selected`}</Tag></div>
      {group && <Space wrap size="small" split="›">
        <Button type="link" size="small" disabled={busy} onClick={() => open([])}>All groups</Button>
        {trail.map((row, i) => row === group ? <strong key={row.key}>{titleFor(row)}</strong>
          : <Button type="link" key={row.key} size="small" disabled={busy} onClick={() => open(trail.slice(0, i + 1))}>{titleFor(row)}</Button>)}
      </Space>}
      {notice && <Alert showIcon type="success" message={notice} />}
      {error && <Alert type="error" showIcon message={error} />}
      {loading && <Space role="status"><Spin size="small" />Checking records…</Space>}
      {!group && !loading && !error && <>
        <Alert showIcon type={groups.length ? 'info' : 'success'} message={groups.length
          ? 'Review one group at a time. Employee deletion is a separate step.'
          : 'No more linked groups. Return to the employee review to check eligibility.'} />
        {list(groups)}
      </>}
      {plan && <>
        {plan.reason && <Alert showIcon type="info" message={plan.reason} />}
        {eligibleRuns && !!relatedPayroll.length && ['adjustments', 'daily-attendance', 'monthly-attendance', 'punches'].includes(root.key)
          && !confirming && <Button onClick={() => open([{ ...eligibleRuns, employeeIds: relatedPayroll }])}>
            Review linked payroll ({relatedPayroll.length} {relatedPayroll.length === 1 ? 'employee' : 'employees'})
          </Button>}
        {!!plan.children?.length && list(plan.children.map(child => ({ ...child, employeeIds: root.employeeIds })))}
        {confirming && <Alert type="warning" showIcon
          message={`${verb} ${plan.removable} ${plan.removable === 1 ? 'record' : 'records'} from ${titleFor(group)} for ${clientName}?`}
          description={`All eligible records across pages are included, even if filtered out. ${confirmation}`} />}
        {unlink && <div>{preview?.employees.filter(row => root.employeeIds.includes(row.employeeId)).map(row => row.employeeCode).join(', ')}</div>}
        {!unlink && !plan.rows.length && <Alert type="success" showIcon message="No records remain in this group." />}
        {!!plan.rows.length && <DataTable rows={plan.rows} getRowId={row => row.employeeId} hideExport columns={[
          { key: 'employeeCode', label: 'Code', width: 120 },
          { key: 'period', label: 'Period', width: 180, wrap: true, value: row => row.firstPeriod === row.lastPeriod ? row.firstPeriod : `${row.firstPeriod} – ${row.lastPeriod}` },
          { key: 'count', label: 'Total', width: 85 },
          { key: 'removable', label: 'Eligible', width: 95 },
          { key: 'protection', label: 'Why kept', width: 190, wrap: true, value: row => row.protection || '—' },
        ]} />}
      </>}
    </Space>
  </Modal>
}
