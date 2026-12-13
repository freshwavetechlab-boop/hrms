import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { BranchesOutlined, ClockCircleOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { Alert, Button, Input, InputNumber, Modal, Select, Spin } from 'antd'
import { useAuthSession } from '../AuthGate'
import { getJsonResult } from '../../services/apiClient'
import { saveCandidate } from '../../services/recruitmentTalentService'
import type { RecruitmentApplicationListRow, RecruitmentCandidateDetail, SaveRecruitmentCandidate } from '../../types/payroll'
import { formatExperienceEquivalent } from '../../utils/recruitmentExperience'
import RecruitmentExperienceInput from '../RecruitmentExperienceInput'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQEditField, { RecruitmentQEditIssues } from './RecruitmentQEditField'
import RecruitmentQFilterLabel from './RecruitmentQFilterLabel'

const editableFields = ['firstName', 'lastName', 'email', 'phone', 'currentCompany', 'currentTitle', 'totalExperienceMonths',
  'currentLocation', 'noticePeriodDays', 'highestQualification', 'currentCtc', 'expectedCtc', 'sourceType', 'profileStatus',
  'consentStatus', 'retentionUntil'] as const
type EditableField = typeof editableFields[number]
const dropdownLabels: Partial<Record<EditableField, Pick<ComponentProps<typeof RecruitmentQFilterLabel>, 'kind' | 'icon'>>> = {
  noticePeriodDays: { kind: 'order', icon: <ClockCircleOutlined /> },
  sourceType: { kind: 'candidate', icon: <BranchesOutlined /> },
  profileStatus: { kind: 'status' },
  consentStatus: { kind: 'status', icon: <SafetyCertificateOutlined /> },
}

const options = (values: string[]) => values.map(value => ({ label: value, value }))
const sourceOptions = options(['Direct', 'Employee Referral', 'Consultant', 'Vendor', 'Job Portal', 'Campus'])
const profileStatuses = options(['Active', 'Inactive', 'Joined', 'Archived'])
const consentStatuses = options(['Pending', 'Granted', 'Revoked'])
const lpa = (annualInr?: number | null) => annualInr == null ? undefined : Number((annualInr / 100000).toFixed(2))

type Props = {
  row: RecruitmentApplicationListRow
  onClose: () => void
  onSaved: () => void | Promise<void>
  onPendingChange?: (state: { dirty: boolean; busy: boolean }) => void
}

export default function RecruitmentQCandidateEdit({ row, onClose, onSaved, onPendingChange }: Props) {
  const user = useAuthSession()?.user
  const canEdit = Boolean(user?.permissions.some(value => ['recruitment.manage', 'settings.manage'].includes(value.toLowerCase())))
  const { id, clientId, candidateId } = row
  const [base, setBase] = useState<SaveRecruitmentCandidate | null>(null)
  const [draft, setDraft] = useState<SaveRecruitmentCandidate | null>(null)
  const [client, setClient] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [conflict, setConflict] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [noticeUnit, setNoticeUnit] = useState<'Days' | 'Months'>('Days')
  const [activeField, setActiveField] = useState<EditableField>()
  const saving = useRef(false)

  const readCandidate = useCallback(async (signal?: AbortSignal) => {
    if (!canEdit) throw new Error('You need candidate management access to edit this profile.')
    const result = await getJsonResult<RecruitmentCandidateDetail | null>(`/api/recruitment/candidates/${candidateId}`, null,
      { signal, loader: false, toast: false })
    if (!result.ok || !result.data) throw new Error(result.error || 'The candidate profile could not be loaded.')
    const application = result.data.applications.find(item => item.id === id && item.clientId === clientId)
    if (!application || result.data.candidate.id !== candidateId) throw new Error('This application is outside your current access.')
    const candidate = result.data.candidate
    if (candidate.clientId === 0) throw new Error('This candidate comes from the global talent pool. Open the global profile to edit it.')
    if (candidate.clientId !== clientId) throw new Error('This candidate profile belongs to a different client. Open it from its owning client to edit.')
    return candidate
  }, [canEdit, candidateId, clientId, id])

  useEffect(() => {
    const controller = new AbortController()
    void readCandidate(controller.signal).then(candidate => {
      if (controller.signal.aborted) return
      setBase(candidate)
      setDraft({ ...candidate })
      setClient(candidate.clientName)
      setActiveField(undefined)
      setError('')
      setConflict(false)
    }).catch(failure => {
      if (controller.signal.aborted) return
      setBase(null)
      setDraft(null)
      setError(failure instanceof Error ? failure.message : 'The candidate profile could not be loaded.')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [readCandidate, reload])

  const changes = base && draft ? editableFields.filter(field => base[field] !== draft[field]) : []
  const dirty = changes.length > 0
  const nameIssue = draft && !draft.firstName.trim() ? 'Enter the candidate’s first name.' : undefined
  const contactIssue = draft && !draft.email.trim() && !draft.phone.trim() ? 'Enter an email address or a phone number.' : undefined
  const issues = [
    ...(nameIssue ? [{ label: 'First name', message: nameIssue, fix: () => setActiveField('firstName') }] : []),
    ...(contactIssue ? [{ label: 'Contact', message: contactIssue, fix: () => setActiveField('email') }] : []),
  ]
  const currentDraft = draft?.id === candidateId && draft.clientId === clientId
  const submitDisabled = !canEdit || !currentDraft || !dirty || issues.length > 0 || loading || busy || conflict
  useEffect(() => { onPendingChange?.({ dirty, busy }) }, [dirty, busy, onPendingChange])

  function close() {
    if (saving.current) return
    if (dirty) setConfirmClose(true)
    else onClose()
  }

  function reloadProfile() {
    setLoading(true)
    setError('')
    setReload(value => value + 1)
  }

  async function save() {
    if (!draft || !base || submitDisabled || saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const latest = await readCandidate()
      if (changes.some(field => latest[field] !== base[field] && latest[field] !== draft[field])) {
        setConflict(true)
        setError('Someone updated a field you edited. Reload the latest profile before saving.')
        return
      }
      const edits = Object.fromEntries(changes.map(field => [field, draft[field]]))
      const result = await saveCandidate({ ...latest, ...edits })
      if (!result.ok || !result.data) {
        setError(result.error || 'The candidate update could not be confirmed. Check the latest profile before retrying.')
        return
      }
      setBase(result.data)
      setDraft(result.data)
      onPendingChange?.({ dirty: false, busy: false })
      try { await onSaved() } catch { setError('Profile saved. Refresh the application for the latest details.') }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The candidate update could not be confirmed.')
    } finally { saving.current = false; setBusy(false) }
  }

  const patch = (value: Partial<SaveRecruitmentCandidate>) => setDraft(current => current && { ...current, ...value })
  const noticeFactor = noticeUnit === 'Months' ? 30 : 1
  const editField = (name: EditableField, label: string, input: ReactNode, value?: ReactNode) => {
    const labelProps = dropdownLabels[name]
    return <RecruitmentQEditField label={label}
      labelContent={labelProps && <RecruitmentQFilterLabel {...labelProps}>{label}</RecruitmentQFilterLabel>}
      value={value ?? draft?.[name]} disabled={loading || busy}
      changed={changes.includes(name)} open={activeField === name} onOpenChange={open => setActiveField(open ? name : undefined)}
      error={name === 'firstName' ? nameIssue : name === 'email' ? contactIssue : undefined}>
      {input}
    </RecruitmentQEditField>
  }
  const amountDisplay = (amount?: number | null) => amount == null ? undefined : `${lpa(amount)} LPA`

  const fields = currentDraft && draft && <div className="recruitment-q-editor-stack">
    <RecruitmentQEditIssues issues={issues} />
    <section className="recruitment-q-editor-section" aria-label="Contact details">
      <h3>Contact details</h3>
      <div className="recruitment-q-editor-grid">
        {editField('firstName', 'First name', <Input aria-label="First name" aria-invalid={Boolean(nameIssue)} disabled={busy} value={draft.firstName} onChange={event => patch({ firstName: event.target.value })} />)}
        {editField('lastName', 'Last name', <Input aria-label="Last name" disabled={busy} value={draft.lastName} onChange={event => patch({ lastName: event.target.value })} />)}
        {editField('email', 'Email', <Input aria-label="Email" aria-invalid={Boolean(contactIssue)} type="email" disabled={busy} value={draft.email} onChange={event => patch({ email: event.target.value })} />)}
        {editField('phone', 'Phone', <Input aria-label="Phone" type="tel" disabled={busy} value={draft.phone} onChange={event => patch({ phone: event.target.value })} />)}
      </div>
    </section>
    <section className="recruitment-q-editor-section" aria-label="Work and pay">
      <h3>Work &amp; pay</h3>
      <div className="recruitment-q-editor-grid">
        {editField('currentCompany', 'Company', <Input aria-label="Company" disabled={busy} value={draft.currentCompany} onChange={event => patch({ currentCompany: event.target.value })} />)}
        {editField('currentTitle', 'Job title', <Input aria-label="Job title" disabled={busy} value={draft.currentTitle} onChange={event => patch({ currentTitle: event.target.value })} />)}
        {editField('currentCtc', 'Current annual CTC', <InputNumber aria-label="Current annual CTC (LPA)" disabled={busy} min={0} max={10000} step={0.1} value={lpa(draft.currentCtc)} onChange={value => patch({ currentCtc: value == null ? null : Math.round(Number(value) * 100000) })} />, amountDisplay(draft.currentCtc))}
        {editField('expectedCtc', 'Expected annual CTC', <InputNumber aria-label="Expected annual CTC (LPA)" disabled={busy} min={0} max={10000} step={0.1} value={lpa(draft.expectedCtc)} onChange={value => patch({ expectedCtc: value == null ? null : Math.round(Number(value) * 100000) })} />, amountDisplay(draft.expectedCtc))}
      </div>
      <details className="recruitment-q-editor-disclosure">
        <summary>Experience, notice period and qualifications</summary>
        <div className="recruitment-q-editor-grid">
          {editField('totalExperienceMonths', 'Experience', <RecruitmentExperienceInput unit="months" aria-label="Experience (months)" disabled={busy} min={0} precision={0} value={draft.totalExperienceMonths} onChange={value => patch({ totalExperienceMonths: value ?? 0 })} />, `${draft.totalExperienceMonths} months · ${formatExperienceEquivalent(draft.totalExperienceMonths, 'months')}`)}
          {editField('currentLocation', 'Location', <Input aria-label="Location" disabled={busy} value={draft.currentLocation} onChange={event => patch({ currentLocation: event.target.value })} />)}
          {editField('highestQualification', 'Highest qualification', <Input aria-label="Highest qualification" disabled={busy} value={draft.highestQualification} onChange={event => patch({ highestQualification: event.target.value })} />)}
          {editField('noticePeriodDays', 'Notice period', <div className="recruitment-q-editor-grid">
            <InputNumber aria-label="Notice period" disabled={busy} min={0} max={3650 / noticeFactor} step={noticeUnit === 'Months' ? 0.5 : 1} value={draft.noticePeriodDays == null ? undefined : Number((draft.noticePeriodDays / noticeFactor).toFixed(2))} onChange={value => patch({ noticePeriodDays: value == null ? null : Math.round(Number(value) * noticeFactor) })} />
            <Select<'Days' | 'Months'> aria-label="Notice unit" disabled={busy} value={noticeUnit} options={[{ value: 'Days', label: 'Days' }, { value: 'Months', label: 'Months' }]} onChange={setNoticeUnit} />
          </div>, draft.noticePeriodDays == null ? undefined : `${draft.noticePeriodDays} days`)}
        </div>
      </details>
    </section>
    <details className="recruitment-q-editor-section recruitment-q-editor-disclosure">
      <summary>Records and consent</summary>
      <div className="recruitment-q-editor-grid">
        {editField('sourceType', 'Source', <Select aria-label="Source" disabled={busy} value={draft.sourceType} onChange={sourceType => patch({ sourceType })} options={sourceOptions} />)}
        {editField('profileStatus', 'Profile status', <Select aria-label="Profile status" disabled={busy} value={draft.profileStatus} onChange={profileStatus => patch({ profileStatus })} options={profileStatuses} />)}
        {editField('consentStatus', 'Consent', <Select aria-label="Consent" disabled={busy} value={draft.consentStatus} onChange={consentStatus => patch({ consentStatus })} options={consentStatuses} />)}
        {editField('retentionUntil', 'Retain until', <Input aria-label="Retain until" type="date" disabled={busy} value={draft.retentionUntil?.slice(0, 10) || ''} onChange={event => patch({ retentionUntil: event.target.value || null })} />, draft.retentionUntil?.slice(0, 10))}
      </div>
    </details>
  </div>

  return <>
    <RecruitmentQEditorDrawer open title="Edit candidate" eyebrow={row.applicationCode || undefined} description={row.candidateName}
      width="min(650px, 100vw)" onClose={close} keyboard={!busy} maskClosable={!busy} footer={<div className="recruitment-q-editor-footer">
        <Button disabled={busy} onClick={close}>Cancel</Button>
        {draft && <Button type="primary" disabled={submitDisabled} loading={busy} onClick={() => void save()}>Save changes</Button>}
      </div>}>
      <div className="recruitment-q-editor-meta">{[row.positionTitle, client || row.clientName || `Client ${clientId}`].filter(Boolean).join(' · ')}</div>
      {error && <Alert showIcon type="error" message={error} action={!loading && canEdit && (!base || conflict)
        ? <Button onClick={reloadProfile}>Reload profile</Button> : undefined} />}
      {loading && <Spin aria-label="Loading candidate profile" />}
      {fields}
    </RecruitmentQEditorDrawer>
    {confirmClose && <Modal open centered className="recruitment-q-modal" title="Discard candidate changes?" okText="Discard changes" cancelText="Keep editing"
      onOk={onClose} onCancel={() => setConfirmClose(false)} />}
  </>
}
