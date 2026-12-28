import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { EditOutlined, EnvironmentOutlined, MailOutlined, PhoneOutlined, PrinterOutlined, UploadOutlined } from '@ant-design/icons'
import { getJsonResult } from '../../services/apiClient'
import { profileScorePending, type ProfileResumeDraft, type QuickProfile } from '../../services/quickProfile'
import type { RecruitmentApplicationListRow } from '../../types/payroll'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import { apiUtcDate } from '../../utils/apiDateTime'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import styles from './RecruitmentQDraftResume.css?inline'

type Preview = { draft: ProfileResumeDraft; company?: string }
type Props = {
  row: RecruitmentApplicationListRow
  saved?: Preview
  onClose: () => void
  onEdit?: () => void
  onUpload?: () => void
}

// Print only the document, keeping recruiter-only ATS details and the underlying workspace out of the PDF.
function printResume(sheet: HTMLElement, name: string) {
  const frame = document.createElement('iframe')
  frame.title = 'Print resume'
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:1100px;border:0'
  document.body.append(frame)
  const doc = frame.contentDocument
  const win = frame.contentWindow
  if (!doc || !win) { frame.remove(); return }
  const style = doc.createElement('style')
  style.textContent = styles
  doc.head.append(style)
  doc.title = name + ' - FrevOne resume draft'
  doc.body.append(sheet.cloneNode(true))
  win.addEventListener('afterprint', () => frame.remove(), { once: true })
  win.focus()
  win.print()
}

export default function RecruitmentQDraftResume({ row, saved, onClose, onEdit, onUpload }: Props) {
  const [preview, setPreview] = useState(saved)
  const [error, setError] = useState('')
  const sheet = useRef<HTMLElement>(null)
  useEffect(() => {
    if (saved) return
    const controller = new AbortController()
    void getJsonResult<QuickProfile | null>('/api/recruitment/applications/' + row.id + '/quick-profile', null,
      { loader: false, toast: false, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data?.draft) setPreview({ draft: result.data.draft, company: result.data.company })
      else setError(result.error || 'No saved draft for this application.')
    }).catch(() => { if (!controller.signal.aborted) setError('Could not load this resume draft. Please reopen it.') })
    return () => controller.abort()
  }, [row.id, saved])
  const draft = preview?.draft
  const a = draft?.answers
  const name = row.candidateName
  const initials = name.trim().split(/\s+/).filter((_, i, all) => i === 0 || i === all.length - 1).map(word => word[0]).join('').toUpperCase()
  const months = a?.experienceMonths
  const experience = months == null ? '' : [months >= 12 && Math.floor(months / 12) + (months < 24 ? ' year' : ' years'),
    (months % 12 > 0 || !months) && months % 12 + (months % 12 === 1 ? ' month' : ' months')].filter(Boolean).join(' ')
  return <RecruitmentQEditorDrawer open eyebrow={row.positionTitle} title="Resume draft" description={name}
    width="min(880px, 100vw)" onClose={onClose} footer={<div className="recruitment-q-editor-footer">
      {onEdit && <Button className="q-draft-edit" icon={<WorkspaceIcon icon="Drafts"><EditOutlined /></WorkspaceIcon>} onClick={onEdit}>Review answers</Button>}
      {onUpload && <Button icon={<UploadOutlined />} onClick={onUpload}>{row.resumeId ? 'Replace original' : 'Upload original'}</Button>}
      <Button type="primary" disabled={!draft} icon={<PrinterOutlined />} onClick={() => sheet.current && printResume(sheet.current, name)}>Print / Save PDF</Button>
    </div>}>
    <style>{styles}</style>
    {error ? <Alert type="error" showIcon message={error} /> : !draft || !a ? <Spin aria-label="Loading resume draft" /> : <>
      <div className="q-draft-score">
        {draft.score != null && <strong>{Math.round(draft.score)}<small>/100</small></strong>}
        <div><b className="q-draft-label"><WorkspaceIcon icon="employeeId" />Profile ATS · {draft.profileName}</b>
          <p>{profileScorePending(row) ? 'Scoring the uploaded resume. Your profile draft is kept.'
            : row.resumeId && row.profileAtsScore == null && row.atsScore != null ? 'This is the earlier profile assessment. The current ATS score is shown in Candidates.'
            : row.resumeId ? 'The uploaded resume has no current score. You can retry scoring or replace the PDF.'
            : draft.score == null ? 'Draft saved without a score. Check the active scoring settings and job criteria.'
              : 'Based on confirmed answers. Skipped requirements earn no points.'}</p>
          {!!draft.components.length && <details><summary>Score breakdown</summary>
            {draft.components.map((part, i) => <div key={i}><span>{part.label}{!part.answered && ' · Unconfirmed'}</span>
              <b>{part.credit} / {part.weight}</b></div>)}
            <p>Points earned are scaled to 100 using the applicable job weights.</p>
          </details>}
        </div>
      </div>
      <article className="q-draft-sheet" ref={sheet}>
        <header><div className="q-draft-monogram" aria-hidden="true">{initials}</div>
          <div><small>FrevOne &nbsp; / &nbsp; RESUME DRAFT</small><h2>{name}</h2>
            {(a.title || preview?.company) && <p>{[a.title, preview?.company].filter(Boolean).join(' · ')}</p>}</div>
        </header>
        <div className="q-draft-contact">
          {row.candidateEmail && <span><MailOutlined />{row.candidateEmail}</span>}
          {row.candidatePhone && <span><PhoneOutlined />{row.candidatePhone}</span>}
          {a.location && <span><EnvironmentOutlined />{a.location}</span>}
        </div>
        <div className="q-draft-body">
          <section><h3>Application</h3><strong>{row.positionTitle}</strong></section>
          {experience && <section><h3>Experience</h3><strong>{experience}</strong></section>}
          {!!a.skills?.length && <section className="q-draft-wide"><h3>Skills</h3>
            <div>{a.skills.map(skill => <span key={skill}>{skill}</span>)}</div></section>}
          {a.qualification && <section><h3>Education</h3><strong>{a.qualification}</strong></section>}
          {a.noticeDays != null && <section><h3>Availability</h3><strong>{a.noticeDays ? a.noticeDays + (a.noticeDays === 1 ? ' day of notice' : ' days of notice') : 'Immediate'}</strong></section>}
          {!!a.certifications?.length && <section className="q-draft-wide"><h3>Certifications</h3>
            {a.certifications.map(c => <p key={c}>{c}</p>)}</section>}
        </div>
        <footer><span>Prepared from the candidate profile and recruiter-confirmed answers</span>
          <time>{apiUtcDate(draft.reviewedAtUtc).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</time></footer>
      </article>
    </>}
  </RecruitmentQEditorDrawer>
}
