import type { CandidateDocumentMetadata, CandidateDocumentRequirement } from '../services/publicCandidateDocumentService'

export type CandidateDocumentSelection<T extends Pick<File, 'name' | 'size'> = File> = {
  files: T[]
  documentNumber: string
  previousDocumentNumber?: string
  bankIfsc?: string
  issueDate: string
  expiryDate: string
}
export const emptyDocumentSelection = (): CandidateDocumentSelection => ({ files: [], documentNumber: '', issueDate: '', expiryDate: '' })
export const maximumCandidateDocumentNumberLength = 180
export const maximumCandidateDocumentFiles = 64
export const maximumCandidateDocumentBytes = 100 * 1024 * 1024
const extension = (value: string) => (value.startsWith('.') ? value : `.${value}`).toLowerCase()
export const documentAccept = (document: CandidateDocumentRequirement) => document.allowedExtensions.map(extension).join(',')
export const documentSizeLabel = (bytes: number) => bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024 * 10) / 10} MB` : `${Math.ceil(bytes / 1024)} KB`
export const missingDocumentFiles = (doc: CandidateDocumentRequirement) =>
  Math.max(0, Math.max(doc.required ? 1 : 0, doc.minimumFileCount) - (doc.submittedFiles?.length ?? 0))
export const canAddDocumentFiles = (doc: CandidateDocumentRequirement) =>
  !doc.submittedFiles?.length || missingDocumentFiles(doc) > 0

export function validDocumentDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false
  const date = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function documentFieldValue(doc: CandidateDocumentRequirement, selection?: Pick<CandidateDocumentSelection, 'documentNumber' | 'previousDocumentNumber'>, editSavedDate = false) {
  const saved = doc.documentNumber ?? ''
  if (editSavedDate && doc.documentInputType === 'Date') {
    if (selection?.previousDocumentNumber !== undefined) return selection.documentNumber
    if (saved) return validDocumentDate(saved) ? saved : ''
  }
  return saved || selection?.documentNumber || ''
}

export function validateDocumentFiles(document: CandidateDocumentRequirement, files: Pick<File, 'name' | 'size'>[]) {
  const maximum = canAddDocumentFiles(document) ? Math.max(0, document.maximumFileCount - (document.submittedFiles?.length ?? 0)) : 0
  if (files.length > maximum) return `${document.label}: choose up to ${maximum} file${maximum === 1 ? '' : 's'}.`
  const allowed = document.allowedExtensions.map(extension)
  for (const file of files) {
    if (!file.size) return `${document.label}: ${file.name} is empty. Choose another file.`
    if (document.maximumFileSizeBytes > 0 && file.size > document.maximumFileSizeBytes)
      return `${document.label}: each file must be no larger than ${documentSizeLabel(document.maximumFileSizeBytes)}.`
    const suffix = file.name.lastIndexOf('.') >= 0 ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : ''
    if (allowed.length && !allowed.includes(suffix)) return `${document.label}: use ${allowed.join(', ')} files.`
  }
  return ''
}

export function missingDocumentField(document: CandidateDocumentRequirement) {
  if (document.documentInputType === 'Date') return document.documentNumberLabel === 'Date of birth'
    ? 'Please enter the date of birth.' : `Choose a date for ${document.label}.`
  return `Enter ${document.documentNumberLabel || 'the document number'} for ${document.label}.`
}

export function validateCandidateDocuments(documents: CandidateDocumentRequirement[], email: string, selections: Record<string, CandidateDocumentSelection<Pick<File, 'name' | 'size'>>>, allowEmpty = false, editSavedDates = false) {
  if (!/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(email.trim())) return 'Enter the email address that received your offer letter.'
  const files = documents.flatMap(document => selections[document.id]?.files || [])
  if (files.length > maximumCandidateDocumentFiles) return `Choose up to ${maximumCandidateDocumentFiles} files in total.`
  if (files.reduce((sum, file) => sum + file.size, 0) > maximumCandidateDocumentBytes) return 'The combined size of your documents must be no larger than 100 MB.'
  for (const document of documents) {
    const selected = selections[document.id] || emptyDocumentSelection()
    const minimum = missingDocumentFiles(document)
    if (selected.files.length < minimum) {
      const remaining = minimum - selected.files.length
      if (document.submittedFiles?.length) return `Upload ${remaining} more file${remaining === 1 ? '' : 's'} for ${document.label}.`
      return `Upload ${minimum > 1 ? `at least ${minimum} files for ` : ''}${document.label}.`
    }
    const fileError = validateDocumentFiles(document, selected.files)
    if (fileError) return fileError
    if (!selected.files.length && !document.submittedFiles?.length) continue
    const number = documentFieldValue(document, selected, editSavedDates).trim()
    const ifsc = (document.bankIfsc || selected.bankIfsc || '').trim()
    if (number.length > maximumCandidateDocumentNumberLength) return `${document.label}: document number must be ${maximumCandidateDocumentNumberLength} characters or fewer.`
    if (document.requiresDocumentNumber && !number) return missingDocumentField(document)
    if ((!document.documentNumber || selected.files.length) && document.documentInputType === 'Number' && /\D/.test(number)) return `${document.label}: use digits only.`
    if (number && (!document.documentNumber || editSavedDates || selected.files.length) &&
        document.documentInputType === 'Date' && !validDocumentDate(number)) return `Choose a valid date for ${document.label}.`
    if ((document.requiresBankIfsc || document.collectsBankIfsc && (number || ifsc))
      && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(ifsc)) return 'Enter a valid IFSC code for the bank document.'
    if (!selected.files.length) continue
    if (document.requiresIssueDate && !selected.issueDate) return `Enter the issue date for ${document.label}.`
    if (document.requiresExpiryDate && !selected.expiryDate) return `Enter the expiry date for ${document.label}.`
    if (selected.issueDate && selected.expiryDate && selected.expiryDate < selected.issueDate) return `${document.label}: expiry date cannot be before the issue date.`
  }
  if (!files.length && !allowEmpty) return 'Select at least one document to submit.'
  return ''
}

export function candidateDocumentMetadata(documents: CandidateDocumentRequirement[], selections: Record<string, CandidateDocumentSelection>, editSavedDates = false): CandidateDocumentMetadata[] {
  return documents.filter(doc => selections[doc.id]?.files.length || doc.collectsDocumentNumber && doc.submittedFiles?.length).map(doc => {
    const selected = selections[doc.id]
    const documentNumber = documentFieldValue(doc, selected, editSavedDates).trim()
    const previousDocumentNumber = editSavedDates && doc.documentInputType === 'Date'
      ? selected?.previousDocumentNumber : undefined
    return { id: doc.id, documentNumber, ...(previousDocumentNumber !== undefined && { previousDocumentNumber }),
      issueDate: selected?.issueDate || undefined, expiryDate: selected?.expiryDate || undefined,
      bankIfsc: (doc.bankIfsc || selected?.bankIfsc)?.trim().toUpperCase() || undefined }
  })
}
