import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Alert, Button, Card, Form, Input, Modal, Result, Skeleton } from 'antd'
import { DeleteOutlined, FileTextOutlined } from '@ant-design/icons'
import FileDropZone from '../components/FileDropZone'
import OfferLetterPreview from '../components/OfferLetterPreview'
import { RecruitmentCtcBadge } from '../components/RecruitmentOfferCtc'
import { CandidateDocumentFields, CandidateDocumentTitle } from '../components/CandidateDocumentFields'
import RecruitmentDynamicForm, { validateDynamicForm } from '../components/RecruitmentDynamicForm'
import { candidateDocumentForm, getCandidateDocumentRequest, submitCandidateDocuments, type CandidateDocumentRequest, type CandidateDocumentRequirement, type CandidateDocumentResult, type CandidateDocumentSubmission } from '../services/publicCandidateDocumentService'
import { canAddDocumentFiles, candidateDocumentMetadata, documentAccept, documentSizeLabel, emptyDocumentSelection, missingDocumentFiles, validateCandidateDocuments, validateDocumentFiles, type CandidateDocumentSelection } from '../utils/candidateDocumentUpload'
import { publicRecruitmentEmployer } from '../utils/publicRecruitmentPresentation'
import { offerDateTime } from '../utils/offerAcceptance'
import { readSubmittedDocument } from '../services/publicCandidateDocumentService'
import SubmittedJoiningDocuments from '../components/SubmittedJoiningDocuments'
import { completePublicCandidateAction, loadPublicCandidateActionOptions, uploadPublicCandidateActionFile } from '../services/recruitmentOrchestrationService'
import { joiningDigest, joiningRequest, redirectToJoiningDocuments, type JoiningHeaders } from '../services/joiningOfferService'
import type { DynamicLookupOption, PublicCandidateOffer, PublicFormValue, PublicUploadedFile, PublicUploadMetadata } from '../types/recruitmentOrchestration'
import './PublicCandidateDocumentsPage.css'

function pathToken() { try { return decodeURIComponent(window.location.pathname.split('/').filter(Boolean).at(-1) || '') } catch { return '' } }

type AdminDocumentAccess = {
  request: CandidateDocumentRequest
  saved: boolean
  readFile: (id: string, signal: AbortSignal) => Promise<Blob>
  readPdf: (signal: AbortSignal, download?: boolean) => Promise<Blob>
  submit: (form: FormData) => Promise<CandidateDocumentResult<CandidateDocumentSubmission>>
}

function CandidateOfferReview({ offer, preview, joiningHeaders, readPdf }: { offer: PublicCandidateOffer; preview: boolean; joiningHeaders?: JoiningHeaders; readPdf?: AdminDocumentAccess['readPdf'] }) {
  return <section className="candidate-documents-offer" aria-label="Offer details">
    <dl>
      <div><dt>Offer number</dt><dd>{offer.offerNumber}</dd></div>
      <div><dt>Annual CTC</dt><dd>{offer.offeredCtc
        ? <RecruitmentCtcBadge>{offer.currency === 'INR' ? '₹' : offer.currency + ' '}{Number(offer.offeredCtc).toLocaleString('en-IN')} / year</RecruitmentCtcBadge>
        : 'Pending'}</dd></div>
      <div><dt>Joining date</dt><dd>{offer.proposedJoiningDate && !offer.proposedJoiningDate.startsWith('0001-') ? new Date(offer.proposedJoiningDate).toLocaleDateString('en-IN') : 'Pending'}</dd></div>
      {offer.status !== 'Issued' && offer.expiryDate && <div><dt>Respond by</dt><dd>{new Date(offer.expiryDate).toLocaleDateString('en-IN')}</dd></div>}
    </dl>
    {(readPdf || offer.documentUrl || preview) && <OfferLetterPreview readPdf={readPdf} documentUrl={readPdf ? undefined : offer.documentUrl ?? undefined}
      requestHeaders={joiningHeaders} title={`Offer ${offer.offerNumber}`} label="View offer letter" downloadInPreview directDownload disabled={preview} />}
  </section>
}

