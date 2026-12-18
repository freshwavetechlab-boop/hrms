import { useEffect, useState } from 'react'
import { Alert, Button, Modal, Spin } from 'antd'
import { CheckCircleOutlined, DeleteOutlined, FolderOpenOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons'
import { applyClientCleanup, getClientCleanupPreview, type ClientCleanupGroup, type ClientCleanupPreview } from '../services/settingsService'
import './ClientDataCleanup.css'

const labels: Record<string, string> = {
  employees: 'Employees', worklocations: 'Work locations', payruns: 'Payroll runs',
  payrunemployees: 'Payroll employees', payrunemployeelines: 'Payroll components',
  employee_it0000_actions: 'Employment actions', employee_it0001_org_assignment: 'Organizational assignments',
  employee_it0002_personal_data: 'Personal data', employee_it0006_addresses: 'Addresses',
  employee_it0008_basic_pay: 'Basic pay', employee_it0009_bank_details: 'Bank details',
  employeepaymentdetails: 'Payment details', employeepersonaldetails: 'Personal details',
  employeesalarycomponents: 'Salary components', employee_audit_trail: 'Employee change history',
  employee_tax_regime_selections: 'Tax regime selections', employee_import_jobs: 'Employee imports',
  attachment_audit_logs: 'Attachment history', communication_mailbox_links: 'Mailbox links',
  notification_incoming_mail: 'Incoming mail', ess_client_settings: 'ESS settings',
  travel_expense_client_settings: 'Travel and expense settings',
}
const groupLabel = (table: string) => labels[table] || table.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
const recordCount = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'record' : 'records'}`

export default function ClientDataCleanup({ clientId, onCleared, onDeleted }: {
  clientId: number
  onCleared: (table?: string) => Promise<void>
  onDeleted: () => Promise<void>
}) {
  const [preview, setPreview] = useState<ClientCleanupPreview | null>(null)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const busy = loading || saving
  const records = preview?.records ?? []
  const total = records.reduce((sum, row) => sum + row.count, 0)
  const blocked = !!preview?.reviewRequired.length

  useEffect(() => {
    const controller = new AbortController()
    void getClientCleanupPreview(clientId, controller.signal).then(response => {
      if (controller.signal.aborted) return
      const data = response.ok && response.data?.clientId === clientId ? response.data : null
      setPreview(data)
      if (!data) setError(response.error || 'Could not review linked records. Refresh to try again.')
      setLoading(false)
    })
    return () => controller.abort()
  }, [clientId, refresh])

  const reload = (table?: string) => {
    setSelected('')
    setLoading(true)
    setRefresh(value => value + 1)
    void onCleared(table)
  }

  const remove = async (group?: ClientCleanupGroup) => {
    if (!preview || preview.clientId !== clientId || busy || blocked || group?.requires?.length) return
    if (group ? selected !== group.table || !records.includes(group) : selected !== 'client' || records.length) return
    setSaving(true)
    setError('')
    try {
      const result = await applyClientCleanup(clientId, preview.version, group?.table)
      if (!result.ok || !result.data?.success) {
        setError(result.error || 'Deletion could not be confirmed. Check the updated list.')
        reload()
      } else if (group) reload(group.table)
      else await onDeleted()
    } finally { setSaving(false) }
  }

  const refreshButton = <Button icon={<ReloadOutlined />} disabled={busy} onClick={() => { setError(''); reload() }}>Refresh</Button>
  const notices = <>
    {error && <Alert type="error" showIcon message={error} />}
    {blocked && <Alert type="warning" showIcon message="Review these links in their own modules first"
      description={preview!.reviewRequired.map(row => `${groupLabel(row.table)} (${row.count})`).join(', ')} />}
  </>
  const confirmation = (group?: ClientCleanupGroup) => <div className="cleanup-confirm" ref={node => { node?.scrollIntoView({ block: 'nearest' }) }}>
    <span>Permanently delete {group && `${recordCount(group.count)} from ${groupLabel(group.table)} for `} <strong>{preview?.clientCode} · Client #{clientId}</strong>? This cannot be undone.</span>
    <div>
      <Button disabled={saving} onClick={() => setSelected('')}>Cancel</Button>
      <Button danger type="primary" loading={saving} disabled={busy || blocked} onClick={() => void remove(group)}>
        {group ? `Delete ${recordCount(group.count)}` : 'Permanently delete client'}
      </Button>
    </div>
  </div>

  return <>
    {!open && notices}
    {loading && !preview && <Spin size="small" />}
    {preview && (total > 0 ? <>
      <Button className="cleanup-summary" block disabled={busy} onClick={() => setOpen(true)}>
        <FolderOpenOutlined />
        <span><strong>{recordCount(total)} to remove</strong><small>Review {records.length} record {records.length === 1 ? 'group' : 'groups'} before deleting this client</small></span>
        <RightOutlined />
      </Button>
      <span className="cleanup-note">This includes inactive records. Each deletion is permanent.</span>
    </> : !blocked && <span className="cleanup-complete"><CheckCircleOutlined /> No linked records remain.</span>)}
    {selected === 'client' ? confirmation() : <div className="cleanup-actions">
      {refreshButton}
      {preview && !total && !blocked && <Button danger icon={<DeleteOutlined />} disabled={busy} onClick={() => setSelected('client')}>Delete client</Button>}
    </div>}

    <Modal open={open} centered width={640} title="Linked records" className="cleanup-modal"
      onCancel={() => { setOpen(false); setSelected('') }} closable={!saving} maskClosable={!saving} keyboard={!saving}
      footer={<div className="cleanup-actions">{refreshButton}<Button type="primary" disabled={saving} onClick={() => { setOpen(false); setSelected('') }}>Done</Button></div>}>
      <div className="cleanup-context">
        <span>{preview?.clientCode} · Client #{clientId}</span>
        <strong aria-live="polite">{loading ? 'Refreshing…' : preview && recordCount(total) + ' remaining'}</strong>
      </div>
      {notices}
      {preview && !total && !blocked && <span className="cleanup-complete"><CheckCircleOutlined /> All groups cleared. Close this window to review the client.</span>}
      <div className="cleanup-rows" aria-busy={busy}>
        {records.map(row => {
          const expanded = selected === row.table
          const required = row.requires ?? []
          const selectGroup = () => setSelected(expanded ? '' : row.table)
          return <div key={row.table} className="cleanup-group">
            <div className="cleanup-row">
              <Button type="text" className="cleanup-label" aria-expanded={expanded} onClick={selectGroup} disabled={busy || blocked}>
                <strong>{groupLabel(row.table)}</strong>
                <small>{row.table}</small>
              </Button>
              <strong className="cleanup-count">{row.count.toLocaleString('en-IN')}</strong>
              <Button danger size="small" icon={<DeleteOutlined />} disabled={busy || blocked || !!required.length}
                aria-label={`Delete ${groupLabel(row.table)}`} onClick={selectGroup}>Delete</Button>
            </div>
            {required.length > 0 && <div className="cleanup-note">Delete first · {expanded ? required.map(groupLabel).join(', ') :
              groupLabel(required[0]) + (required.length > 1 ? ` + ${required.length - 1} more` : '')}</div>}
            {expanded && !required.length && confirmation(row)}
          </div>
        })}
      </div>
    </Modal>
  </>
}
