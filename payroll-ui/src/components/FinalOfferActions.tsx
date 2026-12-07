import { useState } from 'react'
import { Button, Space, Tag, Typography } from 'antd'
import type { RecruitmentOffer } from '../types/payroll'
import { postJson } from '../services/apiClient'
import OfferLetterPreview from './OfferLetterPreview'

export default function FinalOfferActions({ offer, reload, showDocument = true }: { offer: RecruitmentOffer; reload: () => Promise<void>; showDocument?: boolean }) {
  const [busy, setBusy] = useState(false)
  if (offer.status !== 'Accepted' || (!offer.canRequestFinalOffer && !offer.finalApprovalWorkflowInstanceId)) return null
  const status = offer.finalApprovalStatus || 'Not requested'
  const currentDocument = offer.finalOfferLetterAttachmentPublicId
  const previousDocument = offer.previousFinalOfferLetterAttachmentPublicId
  const request = async () => {
    setBusy(true)
    try {
      const result = await postJson(`/api/recruitment/offers/${offer.id}/final-letter`, {}, null as RecruitmentOffer | null)
      if (result.ok) { window.dispatchEvent(new Event('hrms:actions-changed')); await reload() }
    } finally { setBusy(false) }
  }
  return <Space direction="vertical" size={4}>
    {currentDocument && status === 'Approved'
      ? showDocument && <OfferLetterPreview publicId={currentDocument} title={`${offer.candidateName} · Final signed offer`} label="Final signed letter" />
      : <>
        <Tag color={status === 'Pending' ? 'gold' : 'default'}>Final letter: {status === 'Pending' ? 'Departmental approval pending' : status}</Tag>
        {showDocument && previousDocument && <OfferLetterPreview publicId={previousDocument} title={`${offer.candidateName} · Previous approved offer`} label="Previous approved offer" />}
        {status !== 'Pending' && (!previousDocument || status === 'Approved') && <Button size="small" loading={busy} onClick={() => void request()}>{status === 'Approved' ? 'Retry final PDF' : 'Request final approval'}</Button>}
        {offer.finalOfferError && <Typography.Text type="danger" style={{ maxWidth: 320, whiteSpace: 'normal' }}>{offer.finalOfferError}</Typography.Text>}
      </>}
  </Space>
}
