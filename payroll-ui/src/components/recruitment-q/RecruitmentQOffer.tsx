import { CheckCircleOutlined, DownOutlined, EditOutlined, FileTextOutlined, LoadingOutlined, MailOutlined, PlusOutlined, ReloadOutlined, RightOutlined, SendOutlined } from '@ant-design/icons'
import { Alert, Button, DatePicker, Dropdown, Empty, Form, Input, InputNumber, Modal, Pagination, Segmented, Select, Space, Spin, Tag, type MenuProps } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useOfferDocumentFields } from '../../hooks/useOfferDocumentFields'
import { useOfferDocumentRequests } from '../../hooks/useOfferDocumentRequests'
import { useRecruitmentApplicationsPage } from '../../hooks/useRecruitmentApplicationsPage'
import { useRecruitmentMailComposer } from '../../hooks/useRecruitmentMailComposer'
import { getJsonResult } from '../../services/apiClient'
import { getEntityAttachmentsResult, openAttachmentWithTicket } from '../../services/attachmentService'
import { getDocumentRoster, type DocumentRosterRow } from '../../services/recruitmentDocumentService'
import { getRecruitmentJoiningCandidates, type RecruitmentJoiningCandidate } from '../../services/recruitmentJoiningService'
import { getRecruitmentOpenPositionDetail } from '../../services/recruitmentService'
import { generateOfferLetter, getApplicationsPage, getOfferReleaseIntent, saveQuickOffer, sendFinalOffer, updateOfferStatus, type OfferReleaseIntent } from '../../services/recruitmentTalentService'
import type { EntityAttachment, RecruitmentOffer, RecruitmentOpenPosition } from '../../types/payroll'
import { allRecruitmentOffers, issuedOfferPdfPath, type OfferListRecord } from '../../utils/recruitmentOfferLists'
import { wasRosterOfferSent } from '../../utils/recruitmentRosterMail'
import { offerDateTime, offerMilestone } from '../../utils/offerAcceptance'
import { hasRecruitmentPermission } from '../../utils/requisitionAccess'
import { useAuthSession } from '../AuthGate'
import { toast } from '../ToastProvider'
import FinalOfferActions from '../FinalOfferActions'
import OfferDocumentRequestFields from '../OfferDocumentRequestFields'
import OfferLetterPreview, { NativeOfferPreview, RosterOfferPreview } from '../OfferLetterPreview'
import RecruitmentOfferDeleteAction from '../RecruitmentOfferDeleteAction'
import RecruitmentOfferEmailStatus, { offerEmailState } from '../RecruitmentOfferEmailStatus'
import RecruitmentOfferMail from '../RecruitmentOfferMail'
import RecruitmentMailConversation from '../RecruitmentMailConversation'
import { RecruitmentRosterOfferEditor } from '../RecruitmentDocumentRoster'
import { approvedCtcColumn } from '../RecruitmentOfferCtc'
import RecruitmentMailComposerFields from '../RecruitmentMailComposerFields'
import RecruitmentQFilterLabel, { recruitmentQFilterOptions } from './RecruitmentQFilterLabel'
import type { RecruitmentQApplication } from './RecruitmentQPeople'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQOfferWorkbook from './RecruitmentQOfferWorkbook'
import OfferDocumentInputs from './OfferDocumentInputs'
import RecruitmentQBulkOffers from './RecruitmentQBulkOffers'
import RecruitmentQDocumentSettings from './RecruitmentQDocumentSettings'
import RecruitmentQOfferTemplate, { draftNeedsOfferTemplate, type OfferTemplateMapping } from './RecruitmentQOfferTemplate'
import RecruitmentQEditField, { RecruitmentQEditIssues, type RecruitmentQEditIssue } from './RecruitmentQEditField'
import RecruitmentQProgressWater from './RecruitmentQProgressWater'
import './RecruitmentQOffer.css'

const RecruitmentQCandidateEdit = lazy(() => import('./RecruitmentQCandidateEdit'))

type EditorCallbacks = {
  onClose: () => void
  onChanged: () => void
  onPendingChange: (state: { dirty: boolean; busy: boolean }) => void
}

const offerPay = approvedCtcColumn<OfferListRecord>(row => row.status, true)

const successStatuses = new Set(['Approved', 'Released', 'Accepted'])
const waitingStatuses = new Set(['Pending Candidate', 'Pending Approval', 'Negotiation'])
const closedStatuses = new Set(['Rejected', 'Withdrawn', 'Expired'])
const offeredStatuses = new Set(['Pending Candidate', 'Released', 'Negotiation'])
const failedDeliveryStates = new Set(['Bounced', 'Delivery issue', 'Send failed', 'Failed'])
const mailingStates = new Set(['Sent', 'Queued', 'Resend queued', 'Check delivery', ...failedDeliveryStates])
const invalidRecipientStates = new Set(['Email missing', 'Invalid email'])
const money = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })
const quiet = { loader: false, toast: false } as const
const visibleOfferLabel = (row: OfferListRecord, joining?: RecruitmentJoiningCandidate) =>
  row.sourceType === 'Roster' && row.status === 'Released' && !joining ? 'Released' : offerMilestone(row.status, joining)?.label ?? row.status
const offerDeliveryMessage = (row: OfferListRecord) => row.rosterOffer?.offerMailMessage || row.finalOfferMailMessage || row.offerMailMessage
const hasOfferDocument = (row: OfferListRecord) => Boolean(row.offerLetterAttachmentPublicId || row.finalOfferLetterAttachmentPublicId
  || row.previousFinalOfferLetterAttachmentPublicId || row.lastSentFinalOfferDocumentPublicId || row.lastSentOfferDocumentPublicId)

function emailBucket(row: OfferListRecord) {
  const state = offerEmailState(row)
  if (state === 'Sent') return 'Sent'
  if (state === 'Queued' || state === 'Resend queued') return 'Queued'
  if (['Send failed', 'Failed', 'Bounced', 'Delivery issue'].includes(state)) return 'Failed'
  return 'Not sent'
}

function offerStatusTone(status: string) {
  if (successStatuses.has(status)) return 'success'
  if (waitingStatuses.has(status)) return 'waiting'
  if (closedStatuses.has(status)) return 'closed'
  return 'draft'
}

function offerProgress(status: string, emailState: string): {
  tone: 'aqua' | 'green' | 'red' | 'amber' | 'violet'; percent: number
} {
  if (closedStatuses.has(status)) return { tone: 'red', percent: 100 }
  if (status === 'Accepted') return { tone: 'green', percent: 100 }
  if (failedDeliveryStates.has(emailState)) return { tone: 'red', percent: 60 }
  if (status === 'Negotiation') return { tone: 'amber', percent: 80 }
  if (status === 'Pending Approval' || emailState === 'Awaiting approval') return { tone: 'amber', percent: 40 }
  if (emailState === 'Sent') return { tone: 'aqua', percent: 75 }
  if (emailState === 'Queued' || emailState === 'Resend queued' || offeredStatuses.has(status)) return { tone: 'aqua', percent: 65 }
  if (status === 'Approved') return { tone: 'aqua', percent: 55 }
  return { tone: 'violet', percent: 25 }
}

type OfferBadgeAction = { label: string; run: () => void }

function offerDate(value?: string | null) {
  if (!value || /^000[01]-/.test(value)) return undefined
  const date = dayjs(value.slice(0, 10))
  return date.isValid() ? date.format('D MMM YYYY') : undefined
}

