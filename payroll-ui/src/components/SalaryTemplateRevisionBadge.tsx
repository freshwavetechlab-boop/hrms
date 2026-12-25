import { useEffect, useId, useState } from 'react'
import { CalendarOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Modal, Space } from 'antd'
import { useAuthSession } from './AuthGate'
import { useToast } from './ToastProvider'
import { notifyEmployeeMasterSaved, onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { getSalaryTemplateRevisionDate, saveSalaryTemplateRevisionDate, type SalaryTemplateRevisionDate } from '../services/settingsService'

const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })

export default function SalaryTemplateRevisionBadge({ clientId, templateId, disabled, onSaved, onMonth }: {
  clientId: number; templateId: number; disabled?: boolean; onSaved?: () => void; onMonth?: (month: string | null) => void
}) {
  const session = useAuthSession()
  const notify = useToast()
  const inputId = useId()
  const [revision, setRevision] = useState<SalaryTemplateRevisionDate | null>()
  const [editing, setEditing] = useState<{ month: string; expected: SalaryTemplateRevisionDate }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const canEdit = !!session?.user.permissions.includes('employees.manage')
  const currentMonth = revision?.effectiveMonth ?? null
  useEffect(() => {
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      const active = new AbortController()
      request = active
      void getSalaryTemplateRevisionDate(clientId, templateId, active.signal).then(result => {
        if (!active.signal.aborted) setRevision(result.ok ? result.data : null)
      })
    }
    refresh()
    const unsubscribe = onEmployeeMasterSaved(clientId, refresh)
    return () => { request?.abort(); unsubscribe() }
  }, [clientId, templateId, reload])
  useEffect(() => { if (revision) onMonth?.(revision.effectiveMonth) }, [revision, onMonth])

  const save = async () => {
    if (!editing || saving) return
    setSaving(true)
    setError('')
    const result = await saveSalaryTemplateRevisionDate(clientId, templateId, editing.month || null, editing.expected.version)
    setSaving(false)
    if (!result.ok || !result.data) {
      if (result.status === 409) setReload(value => value + 1)
      setError(result.error || 'Could not save the revision month.')
      return
    }
    setRevision(result.data)
    setEditing(undefined)
    notifyEmployeeMasterSaved(clientId, { salaryTemplateRevisionChanged: true })
    notify('Salary revision saved.', 'success')
    onSaved?.()
  }

  if (revision === null) return <Button shape="round" disabled={disabled} onClick={() => setReload(value => value + 1)}>Retry revision</Button>
  const label = currentMonth ? monthFormat.format(new Date(`${currentMonth}-01T00:00:00Z`)) : revision?.pending ? 'Pending' : 'No date'
  const changed = editing && (editing.month !== (editing.expected.effectiveMonth ?? '') || editing.expected.pending)
  const valid = !editing?.month || /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(editing.month)
  return <>
    <Button icon={<CalendarOutlined />} shape="round" loading={revision === undefined} disabled={disabled || !revision}
      onClick={() => { if (revision) { setError(''); setEditing({ month: currentMonth ?? '', expected: revision }) } }}>
      {revision ? `Revision · ${label}` : 'Revision'}
    </Button>
    {editing && <Modal title="Salary revision" open width={430} onCancel={() => setEditing(undefined)}
      closable={!saving} maskClosable={!saving} keyboard={!saving}
      footer={<Space><Button onClick={() => setEditing(undefined)} disabled={saving}>{canEdit ? 'Cancel' : 'Close'}</Button>
        {canEdit && <Button type="primary" loading={saving} disabled={!changed || !valid} onClick={() => void save()}>Save</Button>}
      </Space>}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <label htmlFor={inputId}>Revision month
          <Input id={inputId} type="month" value={editing.month} disabled={saving || !canEdit}
            onChange={event => setEditing({ ...editing, month: event.target.value })} />
        </label>
        <small>{editing.month ? 'New calculations from this month use the saved template.' : 'With no effective month, new calculations use the saved template for every month.'}</small>
        {!!editing.month && canEdit && <Button size="small" disabled={saving} onClick={() => setEditing({ ...editing, month: '' })}>Clear month</Button>}
        {error && <Alert type="error" showIcon message={error} />}
      </Space>
    </Modal>}
  </>
}
