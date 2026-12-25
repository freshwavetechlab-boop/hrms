import { Alert, Button, Empty, Spin } from 'antd'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { readPreference, useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { getClientsResult } from '../services/payrollService'
import type { Client } from '../types/payroll'
import { useAuthSession } from './AuthGate'
import { clientChoice } from './ClientOption'
import { PageHeaderPortal } from './layout/AppPageHeader'
import SearchSelect from './SearchSelect'

export default function WorkflowClientScope({ children, emptyText, emptyContent, testId, workspace = 'workflows', preference = 'workflow.assignments' }: {
  children: (clientId: number) => ReactNode; emptyText: string; emptyContent?: ReactNode; testId: string; workspace?: string; preference?: string
}) {
  const user = useAuthSession()?.user
  const fixedClient = user?.clientId ?? 0
  const [params, setParams] = useSearchParams()
  const [clients, setClients] = useState<Client[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  const [preferredClient, setClient] = useSessionPreference(`${preference}:${user?.id}:client`, readPreference(`employees.ui:${user?.id}:client`, 0))
  const requested = Number(params.get('clientId')) || preferredClient
  const clientId = fixedClient || (clients.some(row => row.id === requested) ? requested : clients.length === 1 ? clients[0].id : 0)

  useEffect(() => {
    if (fixedClient) return
    let current = true
    setLoading(true)
    void getClientsResult(true, false, { loader: false, forceRefresh: retry > 0 }).then(result => {
      if (!current) return
      setClients(result.data)
      setError(result.error)
      setLoading(false)
    })
    return () => { current = false }
  }, [fixedClient, user?.id, retry])

  const select = (value: string) => {
    setClient(Number(value))
    setParams(current => { const next = new URLSearchParams(current); next.set('clientId', value); return next }, { replace: true })
  }
  return <>
    {!fixedClient && <PageHeaderPortal slot={`${workspace}-client-controls`}>
      <SearchSelect testId={testId} disabled={loading} placeholder="Select client" value={clientId || undefined}
        onChange={select} options={clients.map(clientChoice)} />
    </PageHeaderPortal>}
    {!fixedClient && loading ? <Spin aria-label="Loading clients" />
      : error ? <Alert type="error" showIcon message={error} action={<Button onClick={() => setRetry(n => n + 1)}>Retry</Button>} />
      : !clientId ? (emptyContent ?? <Empty className="workflow-client-empty" image={<WorkspaceIcon icon="workflow">{Empty.PRESENTED_IMAGE_DEFAULT}</WorkspaceIcon>} description={emptyText} />) : children(clientId)}
  </>
}