export function RecruitmentQOfferCard({ row, joining, children, statusMenu, statusAction, deliveryAction, letterAction, editAction, deleteAction, templateChanged }: {
  row: OfferListRecord; children?: ReactNode; statusMenu?: MenuProps['items']; statusAction?: OfferBadgeAction;
  joining?: RecruitmentJoiningCandidate;
  deliveryAction?: OfferBadgeAction; letterAction?: OfferBadgeAction; editAction?: OfferBadgeAction & { busy?: boolean; disabled?: boolean };
  deleteAction?: ReactNode;
  templateChanged?: boolean;
}) {
  const joiningDate = offerDate(row.proposedJoiningDate)
  const expires = offerDate(row.expiryDate)
  const roster = row.rosterOffer
  const released = Boolean(roster?.releasedAt || row.sourceType === 'Roster' && !roster)
  const letterReady = !templateChanged && hasOfferDocument(row)
  const finalLetter = Boolean(row.finalOfferLetterAttachmentPublicId || row.lastSentFinalOfferDocumentPublicId)
  const emailState = offerEmailState(row)
  const emailSent = offerDate(roster?.offerMailSentAtUtc)
  const milestone = offerMilestone(row.status, joining)
  const progress = milestone ?? offerProgress(row.status, emailState)
  const statusLabel = visibleOfferLabel(row, joining)
  const statusClass = `recruitment-q-offer-status is-${milestone?.tone ?? offerStatusTone(row.status)}`
  const letterLabel = finalLetter ? 'Final letter ready' : released ? 'Released' : templateChanged ? 'Template changed' : letterReady ? 'Letter ready' : 'Letter pending'
  const employeeCode = joining?.employeeCode || roster?.employeeCode
  const linked = Boolean(joining?.employeeId || roster?.employeeId || employeeCode)
  const joiningStatus = linked ? 'Employee linked' : joining?.importStatus === 'Ready' ? 'Ready to import'
    : joining?.importStatus === 'Review' && joining.acceptanceRecorded ? 'Joining needs review' : undefined
  const finalStatus = row.finalApprovalStatus && row.finalApprovalStatus !== 'Not requested' ? row.finalApprovalStatus : undefined
  const showDetails = Boolean(row.offerTemplateName || row.approvedBudgetAmount > 0 || row.stageOfferConfigurationId || row.approvalPolicy || roster?.documentIssues?.length || row.finalOfferMailState && row.offerMailState)
  return <article className="recruitment-q-glass recruitment-q-rise recruitment-q-offer-card recruitment-q-water-card" data-offer-tone={progress.tone}>
    <RecruitmentQProgressWater {...progress} direction="vertical" status={statusLabel} />
    <header className="recruitment-q-offer-card-heading">
      <div>
        <span className="recruitment-q-offer-reference">{row.sourceType === 'Roster' ? 'Employee list' : 'Pipeline offer'} · {row.offerNumber}</span>
        <h3>{row.candidateName}</h3>
        <p>{row.positionTitle}</p>
      </div>
      <div className="recruitment-q-offer-card-badges">
        {row.status && (statusMenu?.length
          ? <Dropdown trigger={['click']} menu={{ items: statusMenu }}>
            <button type="button" className={`${statusClass} recruitment-q-offer-badge-action`} aria-label={`${statusLabel}: offer actions for ${row.candidateName}`} aria-haspopup="menu">
              {statusLabel}<DownOutlined aria-hidden="true" />
            </button>
          </Dropdown>
          : statusAction ? <button type="button" className={`${statusClass} recruitment-q-offer-badge-action`} aria-label={`${statusLabel}: ${statusAction.label}`} onClick={statusAction.run}>
            {statusLabel}<RightOutlined aria-hidden="true" />
          </button> : <span className={statusClass}>{statusLabel}</span>)}
        {editAction && <button type="button" className="recruitment-q-offer-status recruitment-q-offer-badge-action recruitment-q-record-edit"
          aria-label={`${editAction.label}: ${row.candidateName}`} disabled={editAction.busy || editAction.disabled} onClick={editAction.run}>
          {editAction.busy ? <LoadingOutlined aria-hidden="true" /> : <EditOutlined aria-hidden="true" />} Edit
        </button>}
        {deleteAction}
      </div>
    </header>
    <dl className="recruitment-q-offer-facts recruitment-q-offer-terms">
      <div><dt>{row.releasedOfferPay?.monthly ? 'Monthly remuneration' : 'Annual CTC'}</dt><dd>{offerPay.render?.(row)}</dd></div>
      <div><dt>Proposed start</dt><dd>{joiningDate || 'Not set'}</dd></div>
      {expires && <div><dt>Respond by</dt><dd>{expires}</dd></div>}
    </dl>
    <dl className="recruitment-q-offer-facts recruitment-q-offer-lifecycle">
      <div><dt><FileTextOutlined aria-hidden="true" /> Letter</dt><dd>{letterAction
        ? <button type="button" className={`recruitment-q-offer-status recruitment-q-offer-badge-action ${released || letterReady ? 'is-success' : 'is-waiting'}`}
          aria-label={`${letterLabel}: ${letterAction.label}`} onClick={letterAction.run}>{letterLabel}<RightOutlined aria-hidden="true" /></button>
        : <span className={`recruitment-q-offer-status ${released || letterReady ? 'is-success' : 'is-waiting'}`}>{letterLabel}</span>}</dd></div>
      <div><dt>{row.finalOfferMailState ? 'Final email' : 'Offer email'}</dt><dd>
        <RecruitmentOfferEmailStatus state={emailState} onAction={deliveryAction?.run} actionLabel={deliveryAction?.label} />
      </dd></div>
      {milestone?.time && <div><dt>{milestone.tone === 'green' ? 'Accepted on' : 'Submitted on'}</dt>
        <dd><time dateTime={milestone.time}>{offerDateTime(milestone.time)}</time></dd></div>}
    </dl>
    {offerDeliveryMessage(row) && <p className="recruitment-q-offer-delivery-note" title={offerDeliveryMessage(row)}>{offerDeliveryMessage(row)}</p>}
    {(joiningStatus || finalStatus || emailSent || roster?.documentIssues?.length) ? <div className="recruitment-q-offer-secondary">
      {joiningStatus && <span title={joining?.issue}><CheckCircleOutlined aria-hidden="true" /> {joiningStatus}{employeeCode && ` · ${employeeCode}`}</span>}
      {finalStatus && <span>Final approval · {finalStatus}</span>}
      {emailSent && <span>Last emailed · {emailSent}</span>}
      {!!roster?.documentIssues?.length && <span>Letter fields incomplete · {roster.documentIssues.length}</span>}
    </div> : null}
    {showDetails && <details className="recruitment-q-offer-details">
      <summary>Offer details</summary>
      <dl className="recruitment-q-offer-facts">
        {row.offerTemplateName && <div><dt>Template</dt><dd>{row.offerTemplateName}</dd></div>}
        {row.approvedBudgetAmount > 0 && <div><dt>Approved budget</dt><dd>{row.currency} {money.format(row.approvedBudgetAmount)}</dd></div>}
        {row.stageOfferConfigurationId && <div><dt>Budget variance</dt><dd><Tag color={row.varianceExceeded ? 'red' : 'green'}>{row.variancePercent.toFixed(2)}%</Tag></dd></div>}
        {row.approvalPolicy && <div><dt>Approval policy</dt><dd>{row.approvalPolicy}</dd></div>}
        {row.finalOfferMailState && row.offerMailState && <div><dt>Original offer email</dt><dd>{row.offerMailState}</dd></div>}
        {!!roster?.documentIssues?.length && <div><dt>Check letter fields</dt><dd>{roster.documentIssues.join(' · ')}</dd></div>}
      </dl>
    </details>}
    {children && <div className="recruitment-q-offer-actions">{children}</div>}
  </article>
}

