import { Alert, Button, Checkbox, Input, InputNumber, Progress, Spin, Tag, message } from 'antd'
import { useEffect, useState } from 'react'
import { getJsonResult, postJson } from '../../services/apiClient'
import { profileDetails, profileDraft, profileSteps, reviewedProfile, type QuickProfile, type ProfileAnswers, type ProfileResumeDraft } from '../../services/quickProfile'
import type { RecruitmentApplicationListRow } from '../../types/payroll'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'

type Props = {
  row: RecruitmentApplicationListRow
  onClose: () => void
  onSaved: (draft: ProfileResumeDraft, company?: string) => void
  onPendingChange: (state: { dirty: boolean; busy: boolean }) => void
  onUpload?: () => void
}

export default function RecruitmentQProfileCheck({ row, onClose, onSaved, onPendingChange, onUpload }: Props) {
  const path = '/api/recruitment/applications/' + row.id + '/quick-profile'
  const [job, setJob] = useState<QuickProfile>()
  const [draft, setDraft] = useState<ProfileAnswers>({})
  const [index, setIndex] = useState(0)
  const [skipped, setSkipped] = useState(new Set<number>())
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void getJsonResult<QuickProfile | null>(path, null, { loader: false, toast: false, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      if (!result.ok || !result.data) { setError(result.error || 'Could not load the job requirements.'); return }
      setJob(result.data)
      setDraft(profileDraft(result.data))
    }).catch(() => { if (!controller.signal.aborted) setError('Could not load the job requirements.') })
    return () => controller.abort()
  }, [path])
  useEffect(() => { onPendingChange({ dirty, busy }) }, [dirty, busy, onPendingChange])
  const steps = job ? profileSteps(job) : []
  const hints = job && profileDetails(job)
  const step = steps[index]
  const city = step?.fields.includes('location') && !!hints?.suggestedLocation && draft.location === hints.suggestedLocation
  const notice = step?.fields.includes('noticeDays') && hints?.suggestedNotice != null && draft.noticeDays === hints.suggestedNotice
  const last = index === steps.length - 1
  const set = (edits: ProfileAnswers) => { setDirty(true); setDraft(current => ({ ...current, ...edits })) }
  async function next(skip: boolean) {
    if (!job || busy) return
    const omit = new Set(skipped)
    if (skip) omit.add(index)
    else omit.delete(index)
    setSkipped(omit); setError('')
    if (!last) { if (!skip) setDirty(true); setIndex(index + 1); return }
    if (omit.size === steps.length) { onClose(); return }
    setBusy(true)
    try {
      const result = await postJson(path, reviewedProfile(job, draft, omit), null as { draft: ProfileResumeDraft } | null, { loader: false, toast: false })
      if (!result.ok) { setError(result.error || 'Could not save profile.'); return }
      if (!result.data?.draft) { setError('The profile was saved, but the server did not return a resume draft. Refresh the candidate.'); return }
      void message.success('Profile and resume draft saved.')
      onSaved(result.data.draft, job.company)
    } catch { setError('Could not save the profile. Please retry.') }
    finally { setBusy(false) }
  }
  function checklist(options: string[], field: 'skills' | 'certifications', known: string[]) {
    return <div className="q-check-list">{options.map(name => {
      const rule = job?.requiredSkills.find(skill => skill.name === name)
      const confirmed = known.some(item => item.toLowerCase() === name.toLowerCase())
      return <Checkbox key={name} checked={draft[field]?.includes(name) ?? false} disabled={busy}
        onChange={event => set({ [field]: event.target.checked ? [...(draft[field] || []), name] : draft[field]?.filter(item => item !== name) })}>
        {name}{rule && rule.minimumYears > 0 ? ' · ' + rule.minimumYears + (rule.minimumYears === 1 ? ' year' : ' years') : ''}{rule?.proficiency ? ' · ' + rule.proficiency : ''}
        {confirmed && <Tag color="green">On profile</Tag>}
      </Checkbox>
    })}</div>
  }
  return <RecruitmentQEditorDrawer open eyebrow={row.positionTitle} title="Profile check" description={row.candidateName}
    width="min(560px, 100vw)" closable={!busy} maskClosable={!dirty && !busy} keyboard={!busy} onClose={onClose}
    footer={<div className="recruitment-q-editor-footer">
      <Button onClick={index ? () => { setError(''); setIndex(index - 1) } : onClose} disabled={busy}>{index ? 'Back' : 'Cancel'}</Button>
      {job && <><Button type="text" disabled={busy} onClick={() => void next(true)}>{last && dirty ? 'Skip & save' : 'Skip'}</Button>
        <Button type="primary" loading={busy} onClick={() => void next(false)}>{last ? 'Confirm & save profile' : 'Confirm & continue'}</Button></>}
    </div>}>
    {error && <Alert type="error" message={error} showIcon />}
    {!job && !error && <Spin aria-label="Loading job requirements" />}
    {job && step && <div className="recruitment-q-editor-stack q-profile-check">
      <div><strong>Question {index + 1} of {steps.length}</strong> · {job.profileName}
        <Progress percent={Math.round(100 * (index + 1) / steps.length)} showInfo={false} /></div>
      <section key={index} className="recruitment-q-editor-section">
        {step.required && <Tag color="blue">Required for this job</Tag>}
        <h3>{step.title}</h3>
        {job.draft ? <p className="q-profile-suggestion">Reviewing this application's saved answers. Edit, uncheck or skip anything unverified.</p>
          : step.required && <p className="q-profile-suggestion">Job requirements are prefilled as suggestions. Confirm only what you know. Edit, uncheck or skip anything unverified.</p>}
        {step.fields.includes('experienceMonths') && <>
          {job.experienceRange && <p>Job requirement · {job.experienceRange}</p>}
          <label>Experience in years<InputNumber aria-label="Experience in years" precision={2} min={0} max={100} disabled={busy}
            value={draft.experienceMonths == null ? null : Number((draft.experienceMonths / 12).toFixed(2))}
            onChange={value => set({ experienceMonths: value == null ? undefined : Math.round(value * 12) })} /></label>
          {!job.draft && job.experienceMonths != null && <small>Prefilled from the candidate’s profile</small>}
        </>}
        {step.fields.includes('qualification') && <>
          <label>Qualification<Input value={draft.qualification ?? ''} maxLength={250} onChange={e => set({ qualification: e.target.value })} /></label>
          {job.qualification && <small>On profile · {job.qualification}</small>}
          <div className="q-check-options">{job.education.map(name => <Button key={name} size="small" onClick={() => set({ qualification: name })}>
            {name}{job.requiredEducation.includes(name) && ' · Required'}</Button>)}</div>
        </>}
        {step.fields.includes('skills') && <>
          {job.requiredSkills.length > 0 && <><strong>Mandatory skills</strong>
            {checklist(job.requiredSkills.map(s => s.name), 'skills', job.knownSkills)}
            <Button size="small" onClick={() => set({ skills: draft.skills?.filter(name => job.knownSkills.some(skill => skill.toLowerCase() === name.toLowerCase())) })}>Clear suggestions</Button></>}
          {job.criteria.includes('preferredSkills') && job.preferredSkills.length > 0 && <><strong>Preferred skills</strong>
            {checklist(job.preferredSkills, 'skills', job.knownSkills)}</>}
          <small>Unchecked skills stay unconfirmed. Check a skill only when the candidate meets the stated requirement.</small>
        </>}
        {step.fields.includes('certifications') && checklist(job.certifications, 'certifications', job.knownCertifications)}
        {step.fields.includes('title') && <label>Current job title<Input maxLength={180} value={draft.title} onChange={e => set({ title: e.target.value })} /></label>}
        {step.fields.includes('location') && <label>Current location
          {job.jobLocation && <small>Job location · {job.jobLocation}</small>}
          <Input allowClear aria-label="Current location" maxLength={180} value={draft.location ?? ''} disabled={busy} onChange={e => set({ location: e.target.value })} /></label>}
        {step.fields.includes('noticeDays') && <label>Notice period in days<InputNumber aria-label="Notice period in days" min={0} max={3650} precision={0}
          value={draft.noticeDays ?? null} disabled={busy} onChange={value => set({ noticeDays: value ?? undefined })} />
          {job.suggestedNoticeDays != null && <small>Full ATS points for {job.suggestedNoticeDays} days or less</small>}</label>}
        {(city || notice) && <Alert type="warning" showIcon
            message={city && notice ? 'Location and notice period are suggestions' : city ? 'Location is suggested from the job' : 'Notice period is suggested from the ATS rule'}
            description="Confirm only if these are true for the candidate. Clear anything unknown before saving."
            action={<Button size="small" disabled={busy} onClick={() => set({ ...(city && { location: '' }), ...(notice && { noticeDays: undefined }) })}>Clear suggestions</Button>} />}
      </section>
      <div className="q-profile-hint">Confirmed details update the candidate profile. This job’s draft uses only the answers you confirm here.
        {job.scoringEnabled === false ? ' ATS scoring is disabled for this client.' : ' Skipped requirements earn no points. Uploading a resume is optional and earns no extra points.'}
        {onUpload && <Button type="link" disabled={busy || dirty} onClick={onUpload}>Upload resume instead</Button>}</div>
    </div>}
  </RecruitmentQEditorDrawer>
}
