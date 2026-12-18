import { Form, Input } from 'antd'
import type { CandidateDocumentRequirement } from '../services/publicCandidateDocumentService'
import { maximumCandidateDocumentNumberLength, type CandidateDocumentSelection } from '../utils/candidateDocumentUpload'

export function CandidateDocumentTitle({ doc }: { doc: CandidateDocumentRequirement }) {
  const required = doc.required || doc.minimumFileCount > 0
  const saved = !!doc.submittedFiles?.length
  return <div className="candidate-document-title">
    <h2>{required && <span className="candidate-document-star" aria-label="Required">*</span>}{doc.label}</h2>
    <span className={saved ? 'is-saved' : required ? 'is-required' : undefined}>{saved ? 'Uploaded' : required ? 'Required' : 'Optional'}</span>
  </div>
}

export function CandidateDocumentFields({ doc, selection, onChange, readOnly }: {
  doc: CandidateDocumentRequirement
  selection?: CandidateDocumentSelection
  onChange: (id: string, patch: Partial<CandidateDocumentSelection>) => void
  readOnly?: boolean
}) {
  const saved = !!doc.submittedFiles?.length
  const showNumber = doc.requiresDocumentNumber || doc.collectsDocumentNumber
  const showIfsc = doc.requiresBankIfsc || doc.collectsBankIfsc
  if (!showNumber && !showIfsc && (saved || !doc.requiresIssueDate && !doc.requiresExpiryDate)) return null
  const label = doc.documentNumberLabel || (showIfsc ? 'Bank account number' : 'Document number')
  const number = doc.documentNumber || selection?.documentNumber || ''
  const requireIfsc = doc.requiresBankIfsc || !!number.trim()
  return <div className="candidate-document-metadata">
    {showNumber && <Form.Item label={label} required={doc.requiresDocumentNumber}>
      <Input aria-label={label} aria-required={doc.requiresDocumentNumber} value={number} readOnly={readOnly || !!doc.documentNumber}
        type={doc.documentInputType === 'Date' && !doc.documentNumber ? 'date' : 'text'}
        inputMode={doc.documentInputType === 'Number' ? 'numeric' : undefined}
        maxLength={maximumCandidateDocumentNumberLength} onChange={event => {
          if (doc.documentInputType !== 'Number' || /^\d*$/.test(event.target.value)) onChange(doc.id, { documentNumber: event.target.value })
        }} />
    </Form.Item>}
    {showIfsc && <Form.Item label="IFSC" required={requireIfsc}>
      <Input aria-label="IFSC" aria-required={requireIfsc} value={doc.bankIfsc || selection?.bankIfsc || ''} readOnly={readOnly || !!doc.bankIfsc}
        maxLength={11} onChange={event => onChange(doc.id, { bankIfsc: event.target.value.toUpperCase() })} />
    </Form.Item>}
    {!saved && doc.requiresIssueDate && <Form.Item label="Issue date" required>
      <Input aria-label={`${doc.label} issue date`} aria-required type="date" value={selection?.issueDate || ''}
        onChange={event => onChange(doc.id, { issueDate: event.target.value })} />
    </Form.Item>}
    {!saved && doc.requiresExpiryDate && <Form.Item label="Expiry date" required>
      <Input aria-label={`${doc.label} expiry date`} aria-required type="date" value={selection?.expiryDate || ''}
        onChange={event => onChange(doc.id, { expiryDate: event.target.value })} />
    </Form.Item>}
  </div>
}
