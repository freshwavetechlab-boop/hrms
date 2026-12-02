import type { DocumentRosterRow } from '../services/recruitmentDocumentService'

export const rosterMailTabs = ['Not sent', 'Queued', 'Sent', 'Failed', 'Unknown'] as const
export type RosterMailTab = 'All' | typeof rosterMailTabs[number]
export const rosterMailStatus = (row: Pick<DocumentRosterRow, 'offerMailStatus'>) => rosterMailTabs.find(status => status === row.offerMailStatus) || 'Unknown'
export const wasRosterOfferSent = (row: Pick<DocumentRosterRow, 'offerWasSent' | 'offerMailStatus'>) => row.offerWasSent === true || row.offerMailStatus === 'Sent'
export const canEmailRosterRow = (row: Pick<DocumentRosterRow, 'offerMailStatus' | 'canEmailOffer'>) => row.canEmailOffer === true && ['Not sent', 'Failed'].includes(rosterMailStatus(row))
export const filterRosterMail = (rows: DocumentRosterRow[], tab: RosterMailTab) => {
  if (tab === 'All') return rows
  if (tab === 'Sent') return rows.filter(wasRosterOfferSent)
  return rows.filter(row => rosterMailStatus(row) === tab && (tab !== 'Not sent' || !wasRosterOfferSent(row)))
}
export const rosterMailCounts = (rows: DocumentRosterRow[]) => Object.fromEntries((['All', ...rosterMailTabs] as const).map(tab => [tab, filterRosterMail(rows, tab).length])) as Record<RosterMailTab, number>
