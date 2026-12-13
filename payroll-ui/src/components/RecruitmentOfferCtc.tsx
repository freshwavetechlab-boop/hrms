import { FileTextOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { Tag } from 'antd'
import type { ReactNode } from 'react'
import type { Column } from './DataTable'
import type { RosterOfferPay } from '../services/recruitmentDocumentService'

type OfferCompensation = {
  sourceType: 'Offer' | 'Roster'
  offeredCtc: number
  currency: string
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
    if (row.sourceType === 'Roster') return (sentOnly ? row.sentOfferPay : row.releasedOfferPay) ?? null
    const approved = approvedStatuses.has(status(row)) || Boolean(row.lastSentFinalOfferDocumentPublicId || row.lastSentOfferDocumentPublicId)
    if (!(row.offeredCtc > 0) || (!approved && !showProposed)) return null
    return { amount: row.offeredCtc, monthly: false, annualized: false, fromRosterHistory: false, proposed: !approved }
  }
  const displayValue = (row: T, value: RosterOfferPay) => {
    const currency = row.currency || 'INR'
    return `${currency === 'INR' ? '₹' : currency + ' '}${amountFormat.format(value.amount)} / ${value.monthly ? 'month' : 'year'}`
  }
  return {
    key: 'approvedCtc',
    label: 'Approved CTC',
    width: 205,
    value: row => pay(row)?.amount ?? null,
    exportValue: row => {
      const value = pay(row)
      if (!value) return null
      if (value.proposed) return `Proposed · ${displayValue(row, value)}`
      if (value.fromRosterHistory) return `Recorded · ${displayValue(row, value)}`
      return value.monthly ? displayValue(row, value) : value.amount
    },
    render: row => {
      const value = pay(row)
      if (!value) return '—'
      const amount = displayValue(row, value)
      if (value.proposed) return <Tag color="orange">Proposed · {amount}</Tag>
      if (value.fromRosterHistory) return <Tag color="blue" icon={<FileTextOutlined aria-hidden="true" />}
        title={value.annualized ? 'Recorded roster remuneration × 12' : 'Recorded roster amount for the legacy offer'}>Recorded · {amount}</Tag>
      return <RecruitmentCtcBadge
        title={value.annualized ? 'Issued monthly remuneration × 12' : value.monthly ? 'Issued monthly remuneration' : 'Approved annual CTC'}>
        {amount}
      </RecruitmentCtcBadge>
    },
  }
}
