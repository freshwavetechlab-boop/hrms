import { useEffect, useState } from 'react'
import { Alert, Button, Empty, Spin, Tag } from 'antd'
import { DownloadOutlined, FileTextOutlined, RightOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import type { RecruitmentApplicationListRow, RecruitmentApplicationScore, RecruitmentCandidateApplication, RecruitmentCandidateDetail } from '../../types/payroll'
import type { EligibilityReviewContext } from '../../types/recruitmentEligibilityReview'
import { formatExperienceEquivalent } from '../../utils/recruitmentExperience'
import RecruitmentEligibilityBadge from '../RecruitmentEligibilityBadge'
import RecruitmentResumeFilePreview, { downloadRecruitmentResumeFile, loadRecruitmentResumeFile, resumeDownloadLabel, type RecruitmentResumeFile } from '../RecruitmentResumeFilePreview'
import './RecruitmentQAtsComparison.css'

type Props = Pick<RecruitmentCandidateDetail, 'candidate' | 'resumes'> & {
  row: RecruitmentApplicationListRow
  application: RecruitmentCandidateApplication
  score?: RecruitmentApplicationScore
  importedScore?: number | null
  canPreviewResume: boolean
  review: EligibilityReviewContext | null
  stale: boolean
}

// Use the Classic criterion chart's bands for visual emphasis only.
function scoreTone(percent: number | null) {
  if (percent == null) return 'neutral'
  if (percent >= 70) return 'high'
  return percent >= 45 ? 'medium' : 'low'
}

function ScoreBreakdown({ factors }: { factors: RecruitmentApplicationScore['components'] }) {
  return <section className="recruitment-q-comparison-scores" aria-label="Score breakdown">
    {factors.map(factor => {
      const { awardedScore, maximumScore, criterionLabel, evidenceSummary } = factor
      const percent = maximumScore > 0 ? Math.round(awardedScore / maximumScore * 100) : null
      const tone = scoreTone(percent)
      const metric = <>
        <span>{criterionLabel}</span>
        <span className="recruitment-q-comparison-track" aria-hidden="true">
          <span style={{ width: Math.min(100, Math.max(0, percent ?? 0)) + '%' }} />
        </span>
        <strong>{awardedScore} / {maximumScore}</strong>
        {evidenceSummary && <RightOutlined aria-hidden="true" />}
      </>
      return evidenceSummary ? <details key={factor.id} data-score={tone}>
        <summary>{metric}</summary>
        <p>{evidenceSummary}</p>
      </details> : <div key={factor.id} data-score={tone}>{metric}</div>
    })}
  </section>
}

export default function RecruitmentQAtsComparison({ row, application, candidate, resumes, score, importedScore, canPreviewResume, review, stale }: Props) {
  // An older assessment must be compared with its own resume, even after a replacement upload.
  const resumeId = score?.resumeId || application.resumeId || row.resumeId || review?.resumeId
  const resume = resumes?.find(item => item.id === resumeId)
  const publicId = resume?.attachmentAvailable === false ? null : resume?.attachmentPublicId
    || (review?.resumeId === resumeId && review?.attachmentPublicId)
    || (row.resumeId === resumeId && row.resumeAttachmentPublicId)
  const skills = score?.skillMatches ?? []
  const factors = score?.components ?? []
  const headline = score?.recommendation?.trim()
  const explanation = score?.explanationText?.trim() || ''
  // Scored applications often include both the headline and every reason in the explanation.
  const body = headline && explanation.startsWith(headline) ? explanation.slice(headline.length).replace(/^[.\s]+/, '') : explanation
  const reasons = score?.eligibilityReasons ?? application.eligibilityReasons ?? []
  const notes = [...new Set([body, ...reasons.filter(reason => reason !== headline && !explanation.includes(reason))].filter(Boolean))]
  const profile = [
    ['Current role', [candidate?.currentTitle, candidate?.currentCompany].filter(Boolean).join(' at ')],
    ['Experience', formatExperienceEquivalent(candidate?.totalExperienceMonths ?? row.candidateExperienceMonths, 'months')],
    ['Qualification', candidate?.highestQualification], ['Location', candidate?.currentLocation],
    ['Email', row.candidateEmail], ['Phone', row.candidatePhone],
  ].filter(([, value]) => value)

  return <div className="recruitment-q-comparison">
    <section className="recruitment-q-comparison-pane">
      <header>
        <h2><SafetyCertificateOutlined /> ATS evidence</h2>
        {score ? <RecruitmentEligibilityBadge row={{ ...score, atsScore: score.overrideScore ?? score.totalScore }} showScore />
          : importedScore != null && <Tag color="purple">{importedScore} / 100 · Imported</Tag>}
      </header>
      <div className="recruitment-q-comparison-evidence" tabIndex={0} aria-label="ATS evidence">
        {stale && <Alert type="warning" showIcon message="The resume or job requirements have changed since this assessment." />}
        {notes.length > 0 ? <details className="recruitment-q-comparison-notes">
          <summary>{headline || 'Assessment details'}<RightOutlined aria-hidden="true" /></summary>
          {notes.map(note => <p key={note}>{note}</p>)}
        </details> : headline && <strong>{headline}</strong>}
        {factors.length > 0 && <ScoreBreakdown factors={factors} />}
        {skills.map(skill => {
          const excerpt = skill.evidenceExcerpt || skill.matchedTerm
          const status = skill.matchStatus?.replace(/([a-z])([A-Z])/g, '$1 $2')
          const similarity = skill.semanticSimilarity > 0 ? Math.round(skill.semanticSimilarity * 100) : null
          return <article key={skill.id} data-match={skill.matchStatus}>
            <header>
              <strong>{skill.skillName}</strong>
              {similarity != null && <span data-score={scoreTone(similarity)}>Similarity {similarity}%</span>}
              <span>{status}</span>
            </header>
            {excerpt && (excerpt.length > 100 || excerpt.includes('\n'))
              ? <details><summary>Resume evidence <RightOutlined aria-hidden="true" /></summary><p>{excerpt}</p></details>
              : <p>{excerpt || 'No matching excerpt recorded.'}</p>}
          </article>
        })}
        {!skills.length && !factors.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={importedScore != null ? 'The workbook supplied this score without a skill breakdown.' : 'No skill breakdown has been recorded for this application.'} />}
      </div>
    </section>
    {canPreviewResume && publicId
      ? <ComparisonResume key={publicId} publicId={publicId} clientId={row.clientId}
        name={resume?.originalFileName || row.candidateName + ' resume'} text={resume?.parsedText} />
      : <section className="recruitment-q-comparison-pane">
        <header><h2><FileTextOutlined /> Candidate details</h2></header>
        <div className="recruitment-q-comparison-evidence">
          <p>{!canPreviewResume ? 'Your role does not include resume access.' : resumeId ? 'The resume for this assessment is unavailable.' : 'No resume is linked to this application.'}</p>
          <dl className="recruitment-q-ats-factors">{profile.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        </div>
      </section>}
  </div>
}

function ComparisonResume({ publicId, clientId, name, text }: { publicId: string; clientId: number; name: string; text?: string }) {
  const [file, setFile] = useState<RecruitmentResumeFile>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const original = await loadRecruitmentResumeFile(publicId, name, controller.signal, clientId)
      if (!controller.signal.aborted) setFile(original)
    }
    void load().catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'The resume could not be opened.')
    })
    return () => controller.abort()
  }, [clientId, name, publicId, retry])

  return <section className="recruitment-q-comparison-pane">
    <header>
      <h2><FileTextOutlined /> Resume</h2>
      {file && <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadRecruitmentResumeFile(file)}>{resumeDownloadLabel(file)}</Button>}
    </header>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => {
      setError('')
      setRetry(value => value + 1)
    }}>Retry</Button>} />}
    {!file && !error && <Spin aria-label="Opening resume" />}
    {file && (file.format === 'download' && text?.trim()
      ? <div className="recruitment-q-comparison-evidence"><strong>Extracted resume text</strong><p>{text}</p></div>
      : <RecruitmentResumeFilePreview file={file} />)}
  </section>
}
