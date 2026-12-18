import { useEffect, useState } from 'react'
import { Alert, Button, Input, Modal, Select, Spin, Tag } from 'antd'
import { CheckCircleOutlined, DeleteOutlined, ReloadOutlined, SafetyOutlined, TeamOutlined } from '@ant-design/icons'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { clientChoice, clientSelectProps } from './ClientOption'
import { getClientsResult, type EmployeeDirectoryClient } from '../services/payrollService'
import { confirmTalentDeletion, reviewTalentDeletion, type TalentDeletionPreview, type TalentDeletionResult } from '../services/deleteOperationsService'
import './DeleteOperations.css'

const count = (n: number) => n.toLocaleString('en-IN')

export default function DeleteOperations() {
  const [clients, setClients] = useState<EmployeeDirectoryClient[]>([])
  const [clientId, setClientId] = useState<number>()
  const [directoryError, setDirectoryError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void getClientsResult(true, false, { loader: false, forceRefresh: true }).then(result => {
      if (!active) return
      setClients(result.ok ? result.data : [])
      setDirectoryError(result.ok && result.data.length ? '' : result.error || 'No clients are available.')
      setLoading(false)
    })
    return () => { active = false }
  }, [reload])

  return <section className="security-module security-workspace deletion-workspace">
    <PageHeaderPortal slot="security-client-controls">
      <div className="security-header-client">
        <span>Client</span>
        <Select<number> aria-label="Client for deletion review" placeholder="Choose a client" allowClear
          value={clientId} disabled={busy || loading} loading={loading} onChange={setClientId}
          {...clientSelectProps(clients.map(clientChoice))} />
      </div>
    </PageHeaderPortal>
    <div className="security-page-stack">
      {directoryError && <Alert type="error" showIcon message={directoryError} action={<Button onClick={() => {
        setLoading(true); setReload(n => n + 1)
      }}>Retry</Button>} />}
      <section className="deletion-panel">
        <div className="deletion-title"><TeamOutlined /><h2>Talent Acquisition</h2>
          <Tag>Q Mode + Classic</Tag>
        </div>
        {!clientId
          ? <div className="deletion-start"><SafetyOutlined /><h3>Choose a client to review</h3>
            <p>Use the client list above to see the records and files that would be removed.</p></div>
          : <TalentReview key={clientId} clientId={clientId} busy={busy} setBusy={setBusy} />}
      </section>
    </div>
  </section>
}

function TalentReview({ clientId, busy, setBusy }: { clientId: number; busy: boolean; setBusy: (value: boolean) => void }) {
  const [preview, setPreview] = useState<TalentDeletionPreview>()
  const [error, setError] = useState('')
  const [result, setResult] = useState<TalentDeletionResult>()
  const [revision, setRevision] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    void reviewTalentDeletion(clientId, controller.signal).then(response => {
      if (controller.signal.aborted) return
      if (response.ok && response.data?.clientId === clientId) setPreview(response.data)
      else setError(response.error || 'Unable to review this client. Refresh and try again.')
      setLoading(false)
    })
    return () => controller.abort()
  }, [clientId, revision])

  const refresh = () => {
    setPreview(undefined); setLoading(true); setConfirming(false); setTyped('')
    setRevision(n => n + 1)
  }
  const total = preview?.groups.reduce((sum, group) => sum + group.count, 0) ?? 0
  const files = preview?.fileCount ?? 0
  const empty = !total && !files
  const blocked = !!preview?.blockers.length
  const canDelete = !!preview?.version && !!preview.clientCode && !blocked && !empty && !busy && !loading
  const matches = canDelete && typed.trim() === preview?.clientCode
  const remove = async () => {
    if (!confirming || !matches || !preview || preview.clientId !== clientId) return
    setBusy(true); setError(''); setResult(undefined)
    try {
      const response = await confirmTalentDeletion(preview, typed)
      if (response.ok && response.data?.clientId === clientId) setResult(response.data)
      else setError(response.error || 'Could not confirm deletion. Check the latest counts before trying again.')
    } finally {
      setBusy(false); refresh()
    }
  }

  return <div className="deletion-review">
    <PageHeaderPortal slot="security-page-controls"><div className="deletion-actions">
      <Button icon={<ReloadOutlined />} disabled={busy || loading} onClick={() => { setError(''); setResult(undefined); refresh() }}>Refresh</Button>
      <Button type="primary" danger icon={<DeleteOutlined />} disabled={!canDelete} onClick={() => { setTyped(''); setConfirming(true) }}>
        {total === 0 && files > 0 ? 'Review file deletion' : 'Review deletion'}
      </Button>
    </div></PageHeaderPortal>
    {error && <Alert type="error" showIcon message={error} />}
    {result && <Alert showIcon type={result.filesPending ? 'warning' : 'success'}
      message={`${count(result.deletedRows)} records and ${count(result.filesRemoved)} files removed.`}
      description={result.filesPending ? `${count(result.filesPending)} files could not be removed. Check storage access and review the remaining files to retry.` : undefined} />}
    {loading && <div className="deletion-start" role="status"><Spin /><p>Checking recruitment records and files…</p></div>}
    {preview && <>
      <div className="deletion-client"><Tag color="blue">{preview.clientCode}</Tag><strong>{preview.clientName}</strong></div>
      {blocked && <Alert type="error" showIcon message="Deletion is blocked" description={<ul>{preview.blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>} />}
      <div className="deletion-kept"><CheckCircleOutlined />
        <div><strong>Kept safe</strong><p>Pipeline setup ({count(preview.pipelineCount)}), stages, templates, client settings, Employee Master and payroll.</p></div>
      </div>
      {empty ? <p>No recruitment records or files are waiting for deletion.</p> : <>
        <div><h3>{count(total)} records and {count(files)} files</h3>
          <p>{total === 0 ? 'Only the remaining files will be removed.' : 'This clears recruitment history in both modes. Job and document links stop working. Recruitment numbering restarts. Email already delivered cannot be recalled.'}</p>
        </div>
        <dl className="deletion-counts">
          {preview.groups.map(group => <div key={group.label}><dt>{group.label}</dt><dd>{count(group.count)}</dd></div>)}
          {files > 0 && <div><dt>Files including old versions</dt><dd>{count(files)}</dd></div>}
        </dl>
      </>}
      <Modal title="Permanently delete Talent Acquisition data?" open={confirming}
        okText="Delete permanently" okButtonProps={{ danger: true, disabled: !matches, icon: <DeleteOutlined /> }}
        onOk={() => void remove()} onCancel={() => setConfirming(false)} confirmLoading={busy}
        maskClosable={false} keyboard={!busy} closable={!busy} cancelButtonProps={{ disabled: busy }}>
        <div className="deletion-confirm">
          <strong>{preview.clientName} · {preview.clientCode}</strong>
          <Alert type="error" showIcon message={`Remove ${count(total)} records and ${count(files)} files. This cannot be undone.`}
            description="Both Q Mode and Classic are affected. Pipeline settings and Employee Master will stay." />
          <label htmlFor="deletion-code">Type <strong>{preview.clientCode}</strong> to confirm</label>
          <Input id="deletion-code" autoComplete="off" value={typed} disabled={busy} onChange={event => setTyped(event.target.value)} />
          {busy && <span role="status">Deleting records and files. Please wait…</span>}
        </div>
      </Modal>
    </>}
  </div>
}