export function RecruitmentQOffer({ row, offer, canIssue, templateMapping, onClose, onChanged, onPendingChange, onReview }: EditorCallbacks & {
  row: RecruitmentQApplication; offer?: RecruitmentOffer; canIssue: boolean; templateMapping?: OfferTemplateMapping; onReview: (offer: RecruitmentOffer) => void
}) {
  type OfferField = 'ctc' | 'joining' | 'expiry' | 'attachment' | 'remarks'
  const fieldId = useId()
  const initialCtc = offer?.offeredCtc ?? row.expectedCtc ?? null
  const [position, setPosition] = useState<RecruitmentOpenPosition>()
  const [ctc, setCtc] = useState<number | null>(initialCtc)
  const [joining, setJoining] = useState<Dayjs | null>(offer?.proposedJoiningDate ? dayjs(offer.proposedJoiningDate) : null)
  const [expiry, setExpiry] = useState<Dayjs | null>(offer?.expiryDate ? dayjs(offer.expiryDate) : null)
  const [remarks, setRemarks] = useState(offer?.remarks ?? '')
  const [attachments, setAttachments] = useState<EntityAttachment[]>([])
  const [attachmentId, setAttachmentId] = useState(draftNeedsOfferTemplate(offer, templateMapping) ? null : offer?.offerLetterAttachmentPublicId ?? null)
  const documentFields = useOfferDocumentFields({ clientId: row.clientId, applicationId: row.id, offerId: offer?.id ?? 0, templateId: templateMapping?.templateId }, offer)
  const [letterEdited, setLetterEdited] = useState(false)
  const regenerate = documentFields.inputs.length > 0 && (letterEdited || draftNeedsOfferTemplate(offer, templateMapping))
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<OfferField | null>(expiry?.isBefore(dayjs(), 'day') ? 'expiry' : offer ? null : initialCtc ? 'joining' : 'ctc')
  const saving = useRef(false)
  const [confirm, confirmHolder] = Modal.useModal()

  useEffect(() => {
    let current = true
    void getRecruitmentOpenPositionDetail(row.positionId).then(result => {
      if (current && result?.position?.clientId === row.clientId) setPosition(result.position)
    })
    return () => { current = false }
  }, [row.clientId, row.positionId])

  useEffect(() => {
    let active = true
    void getEntityAttachmentsResult('CANDIDATE', row.candidateId).then(result => {
      if (active && result.ok) {
        setAttachments(result.data.filter(file => file.clientId === row.clientId && file.attributeCode === 'OFFER_LETTER' && file.isCurrent !== false && !file.isDeleted))
      }
    })
    return () => { active = false }
  }, [row.candidateId, row.clientId])

  useEffect(() => { onPendingChange({ dirty, busy }) }, [dirty, busy, onPendingChange])

  const currency = offer?.currency || position?.currency || 'INR'
  // A saved offer carries its effective ceiling after the server applies the policy.
  const ceiling = row.quickPassScore != null ? position?.salaryMax || offer?.approvedBudgetAmount || 0 : 0
  const ctcError = ctc == null || ctc <= 0 ? 'Enter an annual amount above zero.'
    : ceiling > 0 && ctc > ceiling ? `Use an annual CTC within the approved limit of ${currency} ${money.format(ceiling)}.` : ''
  const today = dayjs()
  const joiningError = !joining?.isValid() ? 'Select a proposed start date.' : ''
  const expiryError = expiry && !expiry.isValid() ? 'Enter a valid response deadline.'
    : expiry?.isBefore(today, 'day') ? 'Clear the past deadline or pick today or a future date.'
    : expiry && joining && !joining.isBefore(today, 'day') && expiry.isAfter(joining, 'day') ? 'Set the deadline on or before the proposed start date.' : ''
  const issues: RecruitmentQEditIssue[] = []
  if (ctcError) issues.push({ label: 'Annual CTC', message: ctcError, fix: () => setEditing('ctc') })
  if (joiningError) issues.push({ label: 'Proposed start date', message: joiningError, fix: () => setEditing('joining') })
  if (expiryError) issues.push({ label: 'Response deadline', message: expiryError, fix: () => setEditing('expiry') })
  const canSave = !issues.length && !documentFields.loading && !documentFields.error && !documentFields.invalid
  const canReview = canSave && !documentFields.incomplete
  const field = (key: OfferField) => ({ open: editing === key, disabled: busy, onOpenChange: (open: boolean) => setEditing(open ? key : null) })

  function editLetter() {
    setDirty(true)
    setLetterEdited(true)
  }

  function close() {
    if (saving.current) return
    if (dirty) confirm.confirm({ title: 'Discard unsaved offer changes?', okText: 'Discard changes', cancelText: 'Keep editing', onOk: onClose })
    else onClose()
  }

  async function save(review: boolean) {
    if (!canSave || (review && !canReview) || ctc == null || !joining || saving.current) return
    saving.current = true
    setBusy(true); setError('')
    try {
      const response = await saveQuickOffer({ id: offer?.id ?? 0, status: 'Draft', applicationId: row.id, offeredCtc: ctc, currency, remarks,
        ...documentFields.payload, offerLetterAttachmentPublicId: regenerate ? null : attachmentId,
        proposedJoiningDate: joining.format('YYYY-MM-DD'), expiryDate: expiry?.format('YYYY-MM-DD') ?? null }, { toast: 'error-only' })
      if (!response.ok || !response.data) { setError(response.error || 'The offer could not be saved.'); return }
      onChanged()
      if (response.data.documentIssues?.length || documentFields.incomplete) {
        toast.warning(documentFields.incomplete ? 'Draft saved. Complete the remaining letter details before preview or review.'
          : 'Draft saved. Check the PDF before review. ' + response.data.documentIssues?.[0])
        onClose()
      } else {
        toast.success('Offer saved.')
        if (canIssue && review) onReview(response.data)
        else onClose()
      }
    } finally { saving.current = false; setBusy(false) }
  }

  return <RecruitmentQEditorDrawer open width="min(720px, 100vw)" eyebrow={offer?.offerNumber || 'Offers'}
    title={offer ? 'Edit offer letter' : 'Make offer letter'} description={`${row.candidateName} · ${row.positionTitle || position?.positionTitle || 'Candidate offer'}`}
    onClose={close} closable={!busy} keyboard={!busy} maskClosable={false}
    footer={<div className="recruitment-q-editor-footer">
      <Button onClick={close} disabled={busy}>Cancel</Button>
      <Button type={canIssue && canReview ? 'default' : 'primary'} disabled={!canSave || busy} onClick={() => void save(false)}>Save draft</Button>
      {canIssue && <Button type="primary" disabled={!canReview} loading={busy} onClick={() => void save(true)}>Save &amp; review</Button>}
    </div>}>
    {confirmHolder}
    <Form layout="vertical" className="recruitment-q-offer-editor-form" onFinish={() => void save(false)} disabled={busy}>
      {error && <Alert type="error" showIcon message={error} />}
      <RecruitmentQEditIssues issues={issues} />
      <section className="recruitment-q-editor-section">
        <header><h3>Offer terms</h3>{position?.jobLocation && <p>Work location · {position.jobLocation}</p>}</header>
        <div className="recruitment-q-editor-grid">
          <RecruitmentQEditField {...field('ctc')} wide label="Annual CTC" value={ctc == null ? undefined : `${currency} ${money.format(ctc)}`}
            changed={ctc !== initialCtc} error={ctcError}>
            <InputNumber id={`${fieldId}-ctc`} aria-label={`Annual CTC (${currency})`} min={1} precision={2}
              value={ctc} onChange={value => { setCtc(value); editLetter() }} />
            {ceiling > 0 && <p className="recruitment-q-editor-meta">Approved limit {currency} {money.format(ceiling)}</p>}
          </RecruitmentQEditField>
          <RecruitmentQEditField {...field('joining')} label="Proposed start date" value={joining?.format('D MMM YYYY')} error={joiningError}
            changed={(joining?.format('YYYY-MM-DD') ?? '') !== (offer?.proposedJoiningDate?.slice(0, 10) ?? '')}>
            <DatePicker id={`${fieldId}-joining`} aria-label="Proposed start date" format="DD/MM/YYYY" value={joining}
              onChange={value => { setJoining(value); editLetter() }} />
          </RecruitmentQEditField>
          <RecruitmentQEditField {...field('expiry')} label="Response deadline" value={expiry?.format('D MMM YYYY')} error={expiryError}
            changed={(expiry?.format('YYYY-MM-DD') ?? '') !== (offer?.expiryDate?.slice(0, 10) ?? '')}>
            <DatePicker id={`${fieldId}-expiry`} aria-label="Response deadline" format="DD/MM/YYYY" value={expiry} disabledDate={value => value.isBefore(dayjs(), 'day')}
              onChange={value => { setExpiry(value); editLetter() }} />
            {expiry?.isBefore(today, 'day') && <Button size="small" onClick={() => { setExpiry(null); editLetter() }}>
              Reset to default deadline
            </Button>}
          </RecruitmentQEditField>
        </div>
      </section>
      <OfferDocumentInputs documentFields={documentFields} onChange={editLetter} />
      <section className="recruitment-q-editor-section">
        <header><h3>Letter and notes</h3>{!documentFields.inputs.length && <p>{documentFields.templateName || templateMapping?.templateName || offer?.offerTemplateName}</p>}</header>
        <div className="recruitment-q-editor-grid">
          {regenerate && (offer?.offerLetterAttachmentPublicId || attachmentId) && <p className="recruitment-q-editor-wide recruitment-q-editor-meta">
            The next preview will use the updated template details in place of the attached PDF.
          </p>}
          {!regenerate && (attachments.length > 0 || attachmentId) && <RecruitmentQEditField {...field('attachment')} wide label="Offer letter"
            value={attachments.find(file => file.publicId === attachmentId)?.originalFileName || (attachmentId ? 'Attached letter' : 'Pipeline template')}
            changed={attachmentId !== (offer?.offerLetterAttachmentPublicId ?? null)}>
            <Select aria-label="Offer letter" allowClear value={attachmentId || undefined}
              placeholder={<RecruitmentQFilterLabel kind="document">Generate from the pipeline template</RecruitmentQFilterLabel>}
              onChange={value => { setAttachmentId(value || null); setDirty(true) }}
              options={recruitmentQFilterOptions('document', attachments.map(file => ({ value: file.publicId, label: file.originalFileName })))} />
          </RecruitmentQEditField>}
          <RecruitmentQEditField {...field('remarks')} wide label="Offer remarks" value={remarks} changed={remarks !== (offer?.remarks ?? '')}>
            <Input.TextArea id={`${fieldId}-remarks`} aria-label="Offer remarks" value={remarks} onChange={event => { setRemarks(event.target.value); editLetter() }} autoSize={{ minRows: 2, maxRows: 4 }} />
          </RecruitmentQEditField>
        </div>
      </section>
    </Form>
  </RecruitmentQEditorDrawer>
}

