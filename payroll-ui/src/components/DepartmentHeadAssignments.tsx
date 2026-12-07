import { Alert, Button, Segmented, Spin } from 'antd'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getJsonResult, postJson } from '../services/apiClient'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { useAuthSession } from './AuthGate'
import DataTable from './DataTable'
import SearchSelect, { selectOptions } from './SearchSelect'
import { PageHeaderPortal } from './layout/AppPageHeader'
import ReportingManagerWorkspace from './ReportingManagerWorkspace'
import WorkflowClientScope from './WorkflowClientScope'

type Approver = { id: number; displayName: string; email: string }
type Assignment = { id: number; department: string; userId: number; userName: string }

export default function DepartmentHeadAssignments() {
  const session = useAuthSession()
  const user = session?.user
  const [params, setParams] = useSearchParams()
  const [preferredView, setView] = useSessionPreference(`workflow.assignments:${user?.id}:view`, 'Reporting managers')
  const canManageEmployees = !!user?.permissions.includes('employees.manage')
  const view = !canManageEmployees ? 'Department heads' : params.get('view') === 'managers' ? 'Reporting managers' : preferredView
  const selectView = (value: string) => {
    setView(value)
    if (params.has('view')) setParams(current => { const next = new URLSearchParams(current); next.delete('view'); return next }, { replace: true })
  }

  return <>
    {canManageEmployees && <PageHeaderPortal slot="workflows-view-controls">
      <Segmented aria-label="Assignment type" options={['Department heads', 'Reporting managers']} value={view} onChange={value => selectView(String(value))} />
    </PageHeaderPortal>}
    <WorkflowClientScope testId="assignment-client" emptyText="Select a client to manage assignments.">
      {clientId => view === 'Reporting managers' ? <ReportingManagerWorkspace key={clientId} clientId={clientId} />
        : <DepartmentHeads key={clientId} clientId={clientId} />}
    </WorkflowClientScope>
  </>
}

function DepartmentHeads({ clientId }: { clientId: number }) {
  const [departments, setDepartments] = useState<string[]>([])
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [approvers, setApprovers] = useState<Approver[]>([])
  const [department, setDepartment] = useState('')
  const [userId, setUserId] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, toast: false, loader: false } as const
    setLoading(true)
    setError('')
    void Promise.all([
      getJsonResult<string[]>(`/api/workflows/departments?clientId=${clientId}`, [], options),
      getJsonResult<Assignment[]>(`/api/workflows/department-heads?clientId=${clientId}`, [], options),
      getJsonResult<Approver[]>(`/api/workflows/approvers?clientId=${clientId}`, [], options),
    ]).then(([deps, heads, users]) => {
      if (controller.signal.aborted) return
      setDepartments(deps.data)
      setAssignments(heads.data)
      setApprovers(users.data)
      setError(deps.error || heads.error || users.error)
      setLoading(false)
    })
    return () => controller.abort()
  }, [clientId, retry])

  const selectDepartment = (value: string) => {
    setDepartment(value)
    const current = assignments.find(row => row.department === value)
    setUserId(current && approvers.some(user => user.id === current.userId) ? String(current.userId) : '')
  }
  const save = async () => {
    if (saving || !department || !userId) return
    setSaving(true)
    const result = await postJson('/api/workflows/department-heads', { clientId, department, userId: Number(userId) }, null, { successMessage: 'Department head saved.' })
    setSaving(false)
    if (result.ok) { setDepartment(''); setUserId(''); setRetry(n => n + 1) }
    else setError(result.error)
  }

  return <section className="card department-heads">
    {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => setRetry(n => n + 1)}>Retry</Button>} />}
    <div className="department-heads-form">
      <label><span>Department</span><SearchSelect value={department} onChange={selectDepartment} disabled={loading || saving} options={selectOptions(departments, 'Select department')} /></label>
      <label><span>Department head</span><SearchSelect value={userId} onChange={setUserId} disabled={loading || saving} options={selectOptions(approvers.map(user => ({ value: user.id, label: [user.displayName, user.email].filter(Boolean).join(' · ') })), 'Select user')} /></label>
      <Button type="primary" disabled={loading || !department || !userId} loading={saving} onClick={() => void save()}>Save assignment</Button>
    </div>
    {loading ? <Spin aria-label="Loading department heads" /> : <DataTable rows={assignments} emptyText="No department heads assigned for this client." exportFileName="department-heads"
      columns={[{ key: 'department', label: 'Department' }, { key: 'userName', label: 'Department head' }]}
      actions={row => <Button size="small" disabled={saving} onClick={() => selectDepartment(row.department)}>Edit</Button>} />}
  </section>
}
