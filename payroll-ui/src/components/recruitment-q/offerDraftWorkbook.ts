import type { OfferDocumentFields } from '../../services/offerDocumentFields'
import type { saveQuickOffer } from '../../services/recruitmentTalentService'
import { normalizeEmployeeImportDate } from '../../utils/employeeImportDate'
import { isMissingOfferField, offerDateValue, offerFieldError } from '../../utils/offerDocumentFieldValues'
import { qWorkbookDataRows, qWorkbookSheet, type QWorkbookColumn, type QWorkbookRow } from './recruitmentQBulkWorkbook'

export const draftSheetName = 'Offer drafts'
const identity = ['offerNumber', 'candidateName', 'positionTitle', 'templateName', 'currency'] as const
const visible: QWorkbookColumn[] = [
  { key: 'offerNumber', label: 'Offer number' }, { key: 'candidateName', label: 'Candidate' },
  { key: 'positionTitle', label: 'Job' }, { key: 'templateName', label: 'Letter template' },
  { key: 'currency', label: 'Currency' }, { key: 'offeredCtc', label: 'Annual CTC', required: true },
  { key: 'joining', label: 'Joining date', required: true }, { key: 'expiry', label: 'Respond by' },
  { key: 'remarks', label: 'Remarks' },
]
const reference = ['clientId', 'applicationId', 'offerId', 'templateId', 'revision'] as const
const detailKey = (templateId: number, key: string) => 'detail.' + templateId + '.' + key

export function draftColumns(drafts: OfferDocumentFields[]): QWorkbookColumn[] {
  const extras = new Map<string, QWorkbookColumn>()
  const multiple = new Set(drafts.map(d => d.templateId)).size > 1
  for (const draft of drafts) {
    for (const field of draft.fields) {
      const key = detailKey(draft.templateId, field.key)
      const suffix = multiple ? ' · ' + draft.templateName : ''
      const label = (field.label || field.key) + (field.type === 'percent' ? ' (%)' : '') + suffix
      extras.set(key, { key, label, required: field.required })
    }
  }
  const columns = [...visible, ...extras.values(), ...reference.map(key => ({ key, label: 'Reference ' + key }))]
  const labels = columns.map(c => c.label.trim().toLowerCase())
  return columns.map((c, i) => c.key.startsWith('detail.') && labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i])
    ? { ...c, label: c.label + ' [' + c.key + ']' } : c)
}

function draftCells(draft: OfferDocumentFields) {
  const cells: Record<string, string> = {
    joining: draft.proposedJoiningDate?.slice(0, 10) ?? '', expiry: draft.expiryDate?.slice(0, 10) ?? '',
    remarks: draft.remarks ?? '', offeredCtc: String(draft.offeredCtc),
  }
  for (const key of [...identity, ...reference]) cells[key] = String(draft[key] ?? '')
  for (const field of draft.fields) cells[detailKey(draft.templateId, field.key)] = draft.values[field.key] ?? ''
  return cells
}

export function draftSheet(drafts: OfferDocumentFields[]) {
  const columns = draftColumns(drafts)
  const sheet = qWorkbookSheet(draftSheetName, columns)
  sheet.rows.push(...qWorkbookDataRows(columns, drafts.map(draftCells)))
  sheet.hiddenColumns = reference.map(key => columns.findIndex(c => c.key === key))
  sheet.textColumns = columns.map((_, i) => i)
  sheet.freezeColumns = 2
  sheet.columnWidths = columns.map(c => Math.min(65, Math.max(22, c.label.length + 6)))
  return sheet
}

export type DraftChange = {
  rowNumber: number
  name: string
  changes: string[]
  errors: string[]
  missing: string[]
  request?: Parameters<typeof saveQuickOffer>[0]
  saved?: boolean
}

export function reviewDraftRows(rows: QWorkbookRow[], drafts: OfferDocumentFields[]): DraftChange[] {
  const byId = new Map(drafts.map(d => [String(d.offerId), d]))
  const ids = new Set<string>(), duplicate = new Set<string>()
  for (const { cells } of rows) {
    if (ids.has(cells.offerId)) duplicate.add(cells.offerId)
    ids.add(cells.offerId)
  }
  return rows.map(({ rowNumber, cells }): DraftChange => {
    const draft = byId.get(cells.offerId)
    const result: DraftChange = { rowNumber, name: draft?.candidateName || cells.offerNumber, changes: [], errors: [], missing: [] }
    const fail = (message: string) => ({ ...result, errors: [message] })
    if (!draft || draft.offerId <= 0) return fail('Draft unavailable. Check the client, offer number and status.')
    if (duplicate.has(cells.offerId)) return fail('Repeated offer. Keep only one row per draft.')
    const original = draftCells(draft)
    if (reference.some(key => cells[key] !== original[key])) return fail('Draft or template changed. Download again.')
    if (identity.some(key => cells[key] !== original[key].trim())) return fail('Keep the offer, candidate, job, template and currency unchanged.')
    if (Object.keys(cells).some(key => key.startsWith('detail.') && cells[key] && !Object.hasOwn(original, key)))
      return fail('Use only the columns for this letter template.')
    const amount = cells.offeredCtc.replace(/[,₹]/g, '').trim()
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) result.errors.push('Enter a positive annual CTC with up to two decimals.')
    const joining = offerDateValue(cells.joining), expiry = offerDateValue(cells.expiry)
    if (!normalizeEmployeeImportDate(joining) || (expiry && !normalizeEmployeeImportDate(expiry)))
      result.errors.push('Use valid dates in YYYY-MM-DD format.')
    if (Number(amount) !== draft.offeredCtc) result.changes.push('Annual CTC')
    if (joining !== original.joining) result.changes.push('Joining date')
    if (expiry !== original.expiry) result.changes.push(expiry ? 'Respond by' : 'Use default response deadline')
    if (cells.remarks !== original.remarks.trim()) result.changes.push(cells.remarks ? 'Remarks' : 'Clear remarks')
    if (draft.unavailableReason && result.changes.length) return fail(draft.unavailableReason)
    const values: Record<string, string> = {}
    for (const field of draft.fields) {
      const key = detailKey(draft.templateId, field.key)
      if (!Object.hasOwn(cells, key)) return fail('A column for this template is missing. Download again.')
      const raw = cells[key]
      const value = field.type === 'date' ? offerDateValue(raw) : raw
      const label = field.label || field.key
      if (isMissingOfferField(field, value)) {
        if (field.required) result.missing.push(label)
      } else {
        const error = offerFieldError(field, value)
        if (error) result.errors.push(label + ' · ' + error)
      }
      if (raw === original[key].trim()) continue
      values[field.key] = value
      result.changes.push(value ? label : 'Clear ' + label)
    }
    if (result.changes.length && !result.errors.length) result.request = {
      id: draft.offerId, applicationId: draft.applicationId, status: 'Draft', offeredCtc: Number(amount), currency: draft.currency,
      proposedJoiningDate: joining, expiryDate: expiry || null, remarks: cells.remarks === original.remarks.trim() ? original.remarks : cells.remarks,
      expectedOfferTemplateId: draft.templateId || undefined, documentRevision: draft.revision, documentValues: values,
      offerLetterAttachmentPublicId: draft.offerLetterAttachmentPublicId,
    }
    return result
  })
}
