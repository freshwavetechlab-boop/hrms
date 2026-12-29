import { Alert, Button, Modal, message } from 'antd'
import { ArrowLeftOutlined, CheckCircleOutlined, ExclamationCircleOutlined } from '@ant-design/icons'
import { useEffect, useRef, useState } from 'react'
import { checkCandidateMatch, createApplication, intakeRecruitmentResumes, saveCandidate, type QuickCandidateReview } from '../../services/recruitmentTalentService'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import { useWindowsMode } from '../../theme/workspaceMode'
import { formatExperienceEquivalent } from '../../utils/recruitmentExperience'
import RecruitmentQCandidateHiring, { prepareCandidateIntakeJob, saveCandidateReplacement, type CandidateHiring } from './RecruitmentQCandidateHiring'
import RecruitmentQFilterLabel, { RecruitmentQMenuIcon } from './RecruitmentQFilterLabel'
import RecruitmentQJobSelect, { type RecruitmentQJobOption } from './RecruitmentQJobSelect'
import './RecruitmentQCandidateMatch.css'

function readDraft(form: HTMLFormElement) {
  const data = new FormData(form)
  const text = (key: string) => String(data.get(key) ?? '').trim()
  const resume = data.get('resume')
  const [firstName = '', ...otherNames] = text('name').split(/\s+/)
  return {
    firstName, lastName: otherNames.join(' '), email: text('email'), phone: text('phone'),
    currentTitle: text('title'), currentCompany: text('company'), totalExperienceMonths: Math.round(Number(text('experience')) * 12),
    file: resume instanceof File && resume.size > 0 ? resume : undefined,
  }
}

type Draft = ReturnType<typeof readDraft>
type Review = QuickCandidateReview & { draft: Draft; positionId?: number }