export default function PublicCandidateDocumentsPage({ token: suppliedToken, preview, joiningHeaders, onJoiningSessionEnded, onJoiningRequired, admin }: {
  token?: string; preview?: CandidateDocumentRequest; joiningHeaders?: JoiningHeaders; onJoiningSessionEnded?: () => void
  onJoiningRequired?: (linkHash: string) => void
  admin?: AdminDocumentAccess
}) {
  const { token: routeToken } = useParams<{ token: string }>()
  const token = admin ? '' : suppliedToken ?? routeToken ?? pathToken()
  const [loadedContext, setContext] = useState<CandidateDocumentRequest | null>(null)
  const context = admin?.request ?? preview ?? loadedContext
  const isPreview = Boolean(preview)
  const review = context?.offerReview
  const offer = review?.offer
  const issuedOffer = offer?.status === 'Issued'
  const canAccept = !admin && review?.status === 'Open' && (offer?.status === 'Released' || offer?.status === 'Pending Candidate' || (issuedOffer && !!joiningHeaders))
  const canUpdateDocuments = canAccept || (!!admin && review?.status === 'Documents' && (issuedOffer || offer?.status === 'Released' || offer?.status === 'Pending Candidate'))
  const documentsSubmitted = context?.status === 'Completed'
  const storedDocuments = documentsSubmitted && !!context?.documents.some(item => item.submittedFiles?.length)
  const pendingUploads = context?.documents.filter(item => !item.submittedFiles?.length) ?? []
  const uploadDocuments = context?.documents.filter(canAddDocumentFiles) ?? []
  const editSavedDates = !!admin && canUpdateDocuments
  const [loading, setLoading] = useState(true), [loadError, setLoadError] = useState(''), [attempt, setAttempt] = useState(0)
  const [enteredEmail, setEmail] = useState(''), [selections, setSelections] = useState<Record<string, CandidateDocumentSelection>>({})
  const email = admin ? admin.request.candidateEmail ?? '' : enteredEmail
  const [dateOfBirth, setDateOfBirth] = useState('')
  const [offerValues, setOfferValues] = useState<PublicFormValue[]>([])
  const [offerFiles, setOfferFiles] = useState<PublicUploadedFile[]>([])
  const [decision, setDecision] = useState<'Rejected' | 'Negotiation'>()
  const [remarks, setRemarks] = useState('')
  const [decisionMessage, setDecisionMessage] = useState('')
  const [error, setError] = useState(''), [submitting, setSubmitting] = useState(false), [completed, setCompleted] = useState<CandidateDocumentSubmission | null>(null)
  const saving = useRef(false), generation = useRef(0)
  const feedback = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (isPreview) return
    const previous = document.title
    document.title = offer && !admin ? 'Review your offer | GA Digital' : 'Submit documents | GA Digital'
    return () => { document.title = previous }
  }, [isPreview, offer, admin])
  useEffect(() => {
    if (isPreview || admin) return
    const current = ++generation.current, controller = new AbortController()
    saving.current = false; setSubmitting(false)
    setLoading(true); setLoadError(''); setContext(null); setCompleted(null); setEmail(''); setDateOfBirth(''); setSelections({}); setError(''); setDecisionMessage('')
    if (!token) { setContext({ status: 'Unavailable', message: '', documents: [] }); setLoading(false); return }
    void getCandidateDocumentRequest(token, controller.signal, joiningHeaders).then(async response => {
      if (current !== generation.current) return
      if (joiningHeaders && response.status === 401) { onJoiningSessionEnded?.(); return }
      if (!joiningHeaders && response.status === 401 && onJoiningRequired) {
        try {
          const hash = await joiningDigest(token)
          if (current === generation.current) onJoiningRequired(hash)
        } catch {
          if (current !== generation.current) return
          setLoadError('Could not verify this link. Please try again.')
          setLoading(false)
        }
        return
      }
      if (!joiningHeaders && !onJoiningRequired && token.startsWith('offer-') && (response.status === 401 || response.status === 404 || response.data?.status === 'Unavailable')) {
        try { await redirectToJoiningDocuments(token); return }
        catch { if (current !== generation.current) return }
      }
      if (response.ok && response.data && ['Open', 'Completed', 'Expired', 'Unavailable'].includes(response.data.status)) {
        setContext({ ...response.data, documents: Array.isArray(response.data.documents) ? response.data.documents : [] })
        setEmail(response.data.candidateEmail || '')
        setOfferValues(response.data.offerReview?.existingValues ?? [])
        setOfferFiles(response.data.offerReview?.uploadedFiles ?? [])
      }
      else if ([404, 410].includes(response.status)) setContext({ status: response.status === 410 ? 'Expired' : 'Unavailable', message: '', documents: [] })
      else setLoadError(response.error || 'We could not load this link. Please try again.')
      setLoading(false)
    })
    return () => { generation.current++; controller.abort() }
  }, [token, attempt, isPreview, joiningHeaders, onJoiningSessionEnded, onJoiningRequired, admin])
  useEffect(() => {
    if (!token || admin || isPreview || loading || completed || !loadedContext ||
        (loadedContext.status !== 'Open' && !canAccept)) return
    const controller = new AbortController()
    let checking = false
    const refreshRules = async () => {
      if (document.hidden || saving.current || checking) return
      checking = true
      try {
        const response = await getCandidateDocumentRequest(token, controller.signal, joiningHeaders)
        if (controller.signal.aborted || saving.current) return
        if (response.status === 401) { onJoiningSessionEnded?.(); return }
        const next = response.data
        if (!response.ok || !next || !Array.isArray(next.documents)) return
        if (next.offerReview?.offer?.id !== loadedContext.offerReview?.offer?.id) return
        if (next.status !== loadedContext.status || next.offerReview?.status !== loadedContext.offerReview?.status ||
            JSON.stringify(next.documents) !== JSON.stringify(loadedContext.documents)) {
          setContext(next)
          setError('')
        }
      } finally { checking = false }
    }
    const timer = window.setInterval(refreshRules, 30000)
    window.addEventListener('focus', refreshRules)
    document.addEventListener('visibilitychange', refreshRules)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshRules)
      document.removeEventListener('visibilitychange', refreshRules)
    }
  }, [token, admin, isPreview, loading, completed, loadedContext, canAccept, joiningHeaders, onJoiningSessionEnded])
  const showError = (message: string) => {
    setError(message)
    // Keep the same field error visible when the user tries to submit again.
    requestAnimationFrame(() => feedback.current?.scrollIntoView({ block: 'start' }))
  }

  const setSelection = (id: string, patch: Partial<CandidateDocumentSelection>) => {
    if (saving.current) return
    setSelections(current => ({ ...current, [id]: { ...(current[id] || emptyDocumentSelection()), ...patch } })); setError('')
  }
  const pickFiles = (document: CandidateDocumentRequirement, files: File[]) => {
    if (saving.current) return
    const problem = validateDocumentFiles(document, files)
    if (problem) { showError(problem); return }
    setSelection(document.id, { files })
  }
  const submit = async () => {
    if (isPreview || !context || context.status !== 'Open' && !canUpdateDocuments || saving.current || completed) return
    // A live rule change can remove an upload slot while the tab holds a local file.
    const currentSelections = { ...selections }
    for (const doc of context.documents) {
      const selection = currentSelections[doc.id]
      if (selection?.files.length && !canAddDocumentFiles(doc))
        currentSelections[doc.id] = { ...selection, files: [] }
    }
    const problem = validateCandidateDocuments(context.documents, email, currentSelections, canAccept || storedDocuments, editSavedDates)
    if (problem) { showError(problem); return }
    if (canAccept && review.form) {
      const offerFormError = validateDynamicForm(review.form, offerValues, offerFiles)
      if (offerFormError) { showError(offerFormError); return }
    }
    saving.current = true; setSubmitting(true); setError('')
    const current = generation.current
    try {
      const documents = candidateDocumentMetadata(context.documents, currentSelections, editSavedDates)
      const files = Object.fromEntries(uploadDocuments.map(document => [document.id, currentSelections[document.id]?.files || []]))
      const response = admin
        ? await admin.submit(candidateDocumentForm(email, documents, files, dateOfBirth))
        : await submitCandidateDocuments(token, email, documents, files, dateOfBirth, canAccept, offerValues, joiningHeaders)
      if (current !== generation.current) return
      if (!admin && joiningHeaders && response.status === 401) { onJoiningSessionEnded?.(); return }
      if (response.ok && response.data?.status === 'Completed') { setCompleted(response.data); setSelections({}); return }
      // If another tab completed while this page was open, reflect the permanent
      // state instead of offering another upload after the server rejected it.
      if (!admin && ([409, 410].includes(response.status) || canAccept && response.status === 400)) {
        const refreshed = await getCandidateDocumentRequest(token, undefined, joiningHeaders)
        if (current !== generation.current) return
        if (refreshed.ok && refreshed.data?.status === 'Completed' && (!canAccept || refreshed.data.offerReview?.offer?.status === 'Accepted')) { setContext(refreshed.data); setSelections({}); return }
      }
      showError(response.error || 'Your documents were not submitted. Please try again.')
    } catch (reason) {
      if (!admin) throw reason
      if (current === generation.current) showError('Could not submit the documents. Check your session and try again.')
    } finally { if (current === generation.current) { saving.current = false; setSubmitting(false) } }
  }

  const respond = async () => {
    if (!decision || !canAccept || isPreview || saving.current) return
    saving.current = true; setSubmitting(true); setError('')
    const current = generation.current
    try {
      const response = joiningHeaders ? await joiningRequest('/api/public/recruitment/actions/joining',
        { method: 'POST', body: JSON.stringify({ values: offerValues, decision, remarks }) }, joiningHeaders)
        : await completePublicCandidateAction(token, offerValues, decision, remarks)
      if (current !== generation.current) return
      if (joiningHeaders && response.status === 401) { onJoiningSessionEnded?.(); return }
      if (response.ok) setDecisionMessage(decision === 'Rejected' ? 'Offer declined' : 'Discussion requested')
      else showError(response.error || 'Your response could not be submitted. Please try again.')
      setDecision(undefined)
    } finally { if (current === generation.current) { saving.current = false; setSubmitting(false) } }
  }

  const loadOfferOptions = async (fieldId: number, search: string) => {
    if (!joiningHeaders) return loadPublicCandidateActionOptions(token, fieldId, search)
    const query = new URLSearchParams({ search })
    const response = await joiningRequest<DynamicLookupOption[]>(`/api/public/recruitment/actions/joining/fields/${fieldId}/options?${query}`,
      { method: 'GET' }, joiningHeaders)
    if (response.status === 401) onJoiningSessionEnded?.()
    return response.data ?? []
  }

  const uploadOfferFile = async (fieldId: number, file: File, metadata: PublicUploadMetadata, onProgress: (percent: number) => void) => {
    if (!joiningHeaders) return uploadPublicCandidateActionFile(token, fieldId, file, metadata, onProgress)
    const body = new FormData()
    body.append('file', file)
    if (metadata.documentNumber.trim()) body.append('documentNumber', metadata.documentNumber.trim())
    if (metadata.issueDate) body.append('issueDate', metadata.issueDate)
    if (metadata.expiryDate) body.append('expiryDate', metadata.expiryDate)
    const response = await joiningRequest<PublicUploadedFile>(`/api/public/recruitment/actions/joining/files/${fieldId}`, { method: 'POST', body }, joiningHeaders)
    if (response.status === 401) onJoiningSessionEnded?.()
    if (response.ok) onProgress(100)
    return response
  }

  const renderUpload = (doc: CandidateDocumentRequirement) => {
    const selected = selections[doc.id] || emptyDocumentSelection()
    const alreadySaved = doc.submittedFiles?.length ?? 0
    const maximum = doc.maximumFileCount - alreadySaved
    const remaining = Math.max(0, missingDocumentFiles(doc) - selected.files.length)
    return <>
      <FileDropZone title={alreadySaved ? 'Add missing files' : maximum > 1 ? 'Choose files' : 'Choose file'}
        hint={alreadySaved && remaining > 0 ? `${remaining} more file${remaining === 1 ? '' : 's'} required` :
          `${doc.allowedExtensions.join(', ')}${doc.maximumFileSizeBytes > 0 ? ` · Up to ${documentSizeLabel(doc.maximumFileSizeBytes)} per file` : ''}${maximum > 1 ? ` · Up to ${maximum} files` : ''}`}
        accept={documentAccept(doc)} disabled={isPreview || submitting}
        fileName={selected.files.length ? `${selected.files.length} file${selected.files.length === 1 ? '' : 's'} selected` : ''}
        onFile={file => pickFiles(doc, [file])} onFiles={maximum > 1 ? files => pickFiles(doc, files) : undefined} />
      {!!selected.files.length && <ul className="candidate-document-files">{selected.files.map((file, index) =>
        <li key={`${file.name}:${index}`}><span>{file.name}<small>{documentSizeLabel(file.size)}</small></span>
          <Button type="text" icon={<DeleteOutlined />} aria-label={`Remove ${file.name}`} disabled={submitting}
            onClick={() => setSelection(doc.id, { files: selected.files.filter((_, i) => i !== index) })} />
        </li>)}</ul>}
    </>
  }

  const accepted = completed?.offerAccepted || offer?.status === 'Accepted'
  const acceptedOn = offerDateTime(completed?.acceptedAtUtc || context?.acceptedAtUtc)
  const showReceipt = !!completed || accepted || documentsSubmitted && !canUpdateDocuments && !storedDocuments
  const Container = isPreview ? 'div' : 'main'
  return <Container className={`candidate-documents-page${isPreview ? ' is-preview' : ''}`}>
    {!isPreview && <meta name="referrer" content="no-referrer" />}
    <div className="candidate-documents-shell">
      <header className="candidate-documents-brand"><FileTextOutlined aria-hidden="true" /><span>{publicRecruitmentEmployer}</span></header>
      {loading && !isPreview && !admin ? <Card><Skeleton active paragraph={{ rows: 6 }} /></Card> : loadError ? <Card><Result status="warning" title="We could not load this link" subTitle={loadError} extra={<Button onClick={() => setAttempt(value => value + 1)}>Try again</Button>} /></Card>
        : decisionMessage || offer?.status === 'Rejected' || offer?.status === 'Negotiation' ? <Card><Result status="info" title={decisionMessage || (offer?.status === 'Rejected' ? 'Offer declined' : 'Discussion requested')} /></Card>
        : showReceipt ? <Card><Result status="success" title={accepted ? 'Offer accepted' : 'Documents submitted'}
            subTitle={accepted ? (acceptedOn ? `Accepted on ${acceptedOn}` : 'Offer acceptance recorded.') : admin ? 'The candidate’s documents have been submitted to HR.' : 'Your documents have been submitted to HR.'} />
          {offer && <CandidateOfferReview offer={offer} preview={isPreview} joiningHeaders={joiningHeaders} readPdf={admin?.readPdf} />}</Card>
        : !context || context.status === 'Unavailable' || review?.status === 'Superseded' || context.status !== 'Open' && !canUpdateDocuments && !storedDocuments ? <Card><Result status="warning" title={context?.status === 'Expired' ? 'Link expired' : 'Link unavailable'} subTitle="Please contact the HR team for help with your document request." /></Card>
        : <Card className="candidate-documents-card">
          <div className="candidate-documents-feedback" ref={feedback}>{error && <Alert type="error" showIcon message={error} />}</div>
          {admin?.saved && !error && !Object.keys(selections).length && <Alert type="success" showIcon message="Document details saved. The candidate can now review and accept the offer." />}
          <div className="candidate-documents-heading"><h1>{issuedOffer ? 'Offer letter and joining documents' : admin ? 'Review offer' : offer ? 'Review your offer' : 'Submit your documents'}</h1>
            <p>{storedDocuments && admin ? 'The uploaded files are saved. Fill in any missing details or add the requested files. The candidate accepts the offer separately.'
              : storedDocuments && uploadDocuments.length ? 'Previously uploaded files are saved. Review the additional documents below.'
              : storedDocuments ? 'Your files are saved. Check the document details below before accepting your offer.'
              : admin ? 'You can upload the joining documents here. The candidate accepts the offer after signing in with their email code.'
              : issuedOffer ? 'Review your offer letter and upload the requested documents. Use the button at the end to submit and accept.'
              : offer ? 'Review the offer details and submit your joining documents to accept.'
              : 'Enter the email address that received your offer letter and upload the documents listed below.'}</p></div>
          {offer && <CandidateOfferReview offer={offer} preview={isPreview} joiningHeaders={joiningHeaders} readPdf={admin?.readPdf} />}
          <Form layout="vertical" noValidate requiredMark="optional" onFinish={() => void submit()}>
            {(context.candidateName || review?.candidateName) && <p><strong>{context.candidateName || review?.candidateName}</strong>{(context.positionTitle || review?.positionTitle) && <> · {context.positionTitle || review?.positionTitle}</>}</p>}
            <Form.Item label="Email address" required><Input aria-label="Email address" aria-required type="email" autoComplete="email" maxLength={254}
              value={preview?.candidateEmail ?? email} disabled={submitting} readOnly={!!admin || isPreview || Boolean(context.candidateEmail)} onChange={event => { setEmail(event.target.value); setError('') }}
              placeholder="Email used for your offer letter" /></Form.Item>
            {canAccept && review.form && <RecruitmentDynamicForm disabled={submitting || isPreview} form={review.form} values={offerValues} files={offerFiles}
              onChange={next => { setOfferValues(next); setError('') }} onLoadOptions={(field, search) => loadOfferOptions(field.id, search)}
              onUpload={async (field, file, metadata, onProgress) => {
                if (isPreview) return { ok: false, error: 'Preview only' }
                const response = await uploadOfferFile(field.id, file, metadata, onProgress)
                if (response.ok && response.data) setOfferFiles(current => [...current, response.data!])
                return { ok: response.ok, error: response.error }
              }} />}
            {!documentsSubmitted && context.collectDateOfBirth && <Form.Item label="Date of Birth"><Input aria-label="Date of Birth" type="date"
              value={dateOfBirth} disabled={submitting} readOnly={isPreview} onChange={event => setDateOfBirth(event.target.value)} /></Form.Item>}
            {pendingUploads.length > 0 && <fieldset disabled={submitting || isPreview || (documentsSubmitted && !canUpdateDocuments)} className="candidate-documents-fields">
              {pendingUploads.map(doc =>
                <section key={doc.id} className="candidate-document-item" aria-label={doc.label}>
                  <CandidateDocumentTitle doc={doc} />
                  {renderUpload(doc)}
                  <CandidateDocumentFields doc={doc} selection={selections[doc.id]} onChange={setSelection} />
                </section>)}
            </fieldset>}
            {storedDocuments && <SubmittedJoiningDocuments documents={context.documents.filter(doc => doc.submittedFiles?.length)} selections={selections}
              onChange={setSelection} disabled={submitting} readOnly={!canUpdateDocuments || isPreview}
              upload={renderUpload} editSavedDates={editSavedDates}
              read={admin?.readFile ?? ((id, signal) => readSubmittedDocument(id, joiningHeaders!, signal, onJoiningSessionEnded))} />}
            {!canAccept && !documentsSubmitted && !context.documents.length && <Alert showIcon type="info" message="No documents are requested." />}
            {(!documentsSubmitted || canUpdateDocuments) && <footer className="candidate-documents-submit">
              {canAccept && !issuedOffer && <div className="candidate-documents-secondary-actions">
                <Button type="link" disabled={isPreview || submitting} onClick={() => { setRemarks(''); setDecision('Negotiation') }}>Request discussion</Button>
                <Button type="link" disabled={isPreview || submitting} onClick={() => { setRemarks(''); setDecision('Rejected') }}>Decline offer</Button>
              </div>}
              <Button type="primary" size="large" htmlType="submit" loading={submitting} disabled={isPreview || !canAccept && !context.documents.length || submitting}>
                {canAccept ? uploadDocuments.length ? 'Submit documents and accept offer' : 'Accept offer' : 'Submit documents'}
              </Button>
            </footer>}
          </Form>
        </Card>}
      {!admin && !joiningHeaders && <p className="candidate-documents-private">This is your personal link. Do not forward it.</p>}
    </div>
    {canAccept && <Modal open={Boolean(decision)} title={decision === 'Rejected' ? 'Decline offer' : 'Request discussion'} okText="Submit response" confirmLoading={submitting}
      onCancel={() => { if (!submitting) setDecision(undefined) }} onOk={() => void respond()}>
      <Input.TextArea aria-label="Remarks" placeholder="Remarks (optional)" maxLength={1000} value={remarks} onChange={event => setRemarks(event.target.value)} />
    </Modal>}
  </Container>
}