export function RecruitmentQOfferRelease({ offer, finalSigned = false, templateMapping, onClose, onChanged, onPendingChange }: EditorCallbacks & {
  offer: RecruitmentOffer; finalSigned?: boolean; templateMapping?: OfferTemplateMapping
}) {
  const [prepared, setPrepared] = useState<RecruitmentOffer | null>(null)
  const [intent, setIntent] = useState<OfferReleaseIntent | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [manual, setManual] = useState(false)
  const sending = useRef(false)
  const requestId = useState(() => crypto.randomUUID())[0]
  const needsDelivery = Boolean(intent && !intent.requiresApproval)
  const emailMissing = needsDelivery && !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(intent?.candidateEmail?.trim() || '')
  const manualAvailable = needsDelivery && !finalSigned && ['Draft', 'Approved'].includes(offer.status)
  const useManual = manualAvailable && (manual || emailMissing)
  const sendEmail = needsDelivery && !useManual && !emailMissing
  const documents = useOfferDocumentRequests(offer.clientId, !finalSigned && Boolean(intent))
  const composer = useRecruitmentMailComposer(sendEmail ? offer.clientId : 0, `q-offer:${offer.id}:${finalSigned}`)
  const documentId = finalSigned ? prepared?.finalOfferLetterAttachmentPublicId : prepared?.offerLetterAttachmentPublicId

  useEffect(() => {
    let current = true
    setLoading(true); setError(''); setIntent(null); setPrepared(null)
    async function prepare() {
      let currentOffer = offer
      if (!finalSigned && draftNeedsOfferTemplate(offer, templateMapping)) {
        const saved = await saveQuickOffer({ id: offer.id, applicationId: offer.applicationId, status: 'Draft',
          expectedOfferTemplateId: templateMapping?.templateId,
          offeredCtc: offer.offeredCtc, proposedJoiningDate: offer.proposedJoiningDate, expiryDate: offer.expiryDate,
          currency: offer.currency, remarks: offer.remarks, offerLetterAttachmentPublicId: null })
        if (!current) return
        if (!saved.ok || !saved.data) { setError(saved.error || 'Could not update the draft to use the selected offer template.'); return }
        if (saved.data.documentIssues?.length) { setError('Edit the draft to complete the letter. ' + saved.data.documentIssues.join(' · ')); return }
        currentOffer = saved.data
      }
      if (!finalSigned && currentOffer.status === 'Draft' && templateMapping && currentOffer.offerTemplateId !== templateMapping.templateId) {
        setError('This draft uses a different template. Refresh Offers and check the template before sending.'); return
      }
      const generated = finalSigned || currentOffer.offerLetterAttachmentPublicId ? null : await generateOfferLetter(offer.id, true)
      if (!current) return
      if (generated && (!generated.ok || !generated.data?.offerLetterAttachmentPublicId)) {
        setError(generated.error || 'The offer letter is unavailable.'); return
      }
      const response = await getOfferReleaseIntent(offer.id, finalSigned)
      if (!current) return
      if (!response.ok || !response.data) { setError(response.error || 'Offer approval requirements could not be checked.'); return }
      setPrepared(generated?.data ?? currentOffer); setIntent(response.data)
    }
    void prepare().catch(() => { if (current) setError('Offer review could not be opened.') }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [offer, finalSigned, templateMapping, revision])

  useEffect(() => { onPendingChange({ dirty: Boolean(intent), busy: busy || loading }) }, [intent, busy, loading, onPendingChange])

  const sendDisabled = !documentId || !intent || (needsDelivery && !sendEmail && !useManual)
    || (!finalSigned && !documents.ready)
    || (sendEmail && (!composer.ready || composer.uploading || !!composer.validationError))
  async function send() {
    if (!intent || sendDisabled || sending.current) return
    const compose = sendEmail ? composer.capture() : null
    if (sendEmail && !compose) return
    sending.current = true
    setBusy(true); setError('')
    try {
      const response = finalSigned && documentId && compose
        ? await sendFinalOffer(offer, documentId, compose, requestId, false)
        : await updateOfferStatus(offer.id, 'Pending Candidate', offer.remarks, documents.documentRequests, compose, intent.requiresApproval, useManual ? 'Manual' : undefined)
      if (!response.ok || !response.data) { setError(response.error || 'The offer action could not be confirmed.'); return }
      onChanged(); onClose()
    } finally { sending.current = false; setBusy(false) }
  }

  return <RecruitmentQEditorDrawer open width="min(840px, 100vw)" eyebrow={offer.offerNumber || 'Offers'} description={`${offer.candidateName} · ${offer.positionTitle}`}
    title={finalSigned ? 'Email final signed offer' : intent?.requiresApproval ? 'Submit offer for approval' : 'Review offer letter'}
    onClose={() => { if (!busy) onClose() }} closable={!busy} keyboard={!busy} maskClosable={false}
    footer={<div className="recruitment-q-editor-footer">
      <Button disabled={busy} onClick={onClose}>Cancel</Button>
      <Button type="primary" icon={<SendOutlined />} loading={busy} disabled={sendDisabled} onClick={() => void send()}>{intent?.requiresApproval ? 'Submit for approval' : useManual ? 'Record manual release' : finalSigned ? 'Send final offer' : 'Send offer'}</Button>
    </div>}>
    {error && <Alert type="error" showIcon message={error} action={!intent && <Button size="small" onClick={() => setRevision(value => value + 1)}>Retry</Button>} />}
    <Spin spinning={loading}>
      <div className="recruitment-q-offer-editor-form">
      {documentId && <div className="recruitment-q-editor-section recruitment-q-offer-review-card">
        <FileTextOutlined aria-hidden="true" />
        <div><strong>{finalSigned ? 'Final signed letter' : 'Offer letter'}</strong>
          <p>{[offer.offeredCtc > 0 && `${offer.currency || 'INR'} ${money.format(offer.offeredCtc)} / year`, offerDate(offer.proposedJoiningDate)].filter(Boolean).join(' · ')}</p></div>
        <OfferLetterPreview publicId={documentId} title={`${offer.candidateName} · ${offer.offerNumber}`} downloadInPreview />
      </div>}
      {intent?.requiresApproval && <Alert type="info" showIcon message="This offer needs approval before delivery. Review the requested documents to submit it for approval." />}
      {emailMissing && <Alert type="warning" showIcon message={manualAvailable ? 'Candidate email is missing or invalid. You can record a manual release.' : 'Update the candidate’s email before sending this offer.'} />}
      {manualAvailable && !emailMissing && !busy && <Button type="link" onClick={() => setManual(value => !value)}>{useManual ? 'Switch to email' : 'Deliver manually'}</Button>}
      {useManual && <p>Manual release marks this offer as awaiting acceptance without sending an email.</p>}
      {sendEmail && intent && <section className="recruitment-q-editor-section">
        <header><h3><MailOutlined aria-hidden="true" /> Candidate email</h3></header>
        <RecruitmentMailComposerFields composer={composer} recipients={[{ id: String(offer.id), name: offer.candidateName, email: intent.candidateEmail }]}
          lockedFiles={documentId ? [{ id: documentId, name: intent.fileName || `${offer.offerNumber}.pdf`, sizeBytes: intent.fileSizeBytes, locked: true }] : []}
          onPreviewLocked={async file => { await openAttachmentWithTicket(file.id, 'Preview') }} />
      </section>}
      {!finalSigned && intent && <section className="recruitment-q-editor-section">
        <OfferDocumentRequestFields fields={documents.fields} value={documents.documentRequests} onChange={documents.setDocumentRequests} onAdd={documents.add}
          loading={documents.loading} error={documents.error} onRetry={documents.refresh} disabled={busy} />
      </section>}
      </div>
    </Spin>
  </RecruitmentQEditorDrawer>
}

const listPageSize = 18
const pageOptions = { ...quiet, timeoutMs: 30_000 }
const canReviewOffer = (row: RecruitmentOffer) => ['Draft', 'Approved', 'Pending Candidate'].includes(row.status)
  && !['Queued', 'Sent', 'Bounced'].includes(row.offerMailState ?? '')
const canSendFinal = (row: RecruitmentOffer) => row.status === 'Accepted' && row.finalApprovalStatus === 'Approved'
  && Boolean(row.finalOfferLetterAttachmentPublicId) && ['Ready to send', 'Send failed', 'Bounced'].includes(row.finalOfferMailState ?? '')

type OfferStatusAction = { row: RecruitmentOffer; status: 'Accepted' | 'Rejected' | 'Withdrawn' | 'Negotiation' }
const actionLabels: Record<OfferStatusAction['status'], string> = {
  Accepted: 'Record acceptance', Rejected: 'Record rejection', Withdrawn: 'Withdraw offer', Negotiation: 'Start negotiation',
}

// The toolbar configures the Quick Hiring stage. Other pipeline versions resolve their own template in the API.
function offerMapping(offer: RecruitmentOffer | undefined, mapping?: OfferTemplateMapping) {
  return offer && mapping && offer.clientId === mapping.clientId && offer.stageOfferConfigurationId === mapping.stageConfigurationId
    ? mapping : undefined
}

function selectedTemplatePreview(row: OfferListRecord, mapping?: OfferTemplateMapping) {
  if (!mapping || mapping.clientId !== row.clientId) return
  if (row.nativeOffer?.status === 'Draft' && row.nativeOffer.stageOfferConfigurationId && !offerMapping(row.nativeOffer, mapping)) return
  if (row.rosterOffer && !mapping.layout) return
  const path = row.rosterOffer ? 'document-roster/rows' : 'quick/offers'
  return `/api/recruitment/${path}/${row.sourceId}/preview-pdf?clientId=${row.clientId}&templateId=${mapping.templateId}` as const
}

function OfferBadgeDetails({ row, joining, kind, canIssue, templateMapping, onClose, onOpenTasks, onChanged, onCompleteDetails }: {
  row: OfferListRecord; kind: 'Status' | 'Delivery' | 'Letter'; canIssue: boolean;
  templateMapping?: OfferTemplateMapping
  joining?: RecruitmentJoiningCandidate;
  onClose: () => void; onOpenTasks?: () => void; onChanged: () => void
  onCompleteDetails?: () => void
}) {
  const native = row.nativeOffer
  const roster = row.rosterOffer
  const issuedPath = native ? issuedOfferPdfPath(native) : canIssue && roster ? issuedOfferPdfPath(roster) : undefined
  const pdf = hasOfferDocument(row)
  const preview = canIssue && selectedTemplatePreview(row, templateMapping)
  const emailState = offerEmailState(row)
  const pendingApproval = row.status === 'Pending Approval' || native?.finalApprovalStatus === 'Pending'
  return <RecruitmentQEditorDrawer open title={`Offer ${kind.toLowerCase()}`} eyebrow={row.offerNumber} description={`${row.candidateName} · ${row.positionTitle}`}
    width={kind === 'Letter' && (issuedPath || pdf || preview) ? 'min(920px, 100vw)' : 'min(600px, 100vw)'} onClose={onClose}
    footer={<div className="recruitment-q-editor-footer">
      {pendingApproval && onOpenTasks && <Button onClick={onOpenTasks}>View My Tasks</Button>}
      <Button type="primary" onClick={onClose}>Close</Button>
    </div>}>
    {pendingApproval && <Alert type="info" showIcon message="Approval pending" description="Assigned approvers can review this offer in My Tasks." />}
    <section className="recruitment-q-editor-section">
      <dl className="recruitment-q-offer-facts">
        <div><dt>Offer status</dt><dd>{visibleOfferLabel(row, joining)}</dd></div>
        <div><dt>Delivery status</dt><dd>{emailState}</dd></div>
      </dl>
      {offerDeliveryMessage(row) && <p>{offerDeliveryMessage(row)}</p>}
    </section>
    {kind === 'Letter' && <div className="recruitment-q-offer-badge-letter">
      {issuedPath ? <OfferLetterPreview issuedPath={issuedPath} title={`${row.candidateName} · ${row.offerNumber}`} inline />
        : preview ? <><strong>Draft preview · {templateMapping?.templateName}</strong>
        <OfferLetterPreview templatePreviewPath={preview} title={`Draft · ${row.candidateName} · ${row.offerNumber}`} inline onCompleteDetails={onCompleteDetails} /></>
        : native && pdf ? <NativeOfferPreview row={native} inline />
        : roster ? <RosterOfferPreview row={roster} canIssue={canIssue} sentOnly={wasRosterOfferSent(roster)} />
          : <span>No offer letter is linked yet.</span>}
    </div>}
    {kind !== 'Letter' && native && canIssue && native.status === 'Accepted' && <FinalOfferActions offer={native} showDocument={false} reload={async () => { onChanged(); onClose() }} />}
  </RecruitmentQEditorDrawer>
}

export function RecruitmentQOffersPage({ clientId, clientName, refreshKey, onChanged, onPendingChange, onOpenPipeline, onOpenTasks }: {
  clientId: number; clientName?: string; refreshKey: number; onChanged: () => void; onPendingChange: EditorCallbacks['onPendingChange']; onOpenPipeline?: () => void; onOpenTasks?: () => void
}) {
  const user = useAuthSession()?.user
  const canManage = hasRecruitmentPermission(user, 'recruitment.offer.manage', 'recruitment.proposal.manage')
  const canManageOffers = hasRecruitmentPermission(user, 'recruitment.offer.manage')
  const canIssue = hasRecruitmentPermission(user, 'recruitment.offer.issue')
  const canConfigureTemplate = hasRecruitmentPermission(user, 'recruitment.configuration.manage')
  const canManageRoster = hasRecruitmentPermission(user, 'recruitment.offer.manage', 'recruitment.candidate.manage')
  const canReadRoster = canIssue || canManageRoster
  const canReadJoining = hasRecruitmentPermission(user, 'recruitment.offer.issue', 'recruitment.candidate.manage', 'employees.manage')
  const canEditCandidate = Boolean(user?.permissions.some(value => ['recruitment.manage', 'settings.manage'].includes(value.toLowerCase())))
  const [offers, setOffers] = useState<RecruitmentOffer[]>([])
  const [rosters, setRosters] = useState<DocumentRosterRow[]>([])
  const [joining, setJoining] = useState<RecruitmentJoiningCandidate[]>([])
  const [nativeLoading, setNativeLoading] = useState(true)
  const [rosterLoading, setRosterLoading] = useState(canReadRoster)
  const [joiningLoading, setJoiningLoading] = useState(canReadJoining)
  const [loadError, setLoadError] = useState('')
  const [rosterError, setRosterError] = useState('')
  const [joiningError, setJoiningError] = useState('')
  const [actionError, setActionError] = useState('')
  const [reloads, setReloads] = useState({ offers: 0, roster: 0, joining: 0 })
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<string>()
  const [emailFilter, setEmailFilter] = useState('All email')
  const [page, setPage] = useState(1)
  const [picking, setPicking] = useState(false)
  const [bulkOffers, setBulkOffers] = useState(false)
  const [templateMapping, setTemplateMapping] = useState<OfferTemplateMapping>()
  const [opening, setOpening] = useState<number | null>(null)
  const [editor, setEditor] = useState<{ row: RecruitmentQApplication; offer?: RecruitmentOffer } | null>(null)
  const [recipientEdit, setRecipientEdit] = useState<RecruitmentQApplication | null>(null)
  const [release, setRelease] = useState<{ offer: RecruitmentOffer; finalSigned?: boolean } | null>(null)
  const [childState, setChildState] = useState({ dirty: false, busy: false })
  const [statusAction, setStatusAction] = useState<OfferStatusAction | null>(null)
  const [statusReason, setStatusReason] = useState('')
  const [changingStatus, setChangingStatus] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [rosterEdit, setRosterEdit] = useState<DocumentRosterRow | null>(null)
  const [rosterMail, setRosterMail] = useState<{ row: DocumentRosterRow; resend: boolean } | null>(null)
  const rosterMailIds = useMemo(() => rosterMail ? [rosterMail.row.id] : [], [rosterMail])
  const [mailbox, setMailbox] = useState<OfferListRecord | null>(null)
  const [badgeDetails, setBadgeDetails] = useState<{ row: OfferListRecord; kind: 'Status' | 'Delivery' | 'Letter'; edit?: () => void } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setNativeLoading(true); setLoadError('')
    void getJsonResult<RecruitmentOffer[]>(`/api/recruitment/offers?clientId=${clientId}`, [], {
      ...pageOptions, signal: controller.signal, timeoutMessage: 'Pipeline offers took too long to load.',
    }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setOffers(result.data.filter(row => row.clientId === clientId))
      else setLoadError(result.error || 'Could not load pipeline offers.')
    }).catch(() => { if (!controller.signal.aborted) setLoadError('Could not load pipeline offers.') })
      .finally(() => { if (!controller.signal.aborted) setNativeLoading(false) })
    return () => controller.abort()
  }, [clientId, refreshKey, reloads.offers])

  useEffect(() => {
    if (!canReadRoster) return
    const controller = new AbortController()
    setRosterLoading(true); setRosterError('')
    void getDocumentRoster(clientId, { signal: controller.signal, timeoutMessage: 'Offers from the employee list took too long to load.' }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setRosters(result.data.filter(row => row.clientId === clientId))
      else setRosterError(result.error || 'Could not load offers from employee lists.')
    }).catch(() => { if (!controller.signal.aborted) setRosterError('Could not load offers from employee lists.') })
      .finally(() => { if (!controller.signal.aborted) setRosterLoading(false) })
    return () => controller.abort()
  }, [canReadRoster, clientId, refreshKey, reloads.roster])

  useEffect(() => {
    if (!canReadJoining) return
    const controller = new AbortController()
    setJoiningLoading(true); setJoiningError('')
    let reading = false
    const refreshJoining = async (initial = false) => {
      if (reading || (!initial && document.hidden)) return
      reading = true
      try {
        const result = await getRecruitmentJoiningCandidates(clientId, false, { signal: controller.signal, timeoutMessage: 'Joining statuses took too long to load.' })
        if (controller.signal.aborted) return
        if (result.ok) {
          const rows = result.data.filter(row => row.clientId === clientId)
          setJoining(rows)
          setJoiningError('')
          const accepted = new Set(rows.filter(r => r.sourceType === 'Offer' && r.acceptanceRecorded).map(r => r.offerId))
          if (accepted.size) setOffers(current => current.map(o => o.clientId === clientId && accepted.has(o.id) && offeredStatuses.has(o.status)
            ? { ...o, status: 'Accepted' } : o))
        } else if (initial) setJoiningError(result.error || 'Could not load joining statuses.')
      } catch { if (initial && !controller.signal.aborted) setJoiningError('Could not load joining statuses.') }
      finally { reading = false; if (!controller.signal.aborted) setJoiningLoading(false) }
    }
    const update = () => void refreshJoining()
    void refreshJoining(true)
    const timer = window.setInterval(update, 30000)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [canReadJoining, clientId, refreshKey, reloads.joining])

  useEffect(() => {
    onPendingChange({ dirty: childState.dirty || Boolean(rosterEdit || rosterMail || statusReason),
      busy: childState.busy || opening != null || changingStatus || deleting })
  }, [childState, changingStatus, deleting, onPendingChange, opening, rosterEdit, rosterMail, statusReason])

  const joiningByOffer = useMemo(() => new Map((canReadJoining ? joining : []).filter(row => row.clientId === clientId)
    .map(row => [`${row.sourceType.toLowerCase()}:${row.rosterRowId || row.sourceId}`, row])), [canReadJoining, clientId, joining])
  const allRows = useMemo(() => {
    const visibleRoster = canReadRoster ? rosters : []
    const rosterJoining = visibleRoster.map(row => joiningByOffer.get(`roster:${row.id}`)).filter(row => row !== undefined)
    return allRecruitmentOffers(offers, rosterJoining, clientId, visibleRoster)
  }, [offers, rosters, clientId, canReadRoster, joiningByOffer])
  const activeOffers = useMemo(() => new Map(offers.filter(row => row.clientId === clientId && !closedStatuses.has(row.status))
    .map(row => [row.applicationId, row])), [offers, clientId])
  const searchableRows = useMemo(() => allRows.map(row => {
    const label = visibleOfferLabel(row, joiningByOffer.get(row.id))
    return { row, label, text: [row.candidateName, row.positionTitle, row.offerNumber, label, offerEmailState(row)].join(' ').toLowerCase() }
  }), [allRows, joiningByOffer])
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return searchableRows.filter(row => (!status || row.label === status) && (!term || row.text.includes(term))
      && (emailFilter === 'All email' || emailBucket(row.row) === emailFilter)).map(row => row.row)
  }, [searchableRows, search, status, emailFilter])
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / listPageSize)))
  const statuses = useMemo(() => [...new Set(searchableRows.map(row => row.label))]
    .filter(Boolean).map(value => ({ value, label: value })), [searchableRows])
  const refresh = () => setReloads(current => ({ offers: current.offers + 1, roster: current.roster + 1, joining: current.joining + 1 }))
  const retryFailed = () => setReloads(current => ({
    offers: current.offers + Number(Boolean(loadError)),
    roster: current.roster + Number(canReadRoster && Boolean(rosterError)),
    joining: current.joining + Number(canReadJoining && Boolean(joiningError)),
  }))
  const closeEditor = () => { setEditor(null); setRelease(null); setChildState({ dirty: false, busy: false }) }

  async function openApplicationEditor(offer: RecruitmentOffer, onReady: (row: RecruitmentQApplication) => void, fallback?: () => void) {
    if (opening != null) return
    setOpening(offer.id); setActionError('')
    try {
      const result = await getApplicationsPage({ clientId, applicationId: offer.applicationId, pageSize: 1, includeFacets: false })
      const row = result.data?.rows.find(item => item.clientId === clientId && item.id === offer.applicationId)
      if (result.ok && row) onReady(row)
      else { setActionError(result.error || 'This application is unavailable in your client or pipeline scope.'); fallback?.() }
    } finally { setOpening(null) }
  }

  async function changeStatus() {
    if (!statusAction || changingStatus || (statusAction.status !== 'Accepted' && !statusReason.trim())) return
    setChangingStatus(true); setActionError('')
    try {
      const result = await updateOfferStatus(statusAction.row.id, statusAction.status, statusReason.trim() || statusAction.row.remarks)
      if (!result.ok) { setActionError(result.error || 'The offer status could not be saved.'); return }
      setStatusAction(null); setStatusReason(''); onChanged()
    } finally { setChangingStatus(false) }
  }

  function offerCard(row: OfferListRecord) {
    const native = row.nativeOffer
    const roster = row.rosterOffer
    const sent = Boolean(roster && wasRosterOfferSent(roster))
    const pdf = hasOfferDocument(row)
    const preview = canIssue && selectedTemplatePreview(row, templateMapping)
    const emailState = offerEmailState(row)
    const nativeEdit = native && canManage && native.status === 'Draft' ? () => void openApplicationEditor(native, row => setEditor({ row, offer: native })) : null
    const rosterEditAction = roster && canManageRoster ? () => setRosterEdit(roster) : null
    const completeDetails = nativeEdit ?? (roster?.templateId === templateMapping?.templateId ? rosterEditAction : null) ?? undefined
    const details = (kind: 'Status' | 'Delivery' | 'Letter') => ({ label: `View ${kind.toLowerCase()} details`, run: () => setBadgeDetails({ row, kind, edit: completeDetails }) })
    const templateChanged = draftNeedsOfferTemplate(native, templateMapping)
    const review: OfferBadgeAction | null = native && canIssue && canReviewOffer(native)
      ? nativeEdit && offerMapping(native, templateMapping)?.layout && (templateChanged || !pdf)
        ? { label: 'Complete letter', run: nativeEdit }
        : { label: native.status === 'Pending Candidate' ? 'Review email' : 'Review & send', run: () => setRelease({ offer: native }) } : null
    const sendFinal: OfferBadgeAction | null = native && canIssue && canSendFinal(native)
      ? { label: 'Send final offer', run: () => setRelease({ offer: native, finalSigned: true }) } : null
    const otherLayout = templateMapping && roster && templateMapping.templateId !== roster.templateId
    const sendRoster: OfferBadgeAction | null = roster && canIssue && (sent ? roster.canResendOffer : roster.canEmailOffer)
      ? { label: otherLayout ? (sent ? 'Resend saved offer' : 'Review saved offer') : sent ? 'Resend' : 'Review & send',
        run: () => setRosterMail({ row: roster, resend: sent }) } : null
    const openMailbox = canIssue && mailingStates.has(emailState) ? { label: 'Open mailbox', run: () => setMailbox(row) } : null
    const deliveryDetails = details('Delivery')
    const correctRecipient = native && canEditCandidate && invalidRecipientStates.has(emailState)
      ? { label: 'Edit candidate email', run: () => void openApplicationEditor(native, application => {
        if (application.isInGlobalTalentPool) deliveryDetails.run()
        else setRecipientEdit(application)
      }, deliveryDetails.run) } : null
    const deliveryAction = emailState === 'Awaiting approval' ? details('Delivery')
      : rosterEditAction && (invalidRecipientStates.has(emailState) || emailState === 'Needs details') ? { label: 'Edit offer details', run: rosterEditAction }
      : correctRecipient
        || (['Sent', 'Queued', 'Resend queued'].includes(emailState) || emailState === 'Check delivery' && row.status !== 'Draft' ? openMailbox : null)
        || sendFinal || sendRoster || review || openMailbox || deliveryDetails
    const options: OfferStatusAction['status'][] = []
    if (native && offeredStatuses.has(native.status)) {
      if (canIssue) options.push('Accepted')
      if (canManageOffers) options.push('Rejected')
      if (canManage && native.status !== 'Negotiation') options.push('Negotiation')
    }
    if (native && canManageOffers && ['Draft', 'Approved', 'Pending Candidate', 'Released'].includes(native.status)) options.push('Withdrawn')
    const statusMenu: NonNullable<MenuProps['items']> = []
    if (review && !offeredStatuses.has(row.status)) statusMenu.push({ key: 'review', label: review.label, onClick: review.run })
    if (native) for (const key of options) statusMenu.push({ key, label: actionLabels[key], danger: key === 'Rejected' || key === 'Withdrawn',
      onClick: () => { setActionError(''); setStatusReason(''); setStatusAction({ row: native, status: key }) } })

    const editAction = nativeEdit ? { label: 'Edit draft', run: nativeEdit, busy: opening === native?.id, disabled: opening != null && opening !== native?.id }
      : rosterEditAction ? { label: 'Edit offer', run: rosterEditAction } : undefined
    return <RecruitmentQOfferCard key={row.id} row={row} joining={joiningByOffer.get(row.id)} statusMenu={statusMenu} statusAction={sendFinal || details('Status')} editAction={editAction}
      deleteAction={<RecruitmentOfferDeleteAction target={row} name={row.candidateName} reference={row.offerNumber}
        disabled={deleting || changingStatus || opening != null || childState.busy} onBusyChange={setDeleting}
        onDeleted={async () => {
          if (row.sourceType === 'Offer') setOffers(current => current.filter(item => item.id !== row.sourceId))
          else setRosters(current => current.filter(item => item.id !== row.sourceId))
          onChanged()
        }} />}
      templateChanged={templateChanged} deliveryAction={deliveryAction} letterAction={preview || pdf || roster ? details('Letter') : review || details('Letter')}>
      {native && !(preview && draftNeedsOfferTemplate(native, templateMapping)) && <NativeOfferPreview row={native} savedLabel={preview ? 'View saved offer' : undefined} />}
      {roster && <RosterOfferPreview row={roster} canIssue={canIssue} label={preview ? 'View saved offer' : undefined} />}
      {preview && <OfferLetterPreview templatePreviewPath={preview} title={`Draft preview · ${templateMapping?.templateName} · ${row.candidateName}`}
        label="Preview selected template" downloadLabel="Download draft" downloadInPreview onCompleteDetails={completeDetails} />}
      {review && <Button size="small" type="primary" icon={<SendOutlined />} onClick={review.run}>{review.label}</Button>}
      {sendFinal && <Button size="small" type="primary" icon={<SendOutlined />} onClick={sendFinal.run}>{sendFinal.label}</Button>}
      {native && canIssue && <FinalOfferActions offer={native} reload={async () => { onChanged() }} showDocument={false} />}
      {sendRoster && <Button size="small" type="primary" icon={<SendOutlined />} onClick={sendRoster.run}>{sendRoster.label}</Button>}
    </RecruitmentQOfferCard>
  }

  const loading = nativeLoading || canReadRoster && rosterLoading
  const syncing = loading || canReadJoining && joiningLoading
  const error = [loadError, canReadRoster ? rosterError : '', canReadJoining ? joiningError : ''].filter(Boolean).join(' ')
  return <section className="recruitment-q-view">
    <header className="recruitment-q-view-header recruitment-q-rise">
      <div><h1>Offers</h1><p>Prepare offer letters, manage approvals and follow candidate replies.</p></div>
      {(canManage || canIssue || canConfigureTemplate) && <Space wrap className="recruitment-q-offer-controls">
        {canConfigureTemplate && <RecruitmentQOfferTemplate key={clientId} clientId={clientId} refreshKey={refreshKey + reloads.offers}
          disabled={childState.busy} onMapping={setTemplateMapping} />}
        {(canManageOffers || canIssue) && <RecruitmentQDocumentSettings key={`numbers-${clientId}`} clientId={clientId} clientName={clientName} />}
        {canManage && <RecruitmentQOfferWorkbook key={`draft-excel-${clientId}`} clientId={clientId} onChanged={onChanged}
          onBusy={busy => setChildState({ dirty: false, busy })} />}
        {(canManage || canIssue) && <Button onClick={() => setBulkOffers(true)}>Bulk create offer</Button>}
        {canManage && <Button type="primary" icon={<PlusOutlined />} onClick={() => { setActionError(''); setPicking(true) }}>Create offer</Button>}
      </Space>}
    </header>
    <div className="recruitment-q-glass recruitment-q-offers-toolbar">
      <Input value={search} placeholder="Search by candidate, role or offer number" aria-label="Search offers" allowClear
        onChange={event => { setSearch(event.target.value); setPage(1) }} />
      <Select allowClear aria-label="Offer status" options={recruitmentQFilterOptions('status', statuses)} value={status}
        placeholder={<RecruitmentQFilterLabel kind="status">All statuses</RecruitmentQFilterLabel>}
        onChange={value => { setStatus(value); setPage(1) }} />
      <Button icon={<ReloadOutlined />} onClick={refresh} disabled={loading}>Refresh</Button>
    </div>
    <Segmented aria-label="Offer email status" options={['All email', 'Not sent', 'Queued', 'Sent', 'Failed']} value={emailFilter}
      onChange={value => { setEmailFilter(String(value)); setPage(1) }} />
    {error && <Alert type="warning" showIcon message={error} action={<Button size="small" onClick={retryFailed}>Retry</Button>} />}
    {actionError && !statusAction && <Alert type="error" showIcon message={actionError} />}
    {filtered.length ? <div className="recruitment-q-offers-page-list" aria-busy={syncing || deleting} inert={deleting}>
      {filtered.slice((currentPage - 1) * listPageSize, currentPage * listPageSize).map(offerCard)}
    </div> : loading ? <Spin /> : <div className="recruitment-q-offer-empty recruitment-q-glass">
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={error ? 'Offer results may be incomplete.' : search || status || emailFilter !== 'All email' ? 'No offers match these filters.' : 'No offers yet.'}>
        {canManage && !error && !search && !status && <Button type="primary" onClick={() => setPicking(true)}>Create the first offer</Button>}
      </Empty>
    </div>}
    {filtered.length > listPageSize && <Pagination size="small" current={currentPage} total={filtered.length} pageSize={listPageSize} showSizeChanger={false}
      showTotal={(total, range) => `${range[0]}–${range[1]} of ${total}`} onChange={setPage} />}

    {picking && <OfferCandidatePicker clientId={clientId} activeOffers={activeOffers} onClose={() => setPicking(false)} onOpenPipeline={onOpenPipeline}
      onPick={(row, offer) => { setPicking(false); setEditor({ row, offer }) }} />}
    {bulkOffers && <RecruitmentQBulkOffers key={clientId} clientId={clientId} offers={offers} canManage={canManage} canIssue={canIssue} templateMapping={templateMapping}
      onClose={() => setBulkOffers(false)} onChanged={onChanged} onBusy={busy => setChildState({ dirty: false, busy })} />}
    {editor && <RecruitmentQOffer row={editor.row} offer={editor.offer} canIssue={canIssue} templateMapping={offerMapping(editor.offer, templateMapping)} onClose={closeEditor} onChanged={onChanged} onPendingChange={setChildState}
      onReview={offer => { closeEditor(); setRelease({ offer }) }} />}
    {recipientEdit?.clientId === clientId && <Suspense fallback={<Spin />}>
      <RecruitmentQCandidateEdit row={recipientEdit} onPendingChange={setChildState} onSaved={onChanged}
        onClose={() => { setRecipientEdit(null); setChildState({ dirty: false, busy: false }) }} />
    </Suspense>}
    {release && <RecruitmentQOfferRelease offer={release.offer} finalSigned={release.finalSigned} templateMapping={offerMapping(release.offer, templateMapping)}
      onClose={closeEditor} onChanged={onChanged} onPendingChange={setChildState} />}
    {statusAction && <Modal open title={actionLabels[statusAction.status]} className="recruitment-q-modal recruitment-q-editor-drawer" centered maskClosable={false} confirmLoading={changingStatus}
      onCancel={() => { if (!changingStatus) { setStatusAction(null); setStatusReason(''); setActionError('') } }} onOk={() => void changeStatus()}
      okText={actionLabels[statusAction.status]} okButtonProps={{ disabled: statusAction.status !== 'Accepted' && !statusReason.trim() }}>
      <p>{statusAction.row.candidateName} · {statusAction.row.offerNumber}</p>
      {statusAction.status !== 'Accepted' && <Form layout="vertical"><Form.Item label="Reason" required>
        <Input.TextArea value={statusReason} maxLength={1000} onChange={event => setStatusReason(event.target.value)} disabled={changingStatus} />
      </Form.Item></Form>}
      {actionError && <Alert type="error" showIcon message={actionError} />}
    </Modal>}
    {rosterEdit?.clientId === clientId && <RecruitmentRosterOfferEditor row={rosterEdit} presentation="quick"
      onClose={() => setRosterEdit(null)} onSaved={async () => { setRosterEdit(null); onChanged() }} />}
    {rosterMail?.row.clientId === clientId && <RecruitmentOfferMail clientId={clientId} ids={rosterMailIds} resend={rosterMail.resend} retryFailed
      presentation="quick" onClose={() => setRosterMail(null)} onQueued={() => { setRosterMail(null); onChanged() }} />}
    {mailbox?.clientId === clientId && <RecruitmentMailConversation clientId={clientId} sourceId={mailbox.sourceId} sourceType={mailbox.sourceType}
      candidateName={mailbox.candidateName} presentation="quick" onClose={() => setMailbox(null)} />}
    {badgeDetails?.row.clientId === clientId && <OfferBadgeDetails row={badgeDetails.row} joining={joiningByOffer.get(badgeDetails.row.id)} kind={badgeDetails.kind} canIssue={canIssue} templateMapping={templateMapping} onChanged={onChanged}
      onCompleteDetails={badgeDetails.edit && (() => { setBadgeDetails(null); badgeDetails.edit?.() })}
      onClose={() => setBadgeDetails(null)} onOpenTasks={onOpenTasks && (() => { setBadgeDetails(null); onOpenTasks() })} />}
  </section>
}

