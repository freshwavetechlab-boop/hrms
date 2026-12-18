import { Alert, Button, Checkbox, Form, Input, Modal, Radio, Skeleton, Switch } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { useRef, useState, type ReactNode } from 'react'
import type { DocumentNumberMode, NewOfferDocument, OfferDocumentRequestField, OfferDocumentRequestSelection } from '../services/recruitmentOfferMailService'
import './OfferDocumentRequestFields.css'

export type OfferDocumentRequestFieldsProps = {
  fields: OfferDocumentRequestField[]
  value: OfferDocumentRequestSelection[]
  onChange: (value: OfferDocumentRequestSelection[]) => void
  loading?: boolean
  error?: string
  disabled?: boolean
  onRetry?: () => void
  onAdd?: (document: NewOfferDocument) => Promise<void>
  action?: ReactNode
}

const blankDocument: NewOfferDocument = { attachmentName: '', fieldName: '', required: false }
const numberOptions = [{ label: 'Hidden', value: 'Hidden' }, { label: 'Optional', value: 'Optional' }, { label: 'Required', value: 'Required' }]

export default function OfferDocumentRequestFields({ fields, value, onChange, loading = false, error = '', disabled = false, onRetry, onAdd, action }: OfferDocumentRequestFieldsProps) {
  const requested = new Map(value.map(item => [item.fieldConfigurationId, item]))
  const [newDocument, setNewDocument] = useState<NewOfferDocument>()
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const saving = useRef(false)
  const update = (id: number, patch: Partial<OfferDocumentRequestSelection>) => onChange(value.map(item => item.fieldConfigurationId === id ? { ...item, ...patch } : item))

  async function addDocument() {
    if (saving.current || !onAdd || !newDocument?.attachmentName.trim() || !newDocument.fieldName.trim()) return
    saving.current = true
    setAdding(true)
    setAddError('')
    try { await onAdd(newDocument); setNewDocument(undefined) }
    catch (problem) { setAddError(problem instanceof Error ? problem.message : 'Could not add the document.') }
    finally { saving.current = false; setAdding(false) }
  }

  return <section className="offer-document-requests" aria-label="Requested documents">
    <div className="offer-document-requests-heading"><strong>Documents to request</strong>{action}
      {onAdd && <Button size="small" icon={<PlusOutlined />} disabled={disabled || loading} onClick={() => { setAddError(''); setNewDocument(blankDocument) }}>Add document</Button>}
      <span>{value.length} selected</span>
    </div>
    {error && <Alert type="error" showIcon message={error} action={onRetry && !disabled ? <Button size="small" onClick={onRetry}>Retry</Button> : undefined} />}
    {loading ? <Skeleton active paragraph={{ rows: 3 }} /> : <>
      <div className="offer-document-request-list" role="table" aria-label="Offer document requests">
        <div className="offer-document-request-head" role="row"><span role="columnheader">Document and text field</span><span role="columnheader">Request file</span><span role="columnheader">File required</span></div>
        {fields.map(field => <div className="offer-document-request-row" role="row" key={field.fieldConfigurationId}>
          <div role="cell"><strong>{field.label}</strong>
            {requested.has(field.fieldConfigurationId) && <div className="offer-document-number-options">
              <span>{requested.get(field.fieldConfigurationId)?.documentNumberMode === 'Required' && <b aria-hidden="true" style={{ color: '#ce1836' }}>* </b>}{field.documentNumberLabel || 'Document number'}</span>
              {field.clientNumberRule ? <strong title="Set for this client in Document Settings">{field.defaultDocumentNumberMode} · Client setting</strong>
                : <Radio.Group size="small" optionType="button" options={numberOptions} aria-label={`${field.label} text field`}
                value={requested.get(field.fieldConfigurationId)?.documentNumberMode ?? field.defaultDocumentNumberMode ?? 'Optional'} disabled={disabled}
                onChange={event => update(field.fieldConfigurationId, { documentNumberMode: event.target.value as DocumentNumberMode })} />}
            </div>}
          </div>
          <span role="cell" title={field.clientFileMode ? 'Set in Document Settings' : undefined}><Checkbox aria-label={`Request ${field.label}`} checked={requested.has(field.fieldConfigurationId)} disabled={disabled || !!field.clientFileMode} onChange={event => onChange(event.target.checked
            ? [...value, { fieldConfigurationId: field.fieldConfigurationId, required: field.defaultRequired ?? true, documentNumberMode: field.defaultDocumentNumberMode }]
            : value.filter(item => item.fieldConfigurationId !== field.fieldConfigurationId))} /></span>
          <span role="cell" title={field.clientFileMode ? 'Set in Document Settings' : undefined}><Switch aria-label={`${field.label} file required`} checked={requested.get(field.fieldConfigurationId)?.required === true} disabled={disabled || !!field.clientFileMode || !requested.has(field.fieldConfigurationId)} size="small" onChange={required => update(field.fieldConfigurationId, { required })} /></span>
        </div>)}
      </div>
      {!value.length && fields.length > 0 && <p className="offer-document-request-required" role="status">Select at least one document to include the upload link.</p>}
    </>}
    {newDocument && <Modal open centered width={430} zIndex={1800} className="recruitment-q-modal recruitment-q-editor-drawer" title="Add document" okText="Add document" confirmLoading={adding}
      closable={!adding} maskClosable={!adding} cancelButtonProps={{ disabled: adding }}
      okButtonProps={{ disabled: !newDocument.attachmentName.trim() || !newDocument.fieldName.trim() }}
      onCancel={() => { if (!adding) setNewDocument(undefined) }} onOk={() => void addDocument()}>
      {addError && <Alert showIcon type="error" message={addError} />}
      <Form layout="vertical" disabled={adding} onFinish={() => void addDocument()}>
        <Form.Item label="Attachment name" required><Input aria-label="Attachment name" autoFocus maxLength={180}
          value={newDocument.attachmentName} onChange={event => setNewDocument({ ...newDocument, attachmentName: event.target.value })} /></Form.Item>
        <Form.Item label="Text field name" required><Input aria-label="Text field name" maxLength={180}
          value={newDocument.fieldName} onChange={event => setNewDocument({ ...newDocument, fieldName: event.target.value })} /></Form.Item>
        <Form.Item label="Text field"><div className="offer-document-add-required">
          <Switch aria-label="Text field required" checked={newDocument.required} onChange={required => setNewDocument({ ...newDocument, required })} />
          <span>{newDocument.required ? 'Required' : 'Optional'}</span>
        </div></Form.Item>
      </Form>
    </Modal>}
  </section>
}
