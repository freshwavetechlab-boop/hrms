import { Form, Input } from 'antd'
import type { CandidateDocumentRequirement } from '../services/publicCandidateDocumentService'
import { documentFieldValue, maximumCandidateDocumentNumberLength, missingDocumentFiles, validDocumentDate, type CandidateDocumentSelection } from '../utils/candidateDocumentUpload'

export function CandidateDocumentTitle({ doc }: { doc: CandidateDocumentRequirement }) {
  const required = doc.required || doc.minimumFileCount > 0
  const saved = !!doc.submittedFiles?.length
  return <div className="candidate-document-title">
    <h2>{required && <span className="candidate-document-star" aria-label="Required">*</span>}{doc.label}</h2>
    <span className={saved && !missingDocumentFiles(doc) ? 'is-saved' : required ? 'is-required' : undefined}>
      {saved ? missingDocumentFiles(doc) ? `${doc.submittedFiles!.length} of ${doc.minimumFileCount} uploaded` : 'Uploaded' : required ? 'Required' : 'Optional'}
    </span>
  </div>
}

export function CandidateDocumentFields({ doc, selection, onChange, readOnly, editSavedDates = false }: {
  doc: CandidateDocumentRequirement
  selection?: CandidateDocumentSelection
  onChange: (id: string, patch: Partial<CandidateDocumentSelection>) => void
  readOnly?: boolean
  editSavedDates?: boolean
}) {
  const editingSavedDate = editSavedDates && !readOnly && doc.documentInputType === 'Date'
  const needsFileDates = !doc.submittedFiles?.length || !!selection?.files.length
  const showNumber = doc.requiresDocumentNumber || doc.collectsDocumentNumber
  const showIfsc = doc.requiresBankIfsc || doc.collectsBankIfsc
  if (!showNumber && !showIfsc && (!needsFileDates || !doc.requiresIssueDate && !doc.requiresExpiryDate)) return null
  const label = doc.documentNumberLabel || (showIfsc ? 'Bank account number' : 'Document number')
  const number = documentFieldValue(doc, selection, editingSavedDate)
  const legacyDate = editingSavedDate && doc.documentNumber && !validDocumentDate(doc.documentNumber)
  const requireIfsc = doc.requiresBankIfsc || !!number.trim()
  return <div className="candidate-document-metadata">
    {showNumber && <Form.Item label={label} required={doc.requiresDocumentNumber}
      extra={legacyDate ? 'The previous value was saved as text. Choose a date to update it.' : undefined}>
      <Input aria-label={label} aria-required={doc.requiresDocumentNumber} value={number}
        readOnly={readOnly || !!doc.documentNumber && !editingSavedDate}
        type={doc.documentInputType === 'Date' && (!doc.documentNumber || editingSavedDate) ? 'date' : 'text'}
        inputMode={doc.documentInputType === 'Number' ? 'numeric' : undefined}
        maxLength={maximumCandidateDocumentNumberLength} onChange={event => {
          if (doc.documentInputType !== 'Number' || /^\d*$/.test(event.target.value)) onChange(doc.id, {
            documentNumber: event.target.value, previousDocumentNumber: editingSavedDate && doc.submittedFiles?.length ? doc.documentNumber ?? '' : undefined,
          })
        }} />
    </Form.Item>}
    {showIfsc && <Form.Item label="IFSC" required={requireIfsc}>
      <Input aria-label="IFSC" aria-required={requireIfsc} value={doc.bankIfsc || selection?.bankIfsc || ''} readOnly={readOnly || !!doc.bankIfsc}
        maxLength={11} onChange={event => onChange(doc.id, { bankIfsc: event.target.value.toUpperCase() })} />
    </Form.Item>}
    {needsFileDates && doc.requiresIssueDate && <Form.Item label="Issue date" required>
      <Input aria-label={`${doc.label} issue date`} aria-required type="date" value={selection?.issueDate || ''}
        onChange={event => onChange(doc.id, { issueDate: event.target.value })} />
    </Form.Item>}
    {needsFileDates && doc.requiresExpiryDate && <Form.Item label="Expiry date" required>
      <Input aria-label={`${doc.label} expiry date`} aria-required type="date" value={selection?.expiryDate || ''}
        onChange={event => onChange(doc.id, { expiryDate: event.target.value })} />
    </Form.Item>}
  </div>
}
