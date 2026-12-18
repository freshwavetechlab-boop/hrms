import { useState } from 'react'
import { Alert, Button, Modal, Segmented, Select, Skeleton } from 'antd'
import { SettingOutlined } from '@ant-design/icons'
import { useOfferDocumentRequests } from '../../hooks/useOfferDocumentRequests'
import { saveDocumentNumberSettings, type DocumentSettingsChange, type OfferDocumentRequestField } from '../../services/recruitmentOfferMailService'

type Props = { clientId: number; clientName?: string }
type Choices = Omit<DocumentSettingsChange, 'fieldConfigurationId'>
const modes = ['Hidden', 'Optional', 'Required']
const inputTypes = ['Text', 'Number', 'Date'].map(value => ({ label: value, value }))
const currentChoices = (field: OfferDocumentRequestField): Required<Choices> => ({
  fileMode: field.clientFileMode ?? (field.defaultSelected === false ? 'Hidden' : field.defaultRequired === false ? 'Optional' : 'Required'),
  documentNumberMode: field.defaultDocumentNumberMode ?? 'Optional',
  documentInputType: field.documentInputType ?? 'Text',
})

export default function RecruitmentQDocumentSettings({ clientId, clientName }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="small" icon={<SettingOutlined />} disabled={!clientId} onClick={() => setOpen(true)}>Document Settings</Button>
    {open && <SettingsDialog clientId={clientId} clientName={clientName} close={() => setOpen(false)} />}
  </>
}

function SettingsDialog({ clientId, clientName, close }: Props & { close: () => void }) {
  const { fields, loading, error, refresh } = useOfferDocumentRequests(clientId)
  const [edits, setEdits] = useState<Record<number, Choices>>({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const changes = fields.flatMap(field => {
    const fieldConfigurationId = field.fieldConfigurationId
    const current = currentChoices(field)
    const changed = Object.entries(edits[fieldConfigurationId] || {}).filter(([key, value]) => current[key as keyof Choices] !== value)
    return changed.length ? [{ fieldConfigurationId, ...Object.fromEntries(changed) }] : []
  })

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

  return <Modal open centered width={930} className="recruitment-q-modal recruitment-q-document-settings"
    title={<>Document Settings <span className="q-number-client">{clientName || `Client #${clientId}`}</span></>}
    okText="Save" confirmLoading={saving} onOk={save}
    okButtonProps={{ disabled: !changes.length || loading || !!error }} onCancel={close}
    closable={!saving} maskClosable={false} keyboard={!saving} cancelButtonProps={{ disabled: saving }}>
    <div className="q-number-heading">
      <p>Changes apply to this client’s forms and pending links. Uploaded files stay saved.</p>
    </div>
    {(error || failure) && <Alert showIcon type="error" message={error || failure}
      action={error ? <Button onClick={refresh}>Retry</Button> : undefined} />}
    {!loading && fields.length > 0 && <div className="q-document-head" aria-hidden="true">
      <span>Document</span><span>File upload</span><span>Document field</span><span>Input type</span>
    </div>}
    {loading ? <Skeleton active /> : fields.map(field => {
      const id = field.fieldConfigurationId
      const { fileMode, documentNumberMode, documentInputType } = { ...currentChoices(field), ...edits[id] }
      const update = (patch: Choices) => setEdits(current => ({ ...current, [id]: { ...current[id], ...patch } }))
      const hidden = fileMode === 'Hidden'
      const label = documentInputType === 'Date' && field.documentNumberLabel === 'Document number' ? 'Date' : field.documentNumberLabel || 'Document number'
      return <div className="q-number-row" key={id}>
        <div><strong>{fileMode === 'Required' && <b aria-hidden="true">* </b>}{field.label}</strong>
          <small>{!hidden && documentNumberMode === 'Required' && <b aria-hidden="true">* </b>}{label}</small>
        </div>
        <div><span>File upload</span><Segmented block options={modes} value={fileMode} disabled={saving}
          aria-label={`${field.label} file upload`} onChange={next => update({ fileMode: next as Choices['fileMode'] })} /></div>
        <div><span>Document field</span><Segmented block options={modes} value={hidden ? 'Hidden' : documentNumberMode} disabled={saving || hidden}
          aria-label={`${field.label} number setting`} onChange={next => update({ documentNumberMode: next as Choices['documentNumberMode'] })} /></div>
        <div><span>Input type</span><Select aria-label={`${field.label} input type`} options={inputTypes} value={documentInputType}
          disabled={saving || hidden || documentNumberMode === 'Hidden'} onChange={next => update({ documentInputType: next })} /></div>
      </div>
    })}
  </Modal>
}
