import { useState } from 'react'
import { Alert, Button, Modal, Segmented, Skeleton } from 'antd'
import { SettingOutlined } from '@ant-design/icons'
import { useOfferDocumentRequests } from '../../hooks/useOfferDocumentRequests'
import { saveDocumentNumberSettings, type DocumentNumberMode } from '../../services/recruitmentOfferMailService'

type Props = { clientId: number; clientName?: string }

export default function RecruitmentQDocumentSettings({ clientId, clientName }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="small" icon={<SettingOutlined />} disabled={!clientId} onClick={() => setOpen(true)}>Document Settings</Button>
    {open && <SettingsDialog clientId={clientId} clientName={clientName} close={() => setOpen(false)} />}
  </>
}

function SettingsDialog({ clientId, clientName, close }: Props & { close: () => void }) {
  const { fields, loading, error, refresh } = useOfferDocumentRequests(clientId)
  const [edits, setEdits] = useState<Record<number, DocumentNumberMode>>({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const changes = fields.filter(f => edits[f.fieldConfigurationId] && edits[f.fieldConfigurationId] !== f.defaultDocumentNumberMode)
    .map(({ fieldConfigurationId }) => ({ fieldConfigurationId, documentNumberMode: edits[fieldConfigurationId] }))

  const save = async () => {
    if (!changes.length || saving) return
    setSaving(true)
    setFailure('')
    const message = 'Could not save your document settings. Please try again.'
    try {
      const result = await saveDocumentNumberSettings(clientId, changes)
      if (result.ok && result.data?.saved) { close(); return }
      setFailure(result.error || message)
    } catch { setFailure(message) }
    finally { setSaving(false) }
  }

  return <Modal open centered width={690} className="recruitment-q-modal recruitment-q-document-settings"
    title={<>Document Settings <span className="q-number-client">{clientName || `Client #${clientId}`}</span></>}
    okText="Save" confirmLoading={saving} onOk={save}
    okButtonProps={{ disabled: !changes.length || loading || !!error }} onCancel={close}
    closable={!saving} maskClosable={false} keyboard={!saving} cancelButtonProps={{ disabled: saving }}>
    <div className="q-number-heading">
      <p>Number settings apply to all forms for this client, including pending links already sent. File requirements stay the same.</p>
    </div>
    {(error || failure) && <Alert showIcon type="error" message={error || failure}
      action={error ? <Button onClick={refresh}>Retry</Button> : undefined} />}
    {loading ? <Skeleton active /> : fields.map(field => {
      const id = field.fieldConfigurationId
      const mode = edits[id] ?? field.defaultDocumentNumberMode ?? 'Optional'
      return <div className="q-number-row" key={id}>
        <div><strong>{field.label}</strong>
          <small>{mode === 'Required' && <b aria-hidden="true">* </b>}{field.documentNumberLabel || 'Document number'}</small>
        </div>
        <Segmented options={['Hidden', 'Optional', 'Required']} value={mode} disabled={saving}
          aria-label={`${field.label} number setting`}
          onChange={next => setEdits(current => ({ ...current, [id]: next as DocumentNumberMode }))} />
      </div>
    })}
  </Modal>
}
