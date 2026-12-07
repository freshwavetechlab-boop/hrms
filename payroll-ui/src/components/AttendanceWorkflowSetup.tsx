import { useEffect, useState } from 'react'
import { Alert, Button, Card, Segmented, Spin, Switch } from 'antd'
import { Link } from 'react-router-dom'
import { getJsonResult, putJson } from '../services/apiClient'
import { useAuthSession } from './AuthGate'
import { PageHeaderPortal } from './layout/AppPageHeader'
import WorkflowAdmin from './WorkflowAdmin'
import WorkflowClientScope from './WorkflowClientScope'

type ApprovalSetting = { clientId: number; enabled: boolean }

export default function AttendanceWorkflowSetup() {
  const [view, setView] = useState('Attendance approvals')
  return <>
    <PageHeaderPortal slot="workflows-view-controls">
      <Segmented aria-label="Workflow setup view" options={['Attendance approvals', 'Advanced workflows']}
        value={view} onChange={value => setView(String(value))} />
    </PageHeaderPortal>
    {view === 'Advanced workflows' ? <WorkflowAdmin /> :
      <WorkflowClientScope testId="attendance-workflow-client" emptyText="Select a client to configure attendance approvals.">
        {clientId => <AttendanceSetting key={clientId} clientId={clientId} />}
      </WorkflowClientScope>}
  </>
}

function AttendanceSetting({ clientId }: { clientId: number }) {
  const canManageEmployees = useAuthSession()?.user.permissions.includes('employees.manage')
  const [enabled, setEnabled] = useState<boolean>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const url = `/api/workflows/attendance-manager-approval?clientId=${clientId}`

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setEnabled(undefined)
    void getJsonResult<ApprovalSetting | null>(url, null, { signal: controller.signal, loader: false, toast: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data?.clientId === clientId) setEnabled(result.data.enabled)
      else setError(result.error || 'Could not load the attendance approval setting.')
    })
    return () => controller.abort()
  }, [clientId, url, retry])

  const save = async (next: boolean) => {
    if (saving || enabled === undefined) return
    setSaving(true)
    const result = await putJson<{ enabled: boolean }, ApprovalSetting | null>(url, { enabled: next }, null, { loader: false, toast: false })
    setSaving(false)
    if (result.ok && result.data?.clientId === clientId) setEnabled(result.data.enabled)
    else {
      setEnabled(undefined)
      setError(result.error || 'Could not confirm the saved setting. Refresh to check its current status.')
    }
  }

  return <Card title="Reporting manager approval" className="attendance-workflow-setting"
    extra={enabled === undefined ? (!error && <Spin size="small" aria-label="Loading approval setting" />) :
      <Switch aria-label="Require reporting manager approval" checked={enabled} checkedChildren="On" unCheckedChildren="Off"
        loading={saving} onChange={next => void save(next)} />}>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setRetry(n => n + 1)}>Refresh</Button>} />}
    <p>Regularization uses the configured workflow, or the employee’s reporting manager when the default route applies. Enable this setting to require reporting-manager approval for app and ESS punches as well.</p>
    <p>Managers with attendance access can edit unlocked records in Attendance Review for their assigned employees.</p>
    {canManageEmployees && <Link to={`/workflows/department-head-assignments?clientId=${clientId}&view=managers`}>Manage reporting managers</Link>}
  </Card>
}
