import { FileTextOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { Tag } from 'antd'
import type { ReactNode } from 'react'
import type { Column } from './DataTable'
import type { DocumentRosterRow, RosterOfferPay } from '../services/recruitmentDocumentService'

type OfferCompensation = {
  sourceType: 'Offer' | 'Roster'
  offeredCtc: number
  currency: string
  rosterOffer?: Pick<DocumentRosterRow, 'values'>
  releasedOfferPay?: RosterOfferPay | null
  sentOfferPay?: RosterOfferPay | null
  lastSentOfferDocumentPublicId?: string | null
  lastSentFinalOfferDocumentPublicId?: string | null
}

const approvedStatuses = new Set(['Approved', 'Released', 'Pending Candidate', 'Accepted'])
const amountFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })

export function RecruitmentCtcBadge({ children, title }: { children: ReactNode; title?: string }) {
  return <Tag color="green" icon={<SafetyCertificateOutlined aria-hidden="true" />} title={title}>{children}</Tag>
}

export function approvedCtcColumn<T extends OfferCompensation>(status: (row: T) => string, showProposed = false, sentOnly = false): Column<T> {
  const pay = (row: T): (RosterOfferPay & { proposed?: boolean }) | null => {
    if (row.sourceType === 'Roster') {
      if (sentOnly) return row.sentOfferPay ?? null
      if (row.releasedOfferPay) return row.releasedOfferPay
      if (!showProposed || status(row) !== 'Draft') return null
      const entered = row.rosterOffer?.values.annualCtc?.replaceAll(',', '').trim() ?? ''
      const amount = /^\+?\d+(\.\d{1,2})?$/.test(entered) ? Number(entered) : 0
      return amount > 0 && amount <= 999999999999.99
        ? { amount, monthly: false, annualized: false, fromRosterHistory: false, proposed: true } : null
    }
    const approved = approvedStatuses.has(status(row)) || Boolean(row.lastSentFinalOfferDocumentPublicId || row.lastSentOfferDocumentPublicId)
    if (!(row.offeredCtc > 0) || (!approved && !showProposed)) return null
    return { amount: row.offeredCtc, monthly: false, annualized: false, fromRosterHistory: false, proposed: !approved }
  }
  const displayValue = (row: T, value: RosterOfferPay) => {
    const currency = row.currency || 'INR'
    return `${currency === 'INR' ? '₹' : currency + ' '}${amountFormat.format(value.amount)} / ${value.monthly ? 'month' : 'year'}`
  }
  const unissuedLabel = (row: T) => row.sourceType === 'Roster' ? 'Draft' : 'Proposed'
  return {
    key: 'approvedCtc',
    label: 'Approved CTC',
    width: 205,
    value: row => pay(row)?.amount ?? null,
    exportValue: row => {
      const value = pay(row)
      if (!value) return null
      if (value.proposed) return `${unissuedLabel(row)} · ${displayValue(row, value)}`
      if (value.fromRosterHistory) return `Recorded · ${displayValue(row, value)}`
      return value.monthly ? displayValue(row, value) : value.amount
    },
    render: row => {
      const value = pay(row)
      if (!value) return '—'
      const amount = displayValue(row, value)
      if (value.proposed) return <Tag color="orange">{unissuedLabel(row)} · {amount}</Tag>
      if (value.fromRosterHistory) return <Tag color="blue" icon={<FileTextOutlined aria-hidden="true" />}
        title={value.annualized ? 'Recorded roster remuneration × 12' : 'Recorded roster amount for the legacy offer'}>Recorded · {amount}</Tag>
      return <RecruitmentCtcBadge
        title={value.annualized ? 'Issued monthly remuneration × 12' : value.monthly ? 'Issued monthly remuneration' : 'Approved annual CTC'}>
        {amount}
      </RecruitmentCtcBadge>
    },
  }
}
