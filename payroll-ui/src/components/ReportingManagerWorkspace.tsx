import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Form, Grid, Input, Modal, Popconfirm, Segmented, Select, Space } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { deleteJson, getJsonResult, postJson, putJson } from '../services/apiClient'
import { notifyEmployeeMasterSaved, onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { useAuthSession } from './AuthGate'
import { isGlobalSuperAdmin } from '../utils/clientAccess'
import DataTable from './DataTable'
import DirectoryPasswordDialog from './DirectoryPasswordDialog'
import ReportingManagerAssignment from './ReportingManagerAssignment'
import { toast } from './ToastProvider'

type Contact = { displayName: string; email: string; mobile: string }
export type WorkflowReportingManager = Contact & {
  id: number; employeeId: number | null; assignedCount: number; canEdit: boolean; canRemove: boolean; canResetPassword: boolean
}
const managersUrl = '/api/workflows/reporting-managers'
const managerUrl = (clientId: number, id?: number, permanent = false) => `${managersUrl}${id ? `/${id}` : ''}${permanent ? '/permanent' : ''}?clientId=${clientId}`

function ManagerContactEditor({ clientId, manager, onClose, onSaved }: {
  clientId: number; manager?: WorkflowReportingManager; onClose: () => void; onSaved: (row: WorkflowReportingManager) => void
}) {
  const [form] = Form.useForm<Contact>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async (values: Contact) => {
    if (saving) return
    const contact = { displayName: values.displayName.trim(), email: values.email.trim(), mobile: values.mobile?.trim() || '' }
    setSaving(true)
    setError('')
    const send = manager ? putJson : postJson
    const result = await send<Contact, WorkflowReportingManager | null>(managerUrl(clientId, manager?.id), contact, null, { loader: false, toast: false })
    setSaving(false)
    if (result.ok && result.data?.id) onSaved(result.data)
    else setError(result.error || 'Could not load the saved reporting manager. Refresh the list before retrying.')
  }
  return <Modal open title={manager ? 'Edit reporting manager' : 'Add reporting manager'} onCancel={onClose}
    closable={!saving} keyboard={!saving} maskClosable={!saving} cancelButtonProps={{ disabled: saving }}
    okText={manager ? 'Save changes' : 'Save and choose employees'} confirmLoading={saving} onOk={() => form.submit()}>
    {error && <Alert type="error" showIcon message={error} />}
    <Form form={form} layout="vertical" initialValues={manager} onFinish={save} disabled={saving}>
      <Form.Item name="displayName" label="Manager name" rules={[{ required: true, whitespace: true, message: 'Enter the manager’s name.' }]}>
        <Input maxLength={190} autoComplete="off" />
      </Form.Item>
      <Form.Item name="email" label="Work email" rules={[{ required: true, message: 'Enter the work email.' }, { type: 'email', message: 'Enter a valid email address.' }]}>
        <Input maxLength={190} type="email" autoComplete="off" />
      </Form.Item>
      <Form.Item name="mobile" label="Mobile"><Input maxLength={40} type="tel" autoComplete="off" /></Form.Item>
    </Form>
  </Modal>
}

type Action = { type: 'create' } | { type: 'edit' | 'assign' | 'password'; manager: WorkflowReportingManager }
  | { type: 'hard-delete'; manager: WorkflowReportingManager; error?: string }

export default function ReportingManagerWorkspace({ clientId }: { clientId: number }) {
  const session = useAuthSession()
  const { lg, md } = Grid.useBreakpoint()
  const permissions = session?.user.permissions ?? []
  const canManagePasswords = !!session?.user.isActive && !session.user.mustChangePassword && isGlobalSuperAdmin(session.user)
  const canCreate = permissions.includes('security.manage') || (!!session?.user.clientId && permissions.includes('client.users.manage'))
  const preference = `workflows.reporting-managers:${session?.user.id}:${clientId}`
  const [view, setView] = useSessionPreference<'Cards' | 'Table'>(`${preference}:view`, 'Table')
  const [filter, setFilter] = useSessionPreference<'all' | 'assigned' | 'unassigned'>(`${preference}:filter`, 'all')
  const [rows, setRows] = useState<WorkflowReportingManager[]>([])
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [action, setAction] = useState<Action>()
  const [removing, setRemoving] = useState<{ id: number; permanent: boolean }>()
  const removalInProgress = useRef(false)
  const refresh = () => setRevision(current => current + 1)
  useEffect(() => onEmployeeMasterSaved(clientId, refresh), [clientId])
  useEffect(() => {
    if (!clientId) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void getJsonResult<WorkflowReportingManager[]>(managerUrl(clientId), [], { loader: false, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setLoading(false)
      setRows(result.data)
      if (!result.ok) setError(result.error)
    })
    return () => controller.abort()
  }, [clientId, revision])
  const visibleRows = useMemo(() => rows.filter(row => filter === 'all' || (filter === 'assigned') === (row.assignedCount > 0))
    .sort((a, b) => Number(b.assignedCount > 0) - Number(a.assignedCount > 0) || a.displayName.localeCompare(b.displayName) || a.id - b.id), [filter, rows])
  const saved = (message: string, catalogChanged = false) => {
    if (catalogChanged) notifyEmployeeMasterSaved(clientId, { reportingManagersChanged: true })
    else notifyEmployeeMasterSaved(clientId)
    toast.success(message)
  }
  const remove = async (row: WorkflowReportingManager, permanent = false) => {
    if (removalInProgress.current || !row.canRemove) return
    removalInProgress.current = true
    setRemoving({ id: row.id, permanent })
    setError('')
    if (permanent) setAction({ type: 'hard-delete', manager: row })
    try {
      const result = await deleteJson(managerUrl(clientId, row.id, permanent), null, { loader: false, toast: false })
      if (!result.ok) throw new Error(result.error || 'Could not remove the reporting manager.')
      if (permanent) setAction(undefined)
      saved(permanent ? `${row.displayName} permanently deleted.` : `${row.displayName} removed from reporting managers.`, true)
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Could not remove the reporting manager.'
      if (permanent) setAction({ type: 'hard-delete', manager: row, error: message })
      else setError(message)
    } finally {
      removalInProgress.current = false
      setRemoving(undefined)
    }
  }
  if (!clientId) return <p className="empty">Choose a client to manage reporting managers.</p>
  return <>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={refresh}>Refresh</Button>} />}
    <DataTable rows={visibleRows} loading={loading} view={view} getRowId={row => row.id}
      exportFileName={`reporting-managers-${clientId}`} emptyText={loading ? 'Loading reporting managers…' : 'No reporting managers match this view.'}
      primaryAction={<Space size="small" wrap>
        <Segmented aria-label="Manager view" value={view} options={[{ value: 'Cards', label: 'Card view' }, { value: 'Table', label: 'Table view' }]}
          onChange={value => setView(value === 'Cards' ? 'Cards' : 'Table')} />
        <Select aria-label="Assignment status" value={filter} onChange={setFilter} options={[
          { value: 'all', label: 'All managers' }, { value: 'assigned', label: 'With employees' }, { value: 'unassigned', label: 'Without employees' },
        ]} popupMatchSelectWidth={false} />
        {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={() => setAction({ type: 'create' })}>Add reporting manager</Button>}
      </Space>}
      columns={[
        { key: 'displayName', label: 'Reporting manager', wrap: true, render: row => <strong>{row.displayName}</strong> },
        { key: 'email', label: 'Work email', wrap: true }, { key: 'mobile', label: 'Mobile' }, { key: 'assignedCount', label: 'Assigned employees' },
      ]}
      actionsWidth={lg && canCreate ? 480 : md ? 350 : 190} actions={row => <Space size="small" wrap>
        <Button size="small" onClick={() => setAction({ type: 'assign', manager: row })}>Assign employees</Button>
        {row.canEdit && <Button size="small" onClick={() => setAction({ type: 'edit', manager: row })}>Edit</Button>}
        {canManagePasswords && row.canResetPassword && <Button size="small" onClick={() => setAction({ type: 'password', manager: row })}>Change password</Button>}
        {row.canRemove && <Popconfirm title={`Remove ${row.displayName}?`} description="This deactivates the reporting manager account."
          okText="Remove" okButtonProps={{ danger: true }} onConfirm={() => remove(row)}>
          <Button size="small" danger loading={removing?.id === row.id && !removing.permanent} disabled={!!removing}>Remove</Button>
        </Popconfirm>}
        {row.canRemove && <Button size="small" danger disabled={!!removing} onClick={() => setAction({ type: 'hard-delete', manager: row })}>Hard delete</Button>}
      </Space>} />
    {action?.type === 'hard-delete' && <Modal open centered title={`Permanently delete ${action.manager.displayName}?`}
      onCancel={() => { if (!removalInProgress.current) setAction(undefined) }} onOk={() => void remove(action.manager, true)}
      maskClosable={false} keyboard={!removing} closable={!removing} confirmLoading={removing?.permanent}
      cancelButtonProps={{ disabled: !!removing, autoFocus: true }} okText="Hard delete" okButtonProps={{ danger: true }}>
      <p>This permanently deletes the reporting manager account. This cannot be undone.</p>
      {action.error && <Alert type="error" showIcon message={action.error} />}
    </Modal>}
    {(action?.type === 'edit' || action?.type === 'create') && <ManagerContactEditor clientId={clientId}
      manager={action.type === 'edit' ? action.manager : undefined} onClose={() => setAction(undefined)} onSaved={row => {
        const created = action.type === 'create'
        saved(created ? 'Reporting manager created.' : 'Reporting manager updated.', true)
        setAction(created ? { type: 'assign', manager: row } : undefined)
      }} />}
    {action?.type === 'assign' && <ReportingManagerAssignment clientId={clientId} manager={action.manager} onClose={() => setAction(undefined)}
      onSaved={message => { setAction(undefined); saved(message) }} />}
    {action?.type === 'password' && canManagePasswords && action.manager.canResetPassword && <DirectoryPasswordDialog kind="reporting-manager" clientId={clientId} targetId={action.manager.id}
      displayName={action.manager.displayName} onClose={() => setAction(undefined)} />}
  </>
}
