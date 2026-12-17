import { useEffect, useState } from 'react'
import { Alert, Button, Input, Space, Spin, Tag } from 'antd'
import { applyClientCleanup, getClientCleanupPreview, type ClientCleanupPreview } from '../services/settingsService'

export default function ClientDataCleanup({ clientId, onCleared, onDeleted }: {
  clientId: number
  onCleared: () => Promise<void>
  onDeleted: () => Promise<void>
}) {
  const [preview, setPreview] = useState<ClientCleanupPreview | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const confirmationText = `DELETE ${clientId}`

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setConfirmation('')
    void getClientCleanupPreview(clientId, controller.signal).then(response => {
      if (controller.signal.aborted) return
      setPreview(response.ok ? response.data : null)
      if (!response.ok) setError(response.error || 'Could not review linked data.')
      setLoading(false)
    })
    return () => controller.abort()
  }, [clientId, refresh])

  const remove = async () => {
    if (!preview || preview.clientId !== clientId || preview.reviewRequired.length || saving || loading || confirmation !== confirmationText) return
    const deleteClient = preview.records.length === 0
    setSaving(true)
    setError('')
    try {
      const response = await applyClientCleanup(clientId, { confirmation, version: preview.version, deleteClient })
      if (!response.ok || !response.data?.success) setError(response.error || 'Client cleanup could not be confirmed.')
      else if (deleteClient) await onDeleted()
      else await onCleared()
      if (!response.ok || !deleteClient) setRefresh(value => value + 1)
    } finally { setSaving(false) }
  }

  return <Space direction="vertical" style={{ width: '100%' }}>
    {error && <Alert type="error" showIcon message={error} />}
    {loading && <Spin size="small" />}
    {preview && !loading && <>
      <Alert type="warning" showIcon message={preview.records.length ? 'Permanently remove linked data first' : 'Permanent client deletion'}
        description={preview.records.length ? 'The records listed below will be removed together, including any listed payroll and employee history.' : 'The client record can be removed after all linked records have been cleared.'} />
      {preview.records.length > 0 && <details><summary>{preview.records.reduce((total, row) => total + row.count, 0)} records to remove</summary>
        <Space wrap>{preview.records.map(row => <Tag key={row.table}>{row.table} · {row.count}</Tag>)}</Space>
      </details>}
      {preview.reviewRequired.length > 0 ? <>
        <Alert type="info" showIcon message="Review these links in their own modules first" />
        <Space wrap>{preview.reviewRequired.map(row => <Tag key={row.table}>{row.table} · {row.count}</Tag>)}</Space>
      </> : <Space wrap>
        <Input aria-label="Permanent deletion confirmation" placeholder={`Type ${confirmationText}`} value={confirmation} disabled={saving} onChange={event => setConfirmation(event.target.value)} />
        <Button danger loading={saving} disabled={confirmation !== confirmationText} onClick={() => void remove()}>
          {preview.records.length ? 'Permanently remove linked data' : 'Permanently delete client'}
        </Button>
      </Space>}
    </>}
    <Button size="small" disabled={loading || saving} onClick={() => { setError(''); setRefresh(value => value + 1) }}>Refresh data review</Button>
  </Space>
}