const isOfferStage = (stage: string) => /\b(offer|negotiation|selected)\b/i.test(stage) && !/shortlist|reject|withdraw|not selected|declin|expired|accepted|joined|released/i.test(stage)
const isClosedApplication = (row: RecruitmentQApplication) => /\b(rejected|withdrawn|declined|hired|joined|not selected)\b/i.test(`${row.currentStage} ${row.currentStatus}`) || Boolean(row.joinedEmployeeId)

function OfferCandidatePicker({ clientId, activeOffers, onClose, onPick, onOpenPipeline }: {
  clientId: number; activeOffers: ReadonlyMap<number, RecruitmentOffer>; onClose: () => void
  onPick: (row: RecruitmentQApplication, offer?: RecruitmentOffer) => void; onOpenPipeline?: () => void
}) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [allStages, setAllStages] = useState(false)
  const facetQuery = useMemo(() => ({ clientId, pageSize: 1, includeFacets: true }), [clientId])
  const facets = useRecruitmentApplicationsPage(facetQuery)
  const stages = useMemo(() => (facets.data?.stages ?? []).filter(isOfferStage), [facets.data])
  const dataQuery = useMemo(() => {
    if (!allStages && !stages.length) return null
    return { clientId, search: query || undefined, page, pageSize: 15, includeFacets: false,
      columnFilters: allStages ? undefined : JSON.stringify({ currentStage: stages }) }
  }, [allStages, clientId, page, query, stages])
  const applications = useRecruitmentApplicationsPage(dataQuery)

  useEffect(() => {
    const timeout = window.setTimeout(() => { setQuery(search.trim()); setPage(1) }, 220)
    return () => window.clearTimeout(timeout)
  }, [search])

  const rows = applications.data?.rows.filter(row => row.clientId === clientId && !isClosedApplication(row)) ?? []
  const loading = (!allStages && facets.loading) || applications.loading
  const error = applications.error || (!allStages && facets.error)
  return <RecruitmentQEditorDrawer open title="Choose a candidate" eyebrow="Offers" onClose={onClose} width="min(680px, 100vw)">
    <div className="recruitment-q-offer-picker-tools">
      <Input aria-label="Search candidate or job" placeholder="Search candidate or job" value={search} allowClear onChange={event => setSearch(event.target.value)} />
      <Select aria-label="Candidate stage filter" value={allStages ? 'all' : 'ready'}
        options={recruitmentQFilterOptions('steps', [{ value: 'ready', label: 'Offer stage' }, { value: 'all', label: 'All stages' }])}
        onChange={value => { setAllStages(value === 'all'); setPage(1) }} />
    </div>
    {error && <Alert showIcon type="warning" message={error} action={<Button size="small" onClick={applications.error ? applications.reload : facets.reload}>Retry</Button>} />}
    <Spin spinning={loading}>
      {rows.length > 0 ? <ul className="recruitment-q-offer-candidates">{rows.map(row => {
        const existing = activeOffers.get(row.id)
        const editable = !existing || existing.status === 'Draft'
        return <li key={row.id}>
          <div><strong>{row.candidateName}</strong><p>{row.positionTitle} · {row.currentStage || row.currentStatus || 'Application'}</p></div>
          {editable ? <Button size="small" type="primary" onClick={() => onPick(row, existing)}>{existing ? 'Edit draft' : 'Create offer'}</Button>
            : <Tag color="blue">{offerMilestone(existing.status)?.label ?? existing.status}</Tag>}
        </li>
      })}</ul> : !loading && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={allStages ? 'No active applications match this search.' : 'Nobody is at an Offer step yet.'}>
        {onOpenPipeline && <Button onClick={onOpenPipeline}>Open Pipeline</Button>}
      </Empty>}
      {(applications.data?.total ?? 0) > 15 && <Pagination size="small" current={applications.data?.page ?? page} total={applications.data?.total}
        pageSize={15} showSizeChanger={false} onChange={setPage} />}
    </Spin>
  </RecruitmentQEditorDrawer>
}
