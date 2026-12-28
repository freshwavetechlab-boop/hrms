import { Alert, Button, Progress, message } from 'antd'
import { useEffect, useState } from 'react'
import { getEffectiveAttachmentConfigurationsResult } from '../../services/attachmentService'
import { uploadCandidateResume } from '../../services/recruitmentTalentService'
import type { RecruitmentApplicationListRow } from '../../types/payroll'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'

type Props = {
  row: RecruitmentApplicationListRow
  onClose: () => void
  onSaved: () => void
  onPendingChange: (state: { dirty: boolean; busy: boolean }) => void
}

export default function RecruitmentQResumeUpload({ row, onClose, onSaved, onPendingChange }: Props) {
  const [file, setFile] = useState<File>()
  const [percent, setPercent] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { onPendingChange({ dirty: Boolean(file), busy }) }, [file, busy, onPendingChange])

  async function upload() {
    if (!file || busy) return
    setBusy(true); setError(''); setPercent(0)
    try {
      for (const form of ['CANDIDATE_APPLICATION', 'EMPLOYEE_REFERRAL']) {
        const config = await getEffectiveAttachmentConfigurationsResult(row.clientId, 'RECRUITMENT', form)
        if (!config.ok) { setError(config.error || 'Could not load resume settings.'); return }
        const field = config.data.find(item => item.isActive && item.attributeCode === 'RESUME')
        if (!field) continue
        const result = await uploadCandidateResume(row.candidateId, field.id, file, { applicationId: row.id }, setPercent)
        if (!result.ok) { setError(result.error || 'Could not upload this resume.'); return }
        if (row.hasProfileDraft && result.data.resume?.parsingStatus === 'Parsed')
          void message.success('Resume uploaded. ATS recalculation queued for this application.')
        else if (row.hasProfileDraft)
          void message.warning('Resume uploaded, but parsing did not complete. The profile draft is still available.')
        else void message.success('Resume uploaded.')
        onSaved()
        return
      }
      setError('Enable the Resume field in Recruitment attachment settings for this client.')
    } catch { setError('Upload interrupted. Refresh the candidate before retrying.') }
    finally { setBusy(false) }
  }

  return <RecruitmentQEditorDrawer open eyebrow={row.positionTitle} title={row.resumeId ? 'Replace resume' : 'Upload resume'} description={row.candidateName}
    width="min(500px, 100vw)" closable={!busy} maskClosable={!busy && !file} keyboard={!busy} onClose={onClose}
    footer={<div className="recruitment-q-editor-footer">
      <Button disabled={busy} onClick={onClose}>Cancel</Button>
      <Button type="primary" disabled={!file} loading={busy} onClick={() => void upload()}>{row.resumeId ? 'Replace resume' : 'Upload resume'}</Button>
    </div>}>
    <div className="q-profile-check">
      <section className="recruitment-q-editor-section">
        {row.hasProfileDraft && <Alert type="info" showIcon message={row.resumeId
          ? 'This replaces the current resume for this application. The saved profile draft is kept.'
          : 'Optional. ATS will reassess this application once it can read the PDF. Your profile draft is kept.'} />}
        <label>Resume (PDF)<input type="file" disabled={busy} accept=".pdf,application/pdf"
          onChange={event => { setError(''); setFile(event.target.files?.[0]) }} /></label>
        {busy && <Progress percent={percent} />}
        {error && <Alert type="error" showIcon message={error} />}
      </section>
    </div>
  </RecruitmentQEditorDrawer>
}
