import { useEffect, useState } from 'react'
import { Alert, Button, Modal, Skeleton, Tabs } from 'antd'
import { FileTextOutlined, MailOutlined } from '@ant-design/icons'
import DOMPurify from 'dompurify'
import PublicCandidateDocumentsPage from '../../pages/PublicCandidateDocumentsPage'
import { postJson } from '../../services/apiClient'
import type { CandidateDocumentRequest } from '../../services/publicCandidateDocumentService'
import type { OfferDocumentRequestSelection } from '../../services/recruitmentOfferMailService'

export type OfferDeliveryPreviewSettings = {
  applicationId: number
  offerId?: number
  annualCtc?: number
  joiningDate?: string
  documentRequests: OfferDocumentRequestSelection[]
}

type Preview = {
  recipient: string
  subject: string
  bodyHtml: string
  emailNotice: string
  documentForm: CandidateDocumentRequest
}

export default function RecruitmentQOfferDeliveryPreview({ clientId, settings, onClose }: {
  clientId: number
  settings: OfferDeliveryPreviewSettings
  onClose: () => void
}) {
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [tab, setTab] = useState('email')

  useEffect(() => {
    const controller = new AbortController()
    void postJson(`/api/recruitment/quick/offers/preview?clientId=${clientId}`, settings, null as Preview | null,
      { toast: false, loader: false, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data?.documentForm) setPreview(result.data)
      else setError(result.error || 'Could not load the preview. Close this window and try again.')
    })
    return () => controller.abort()
  }, [clientId, settings])

  return <Modal open centered zIndex={1800} width={880} className="recruitment-q-modal recruitment-q-offer-delivery-preview"
    title="Preview email & form" onCancel={onClose} footer={<Button onClick={onClose}>Close</Button>}>
    {error ? <Alert type="error" showIcon message={error} /> : !preview ? <Skeleton active paragraph={{ rows: 5 }} /> : <>
      <Alert showIcon type="info" message="Preview only. Links and uploads are inactive." />
      <Tabs activeKey={tab} onChange={setTab} tabBarGutter={16} items={[
        { key: 'email', label: <><MailOutlined /> Email</>, children: <>
          {preview.emailNotice && <Alert showIcon type="warning" message={preview.emailNotice} />}
          <article className="recruitment-q-preview-email">
            <dl><dt>To</dt><dd>{preview.recipient || 'Email pending'}</dd><dt>Subject</dt><dd>{preview.subject}</dd></dl>
            <div className="recruitment-q-preview-email-body" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(preview.bodyHtml, {
              ALLOWED_TAGS: ['p', 'div', 'span', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'a', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'blockquote', 'h1', 'h2', 'h3'],
              ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false,
            }) }} />
            <Button icon={<FileTextOutlined />} onClick={() => setTab('form')}>Preview upload form</Button>
          </article>
        </> },
        { key: 'form', label: <><FileTextOutlined /> Document upload form</>, children: <PublicCandidateDocumentsPage preview={preview.documentForm} /> },
      ]} />
    </>}
  </Modal>
}
