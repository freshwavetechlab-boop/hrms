import { useEffect, useRef, useState } from 'react'
import { ArrowLeftOutlined, DeleteOutlined, DisconnectOutlined, FolderOpenOutlined, InboxOutlined } from '@ant-design/icons'
import { Alert, Button, Modal, Space, Spin, Tag } from 'antd'
import {
  allEmployeeLinks, applyEmployeeCleanup, blockingRecordGroups, canApplyLinkPlan, employeeLinkAction, previewBulkEmployeeDelete, previewEmployeeCleanup,
  unlinkBulkEmployeeDependencies, type BulkEmployeeDeletePreview, type EmployeeCleanupPreview,
} from '../services/employeeBulkDelete'
import DataTable from './DataTable'
import './ClientDataCleanup.css'

type Props = {
  clientId: number
  clientName: string
  employeeIds: number[]
  startWithAll?: boolean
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
const actionIcon = (action: string) => action === 'Unlink' ? <DisconnectOutlined /> : action === 'Archive' ? <InboxOutlined /> : <DeleteOutlined />
const actions = { delete: 'Delete', unlink: 'Unlink', archive: 'Archive' }
const allGroup = (employeeIds: number[]): Group => ({ key: allEmployeeLinks, label: 'All linked records', count: 0, employeeIds })

export default function EmployeeBlockingLinks({ clientId, clientName, employeeIds, startWithAll = false, onClose, onRefresh }: Props) {
  const [ids] = useState(() => [...employeeIds])
  const [preview, setPreview] = useState<BulkEmployeeDeletePreview>()
  const [trail, setTrail] = useState<Group[]>(() => startWithAll ? [allGroup(ids)] : [])
  const [plan, setPlan] = useState<EmployeeCleanupPreview>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirming, setConfirming] = useState(startWithAll)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [changed, setChanged] = useState(false)
  const attempted = useRef(false)
  const root = trail[0]
  const group = trail[trail.length - 1]
  const all = root?.key === allEmployeeLinks
  const canApply = canApplyLinkPlan(plan, all)
  const login = root?.key === 'logins'
  const unlink = login || root?.key === 'attendance-policy'
  const groups = blockingRecordGroups(preview?.employees ?? [])
  const verb = all ? 'Remove' : plan?.action === 'unlink' ? 'Unlink' : plan?.action === 'archive' ? 'Archive' : 'Delete'
  const legacy = !preview?.canReviewLinks && !!preview?.cleanupKeys?.includes(root?.key)
  const denied = !!root && preview?.canReviewLinks === false && !legacy
  const eligibleRuns = groups.find(row => row.key === 'payroll')
  const relatedPayroll = eligibleRuns?.employeeIds.filter(id => root?.employeeIds.includes(id)) ?? []
  const confirmation = all ? 'Deletion is permanent. Employees are kept. Unlinking keeps accounts and policies but signs out linked users. Archived files stay in storage. Removing draft pay recalculates run totals.'
    : verb === 'Archive' ? 'The file stays in storage. Its active link will be removed.'
    : verb === 'Unlink' ? 'Only the selected mappings will be removed. The linked records will be kept.'
      : root?.key === 'payroll' && trail.length === 1
        ? 'Draft results, tax snapshots and calculation details will be removed. Pending payslip delivery stops, applied adjustments are released and totals are refreshed. This cannot be undone.'
        : 'This cannot be undone.'

  useEffect(() => {
    const request = new AbortController()
    const { signal } = request
    const receive = (next: EmployeeCleanupPreview) => {
      setPlan(next)
      if (!canApplyLinkPlan(next, all)) setConfirming(false)
    }
    const read = async () => {
      if (!root || unlink) {
        const result = await previewBulkEmployeeDelete(clientId, root?.employeeIds ?? ids, signal)
        if (signal.aborted) return
        if (!result.ok || !result.data) throw Error(result.error || 'Unable to review employee links.')
        if (!root) { setPreview(result.data); return }
        const count = (login ? result.data.unlinkableLoginLinks : result.data.unlinkableAttendanceMappings) ?? 0
        receive({ action: 'unlink', rows: [], removable: count, reviewToken: result.data.unlinkReviewToken ?? '',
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
      if (all && result.data.action !== 'bulk') throw Error('The API needs the bulk link cleanup update. Review individual groups for now.')
      receive(result.data)
    }
    void read().catch(failure => {
      if (!signal.aborted) {
        setConfirming(false)
        setError(failure instanceof Error ? failure.message : 'Unable to review this group.')
      }
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [clientId, ids, root, trail, unlink, login, legacy, denied, all])

  const open = (next: Group[], message = '', confirm = false) => {
    setPlan(undefined)
    setLoading(true)
    setError('')
    setConfirming(confirm)
    setNotice(message)
    setTrail(next)
  }
  const close = () => {
    if (pending.current) return
    if (attempted.current) onRefresh(changed ? 'Linked records updated. Review the remaining links before deleting employees.' : '')
    else onClose()
  }
  const remove = async () => {
    if (!confirming || pending.current || !canApply || !plan?.reviewToken) return
    pending.current = true
    setBusy(true)
    attempted.current = true
    try {
      const result = unlink ? await unlinkBulkEmployeeDependencies(clientId, plan.reviewToken, login, !login)
        : await applyEmployeeCleanup(clientId, plan.reviewToken)
      if (!result.ok || !result.data) throw Error(result.error || 'Change could not be verified. Refresh the review.')
      const affected = 'deleted' in result.data ? result.data.deleted : result.data.loginLinks + result.data.attendanceMappings
      setChanged(true)
      open(trail.slice(0, -1), all ? `${affected} linked records cleared. Employee records were kept.` :
        `${titleFor(group)} · ${affected} ${verb === 'Unlink' ? 'unlinked' : verb === 'Archive' ? 'archived' : 'deleted'}. Employee records were kept.`)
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
    const action = employeeLinkAction(row.key)
    const allowed = row.key === 'logins' ? !!preview?.unlinkableLoginLinks
      : row.key === 'attendance-policy' ? !!preview?.unlinkableAttendanceMappings
        : !row.key.startsWith('other-client:') && (preview?.canReviewLinks || preview?.cleanupKeys?.includes(row.key))
    return <div className="cleanup-group" key={row.key}>
      <div className="cleanup-row">
        <Button type="text" className="cleanup-label" onClick={review}>
          <strong>{titleFor(row)}</strong>
          {!group && <small>{row.employeeIds.length} {row.employeeIds.length === 1 ? 'employee' : 'employees'}</small>}
        </Button>
        <strong className="cleanup-count">{row.count.toLocaleString('en-IN')}</strong>
        <div className="employee-link-actions">
          <Button aria-label={`Review ${titleFor(row)}`} onClick={review}>Review</Button>
          {allowed && <Button danger icon={actionIcon(action)} aria-label={`${action} ${titleFor(row)}`}
            onClick={() => open([...trail, row], '', true)}>{action}</Button>}
        </div>
      </div>
    </div>
  })}</div>

  return <Modal open centered className="cleanup-modal employee-link-review" title={<Space><FolderOpenOutlined />Blocking links</Space>} width="min(820px, 96vw)"
    closable={!busy} maskClosable={!busy} keyboard={!busy} onCancel={close}
    footer={<Space wrap>
      {group && !confirming && <Button disabled={busy} onClick={() => open(trail.slice(0, -1))} icon={<ArrowLeftOutlined />}>Back</Button>}
      {confirming ? <Button disabled={busy} onClick={() => all ? open([]) : setConfirming(false)}>Cancel</Button>
        : <Button onClick={close}>{changed ? 'Return to employees' : 'Close'}</Button>}
      {error && <Button onClick={() => open([...trail], '', all)}>Refresh review</Button>}
      {!group && !error && !loading && !!groups.length && preview?.canReviewLinks && <Button type="primary" danger icon={<DeleteOutlined />}
        onClick={() => open([allGroup(ids)], '', true)}>
        Delete all linked records
      </Button>}
      {canApply && plan && <Button type="primary" danger loading={busy}
        icon={actionIcon(verb)}
        onClick={() => confirming ? void remove() : setConfirming(true)}>
        {all ? 'Confirm bulk removal' : confirming ? (verb === 'Delete' ? 'Permanently delete' : 'Confirm ' + verb.toLowerCase()) : verb} ({plan.removable})
      </Button>}
    </Space>}>
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <div className="cleanup-context"><strong>{clientName}</strong><Tag>{ids.length === 1
        ? preview?.employees[0]?.employeeCode || plan?.rows[0]?.employeeCode || '1 selected' : `${ids.length} selected`}</Tag></div>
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
          ? preview?.canReviewLinks ? 'Choose a group or delete all linked records together. You’ll see the full count before confirming. Employees are kept.'
            : 'Review the links you can manage. Bulk removal requires an unrestricted administrator with employee and settings access.'
          : 'No more linked groups. Return to the employee review to check eligibility.'} />
        {list(groups)}
      </>}
      {plan && <>
        {plan.reason && <Alert showIcon type="info" message={plan.children?.length ? `Remove the records below before deleting ${titleFor(group)}. This group refreshes automatically.` : plan.reason} />}
        {eligibleRuns && !!relatedPayroll.length && ['adjustments', 'daily-attendance', 'monthly-attendance', 'punches'].includes(root.key)
          && !confirming && <Button onClick={() => open([{ ...eligibleRuns, employeeIds: relatedPayroll }])}>
            Review linked payroll ({relatedPayroll.length} {relatedPayroll.length === 1 ? 'employee' : 'employees'})
          </Button>}
        {!!plan.children?.length && list(plan.children.map(child => ({ ...child, employeeIds: root.employeeIds })))}
        {confirming && <Alert type="warning" showIcon
          message={all ? `Remove ${plan.removable} linked records for ${plan.rows.length} ${plan.rows.length === 1 ? 'employee' : 'employees'} at ${clientName}?`
            : `${verb} ${plan.removable} ${plan.removable === 1 ? 'record' : 'records'} from ${titleFor(group)} for ${clientName}?`}
          description={all ? confirmation : `All eligible records across pages are included, even if filtered out. ${confirmation}`} />}
        {all && !!plan.steps?.length && <div className="employee-link-steps">
          {plan.steps.map((step, index) => <div className="cleanup-row" key={index}>
            <span>{step.label}</span><strong className="cleanup-count">{step.count.toLocaleString('en-IN')}</strong>
            <Tag color={step.action === 'delete' ? 'red' : 'blue'}>{actions[step.action]}</Tag>
          </div>)}
        </div>}
        {unlink && <div>{preview?.employees.filter(row => root.employeeIds.includes(row.employeeId)).map(row => row.employeeCode).join(', ')}</div>}
        {!unlink && !plan.rows.length && <Alert type="success" showIcon message="No records remain in this group." />}
        {all && ids.length > 1 && !!plan.rows.length && <details><summary>View affected employees ({plan.rows.length})</summary>
          {plan.rows.map(row => <div className="cleanup-context" key={row.employeeId}><strong>{row.employeeCode}</strong>{row.count}</div>)}
        </details>}
        {!all && !!plan.rows.length && <DataTable rows={plan.rows} getRowId={row => row.employeeId} hideExport columns={[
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