export default function QuickCandidateForm({ clientId, positionId, jobs, onPending, onClose, onSaved }: {
  clientId: number; positionId: number; jobs: RecruitmentQJobOption<number>[]
  onPending: (state: { dirty: boolean; busy: boolean }) => void; onClose: () => void; onSaved: () => void
}) {
  const windows = useWindowsMode()
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [experienceYears, setExperienceYears] = useState(0)
  const [candidateId, setCandidateId] = useState<number>()
  const [positionChoice, setPositionChoice] = useState<number | null>()
  const pickedPosition = positionChoice === undefined ? jobs.find(job => job.value === positionId)?.value : positionChoice ?? undefined
  const [hiring, setHiring] = useState<CandidateHiring>({ replacement: false, employeeIds: [] })
  const [intakeKey] = useState(() => crypto.randomUUID())
  const [savedPosition, setSavedPosition] = useState<number>()
  const [review, setReview] = useState<Review>()
  const requestInFlight = useRef(false)
  useEffect(() => { onPending({ dirty, busy }) }, [dirty, busy, onPending])

  const canApply = Boolean(review?.profile && !review.blockedReason && !error)
  const back = () => { if (!busy) { setReview(undefined); setError('') } }

  async function save(draft: Draft, position: number | undefined, action: 'add' | 'switch' | 'confirm') {
    if (requestInFlight.current || (action === 'confirm' && !canApply)) return
    const { firstName, lastName, email, phone, currentTitle, currentCompany, totalExperienceMonths, file } = draft
    if (!candidateId && (!firstName || !email)) { setError('Enter the candidate’s name and email.'); return }
    if (file && (!/\.pdf$/i.test(file.name) || file.size > 5 * 1024 * 1024)) {
      setError('Choose a PDF resume up to 5 MB.'); return
    }
    requestInFlight.current = true
    setBusy(true); setError('')
    try {
      const confirmed = action === 'confirm' ? review?.profile : undefined
      // Check before creating the optional intake job or sending any PDF or draft fields.
      if (!savedPosition && !candidateId && !confirmed) {
        const result = await checkCandidateMatch({ clientId, positionId: position, email, phone })
        if (!result.ok || !result.data) throw new Error(result.error || 'Could not check for an existing candidate. Please retry.')
        if (result.data.profile || result.data.blockedReason) {
          setPositionChoice(position ?? null)
          setReview({ ...result.data, draft, positionId: position })
          return
        }
        if (action === 'switch') throw new Error('The saved profile has changed. Go back and check the details again.')
      }
      let jobId = savedPosition ?? position
      if (!jobId) {
        const prepared = await prepareCandidateIntakeJob(clientId, intakeKey, hiring.replacement)
        if (!prepared.ok || !prepared.data) throw new Error(prepared.error || 'Could not prepare the internal job.')
        jobId = prepared.data.positionId
      }
      if (!savedPosition && file && !confirmed) {
        const response = await intakeRecruitmentResumes({ clientId, positionId: jobId, requireNewProfile: true, sourceType: 'Direct Sourcing', files: [file],
          drafts: [{ file, fileName: file.name, firstName, lastName, email, phone, currentTitle, currentCompany, totalExperienceMonths,
            address: '', highestQualification: '', skills: [], certifications: [], parsingError: '', parsingStatus: '',
            existingCandidateCode: '', existingApplicationCode: '' }] }, () => undefined)
        const item = response.data.items[0]
        if (!response.ok || !item?.success || !item.application) throw new Error(item?.error || response.error || 'The candidate and resume could not be saved.')
        void message.success('Candidate added.')
      } else if (!savedPosition) {
        let savedId = confirmed?.candidateId ?? candidateId
        if (!savedId) {
          const response = await saveCandidate({ id: 0, requireNewProfile: true, clientId, firstName, lastName, email, phone, currentTitle, currentCompany, totalExperienceMonths,
            currentLocation: '', preferredLocationsJson: '[]', noticePeriodDays: null, currentCtc: null, expectedCtc: null,
            highestQualification: '', sourceType: 'Direct Sourcing', profileStatus: 'Active', consentStatus: 'Pending' })
          if (!response.ok || !response.data) throw new Error(response.error || 'The candidate profile could not be saved.')
          savedId = response.data.id
          setCandidateId(savedId)
        }
        const application = await createApplication({ candidateId: savedId, positionId: jobId, sourceType: 'Direct Sourcing',
          confirmedProfile: confirmed ? { clientId, email, phone, savedName: confirmed.name, savedEmail: confirmed.email, savedPhone: confirmed.phone } : undefined })
        if (!application.ok || !application.data) throw new Error(application.error || 'Could not link the candidate to this job. Please retry.')
      }
      setSavedPosition(jobId)
      setReview(undefined)
      if (hiring.replacement) {
        const result = await saveCandidateReplacement(clientId, [jobId], hiring.employeeIds)
        if (!result.ok) throw new Error(result.error || 'The candidate was saved. Could not finish the replacement.')
      }
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The candidate could not be added.')
    } finally { requestInFlight.current = false; setBusy(false) }
  }

  return <Modal open centered width={672} className={`recruitment-q-modal recruitment-q-person-modal${review ? ' q-match-modal' : ''}${windows ? ' q-match-windows' : ''}`}
    title={review ? 'Review existing profile' : 'Add candidate'}
    closable={!busy} maskClosable={!busy} keyboard={!busy} onCancel={review ? back : onClose}
    footer={review ? <div className="q-match-actions">
      <Button disabled={busy} icon={<ArrowLeftOutlined />} onClick={back}>Edit details</Button>
      {review.profile && <Button type="primary" loading={busy} disabled={!canApply} icon={<CheckCircleOutlined />}
        onClick={() => void save(review.draft, review.positionId, 'confirm')}>Use existing profile &amp; apply</Button>}
    </div> : null}>
    {error && <Alert type="error" showIcon message={error} />}
    {review && <MatchDetails review={review} replacement={hiring.replacement && hiring.employeeIds.length > 0} jobs={jobs} busy={busy}
      onSwitch={id => void save(review.draft, id, 'switch')} />}
    <form hidden={Boolean(review)} className="recruitment-q-person-form" onChange={() => setDirty(true)}
      onSubmit={event => { event.preventDefault(); if (!review) void save(readDraft(event.currentTarget), pickedPosition, 'add') }}>
      <RecruitmentQCandidateHiring clientId={clientId} value={hiring} disabled={busy}
        onChange={value => { setHiring(value); setDirty(true) }} />
      <label className="wide recruitment-q-job-field" htmlFor="recruitment-q-new-application-job"><RecruitmentQFilterLabel kind="job">For which job?</RecruitmentQFilterLabel>
        <RecruitmentQJobSelect<number> id="recruitment-q-new-application-job" value={pickedPosition} options={jobs}
          allowClear placeholder="Choose a job (optional)" disabled={busy || Boolean(candidateId || savedPosition)}
          onChange={value => { setPositionChoice(value ?? null); setDirty(true) }} />
      </label>
      <label>Full name<input name="name" required maxLength={120} readOnly={Boolean(candidateId || savedPosition) || busy} /></label>
      <label>Email<input name="email" type="email" required maxLength={190} readOnly={Boolean(candidateId || savedPosition) || busy} /></label>
      <label>Phone number<input name="phone" type="tel" maxLength={30} readOnly={Boolean(candidateId || savedPosition) || busy} /></label>
      <label>Years of work<span className="recruitment-q-person-experience">
        <input name="experience" type="number" min={0} max={60} step={0.5} defaultValue={0} readOnly={Boolean(candidateId || savedPosition) || busy} onChange={event => setExperienceYears(event.currentTarget.valueAsNumber)} />
        <small aria-live="polite">{formatExperienceEquivalent(experienceYears, 'years')}</small>
      </span></label>
      <label>Current job title<input name="title" maxLength={120} readOnly={Boolean(candidateId || savedPosition) || busy} /></label>
      <label>Current company<input name="company" maxLength={120} readOnly={Boolean(candidateId || savedPosition) || busy} /></label>
      <label className="wide">Resume (PDF)<input name="resume" type="file" accept=".pdf,application/pdf" disabled={Boolean(candidateId || savedPosition) || busy} />
        <small>Optional. PDF only, up to 5 MB.</small></label>
      <Button type="primary" htmlType="submit" className="wide" loading={busy}>
        {savedPosition ? 'Finish replacement' : candidateId ? 'Link candidate to job' : 'Add candidate'}
      </Button>
    </form>
  </Modal>
}

