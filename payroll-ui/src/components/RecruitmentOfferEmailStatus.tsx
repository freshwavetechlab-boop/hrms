import { CheckCircleOutlined, ClockCircleOutlined, ExclamationCircleOutlined, MailOutlined } from '@ant-design/icons'
import type { DocumentRosterRow } from '../services/recruitmentDocumentService'
import type { OfferListRecord } from '../utils/recruitmentOfferLists'

export function rosterOfferEmailState(row: DocumentRosterRow): string {
  if (!row.email?.trim()) return 'Email missing'
  if (row.canResendOffer && row.offerMailState === 'Ready to send') return 'Ready to resend'
  return row.offerMailState || (row.canEmailOffer && row.offerMailStatus === 'Not sent'
    ? 'Ready to send' : row.offerMailStatus || 'Check delivery')
}

export function offerEmailState(row: OfferListRecord): string {
  return row.rosterOffer ? rosterOfferEmailState(row.rosterOffer) : row.finalOfferMailState || row.offerMailState || 'Check delivery'
}

function statusTone(state: string) {
  switch (state) {
    case 'Email missing':
    case 'Invalid email': return 'missing'
    case 'Bounced':
    case 'Delivery issue':
    case 'Send failed':
    case 'Failed': return 'failed'
    case 'Sent': return 'sent'
    case 'Queued':
    case 'Resend queued': return 'queued'
    case 'Ready to send':
    case 'Ready to resend': return 'ready'
    case 'Needs details':
    case 'Not sent':
    case 'Awaiting approval': return 'attention'
    default: return 'neutral'
  }
}

export function offerEmailRowClass(state: string) {
  return `offer-email-row offer-email-row--${statusTone(state)}`
}

export default function RecruitmentOfferEmailStatus({ state, message, onAction, actionLabel }: {
  state: string; message?: string; onAction?: () => void; actionLabel?: string
}) {
  const tone = statusTone(state)
  const icon = tone === 'sent' ? <CheckCircleOutlined />
    : tone === 'queued' ? <ClockCircleOutlined />
      : ['missing', 'failed', 'attention'].includes(tone) ? <ExclamationCircleOutlined /> : <MailOutlined />
  return <div className={`offer-email-status offer-email-status--${tone}`}>
    {onAction ? <button type="button" className="offer-email-status-action" aria-label={actionLabel ? `${state}. ${actionLabel}` : state} onClick={onAction}>
      <strong>{icon}{state}</strong>
    </button> : <strong>{icon}{state}</strong>}
    {message && <small>{message}</small>}
  </div>
}