function MatchDetails({ review, jobs, busy, replacement, onSwitch }: {
  review: Review; jobs: RecruitmentQJobOption<number>[]; busy: boolean; replacement: boolean; onSwitch: (id: number) => void
}) {
  const { profile, draft, blockedReason } = review
  const heading = useRef<HTMLDivElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const name = [draft.firstName, draft.lastName].filter(Boolean).join(' ')
  return <div className="q-match" ref={heading} tabIndex={-1} role="group" aria-label="Candidate profile comparison">
    {profile && <>
      <div className="q-match-person">
        <WorkspaceIcon icon="employeeId"><RecruitmentQMenuIcon name="candidates" /></WorkspaceIcon>
        <div><strong>{profile.name}</strong>
          <span>{[profile.candidateCode, profile.currentTitle, profile.currentCompany].filter(Boolean).join(' · ')}</span>
        </div>
        <span>{profile.profileStatus}</span>
      </div>
      <table aria-label="Saved and entered details">
        <thead><tr><th>Field</th><th>Saved profile</th><th>You entered</th></tr></thead>
        <tbody>
          <Comparison field="Name" saved={profile.name} entered={name} matches={name.toLowerCase() === profile.name.toLowerCase()} />
          <Comparison field="Email" saved={profile.email} entered={draft.email} matches={profile.emailMatches} />
          <Comparison field="Phone" saved={profile.phone} entered={draft.phone} matches={profile.phoneMatches} />
        </tbody>
      </table>
      <label htmlFor="q-match-job"><RecruitmentQFilterLabel kind="job">Apply for</RecruitmentQFilterLabel>
        <RecruitmentQJobSelect<number> id="q-match-job" value={review.positionId} options={jobs}
          placeholder="Internal intake job" disabled={busy} onChange={onSwitch} />
      </label>
    </>}
    {blockedReason ? <Alert type="warning" showIcon message={blockedReason} /> : <>
      <p>Only apply if this is the same person. We’ll use the saved details and any current resume. The profile will stay unchanged.</p>
      {draft.file && <Alert type="info" showIcon message={`${draft.file.name} won’t be uploaded. You can upload it separately from the application.`} />}
      {replacement && <Alert type="warning" showIcon message="This also completes the replacement. Selected active employees will be marked Resigned." />}
    </>}
  </div>
}

function Comparison({ field, saved, entered, matches }: { field: string; saved: string; entered: string; matches: boolean }) {
  const different = Boolean(entered && !matches)
  const label = !entered ? 'Not entered' : !saved ? 'Missing on file' : matches ? 'Matches' : 'Different'
  return <tr className={different ? 'different' : undefined}>
    <th scope="row">{field}<small>{different ? <ExclamationCircleOutlined /> : matches ? <CheckCircleOutlined /> : null} {label}</small></th>
    <td><span>Saved</span>{saved || '—'}</td><td><span>Entered</span>{entered || '—'}</td>
  </tr>
}
