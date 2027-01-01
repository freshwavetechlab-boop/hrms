import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Form, Input, InputNumber, Modal, Space, Spin, Tag } from 'antd'
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined, CloseOutlined, FileSearchOutlined, ReloadOutlined, SplitCellsOutlined } from '@ant-design/icons'
import { getJsonResult } from '../../services/apiClient'
import { openAttachmentWithTicket } from '../../services/attachmentService'
import { getApplicationEligibilityReview, overrideApplicationScore, saveApplicationEligibilityReview } from '../../services/recruitmentTalentService'
import type { RecruitmentApplicationListRow, RecruitmentApplicationScore, RecruitmentCandidateApplication, RecruitmentCandidateDetail } from '../../types/payroll'
import type { EligibilityReviewContext, EligibilityReviewDecision, EligibilityReviewItem, SaveEligibilityReview } from '../../types/recruitmentEligibilityReview'
import RecruitmentAtsScoreDetails, { RecruitmentAtsAssessmentHeader } from '../RecruitmentAtsScoreDetails'
import RecruitmentEligibilityBadge from '../RecruitmentEligibilityBadge'
import RecruitmentExperienceInput from '../RecruitmentExperienceInput'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQAtsComparison from './RecruitmentQAtsComparison'

const CandidateInterviewReview = lazy(() => import('../CandidateInterviewReview'))
type Pending = { dirty: boolean; busy: boolean }
type Assessment = {
  detail: RecruitmentCandidateDetail
  application: RecruitmentCandidateApplication
  scores: RecruitmentApplicationScore[]
}
type EvidenceUpdate = Pick<SaveEligibilityReview, 'decisions' | 'experienceChanged' | 'verifiedExperienceMonths' | 'experienceEvidence' | 'runAtsOnly'>
type Props = {
  row: RecruitmentApplicationListRow
  mode: 'score' | 'review'
  canOverride: boolean
  canPreviewResume: boolean
  canReviewRounds: boolean
  onChanged: () => void | Promise<void>
  onClose: () => void
  onPendingChange?: (pending: Pending) => void
  children?: ReactNode
}

const scoreText = (score?: number | null) => score == null ? 'Pending' : Number(score.toFixed(2)).toString()

function reviewed(item: EligibilityReviewItem) {
  return Boolean(item.review && item.review.decision !== 'Pending')
}

function shownResumeEvidence(item: EligibilityReviewItem, score?: RecruitmentApplicationScore) {
  const excerpt = item.evidence?.trim()
  if (!excerpt || excerpt.length < 8 || !item.key.startsWith('skill:')) return ''
  // The checklist also contains explanatory text. Only use a matching, substantive resume excerpt.
  const match = score?.skillMatches?.some(skill => {
    const label = 'Mandatory skill: ' + skill.skillName
    return skill.skillType === 'Required' && (item.requirement === label || item.requirement.startsWith(label + ' — minimum '))
      && ['Matched', 'Partial'].includes(skill.matchStatus) && skill.matchedTerm?.trim()
      && skill.evidenceExcerpt?.trim() === excerpt
  })
  return match ? ('Reviewer confirmed the displayed resume evidence: ' + excerpt).slice(0, 400) : ''
}

function currentAssessmentScore(scores: RecruitmentApplicationScore[], review?: EligibilityReviewContext | null) {
  return scores.find(item => item.isCurrent && item.id === review?.scoreId) ?? scores.find(item => item.isCurrent)
}

export default function RecruitmentQAtsReview({ row, mode, canOverride, canPreviewResume, canReviewRounds, onChanged, onClose, onPendingChange, children }: Props) {
  const { id, candidateId, clientId } = row
  const [assessment, setAssessment] = useState<Assessment>()
  const [review, setReview] = useState<EligibilityReviewContext | null>(null)
  const [showOverride, setShowOverride] = useState(mode === 'score')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [showInterviews, setShowInterviews] = useState(false)
  const [selectedItem, setSelectedItem] = useState<string>()
  const [skipped, setSkipped] = useState<string[]>([])
  const [experienceDraft, setExperienceDraft] = useState<{ months: number | null }>()
  const [manualScore, setManualScore] = useState<number | null>()
  const [reason, setReason] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'score' | 'evidence' | 'recalculate' | null>(null)
  const [error, setError] = useState('')
  const [reviewError, setReviewError] = useState('')
  const [notice, setNotice] = useState('')
  const [scoringProblem, setScoringProblem] = useState('')
  const [confirmBeforeRetry, setConfirmBeforeRetry] = useState(false)
  const loadRequest = useRef<AbortController | null>(null)
  const saving = useRef(false)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const focusReview = useRef(false)
  const [dialog, dialogHolder] = Modal.useModal()

  const load = useCallback(async (confirmedReview?: EligibilityReviewContext) => {
    loadRequest.current?.abort()
    const request = new AbortController()
    loadRequest.current = request
    setLoading(true)
    setError('')
    setReviewError('')
    try {
      const [profile, checklist] = await Promise.all([
        getJsonResult<RecruitmentCandidateDetail | null>('/api/recruitment/candidates/' + candidateId, null,
          { signal: request.signal, loader: false, toast: false }),
        confirmedReview ? null : getApplicationEligibilityReview(id, request.signal),
      ])
      if (request.signal.aborted) return
      const application = profile.data?.candidate.id === candidateId &&
        profile.data.applications.find(item => item.id === id && item.clientId === clientId && item.candidateId === candidateId)
      if (!profile.ok || !profile.data || !application) {
        setAssessment(undefined)
        setReview(null)
        setError(profile.error || 'This application could not be loaded. Refresh to check the latest assessment.')
        return
      }
      const scores = profile.data.scores.filter(item => item.applicationId === id)
      const context = confirmedReview?.applicationId === id ? confirmedReview
        : checklist?.ok && checklist.data?.applicationId === id ? checklist.data : null
      setAssessment({ application, scores, detail: profile.data })
      setReview(context)
      if (!context) setReviewError(checklist?.error || 'The eligibility checklist could not be loaded.')
      if (context) setConfirmBeforeRetry(false)
    } catch {
      if (!request.signal.aborted) {
        setAssessment(undefined)
        setReview(null)
        setError('The assessment could not be loaded. Try refreshing it.')
      }
    } finally {
      if (!request.signal.aborted) setLoading(false)
    }
  }, [candidateId, clientId, id])

  useEffect(() => {
    void load()
    return () => loadRequest.current?.abort()
  }, [load])

  const current = currentAssessmentScore(assessment?.scores ?? [], review)
  const importedScore = !current && !row.atsOverridden ? row.importedAtsScore : null
  const currentScore = current?.overrideScore ?? current?.totalScore ?? null
  const score = manualScore === undefined ? currentScore : manualScore
  const stage = assessment?.application.currentStage || row.currentStage
  const locked = /^(?:rejected|withdrawn|joined|hired|not selected)$|^offer/i.test(stage)
  const checklistStale = Boolean(review?.scoreIsStale || review?.scoreId && review.scoreId !== current?.id)
  const canEdit = canOverride && Boolean(current) && !locked && !checklistStale && !scoringProblem && !confirmBeforeRetry
  const canReviewEvidence = canEdit && Boolean(review?.scoreId && review.resumeId)
  const items = review?.items ?? []
  const eligibleForReview = items.filter(item => item.canReview || item.canWaive)
  const queue = eligibleForReview.filter(item => item.status !== 'Met' && !reviewed(item))
  const skippedCount = queue.filter(item => skipped.includes(item.key)).length
  const active = canReviewEvidence ? eligibleForReview.find(item => item.key === selectedItem)
    ?? queue.find(item => !skipped.includes(item.key)) : undefined
  const completed = items.filter(reviewed)
  const remaining = items.filter(item => item.key !== active?.key && !reviewed(item)
    && (item.status === 'Met' || !canReviewEvidence || !item.canReview && !item.canWaive))
  const evidenceDirty = Boolean(experienceDraft)
  const overrideDirty = showOverride && canEdit && (score !== currentScore || Boolean(reason.trim()))
  const validScore = score != null && Number.isFinite(score) && score >= 0 && score <= 100 && Boolean(reason.trim())
  const dirty = evidenceDirty || showOverride && (manualScore !== undefined && manualScore !== currentScore || Boolean(reason.trim()))
  const fieldsDisabled = Boolean(busy) || loading
  useEffect(() => { onPendingChange?.({ dirty, busy: Boolean(busy) }) }, [dirty, busy, onPendingChange])
  useEffect(() => {
    if (fieldsDisabled || !focusReview.current) return
    focusReview.current = false
    reviewHeading.current?.focus({ preventScroll: true })
  }, [active?.key, fieldsDisabled])

  function close() {
    if (saving.current) return
    if (!dirty) { onClose(); return }
    dialog.confirm({ title: 'Discard unsaved ATS changes?', okText: 'Discard changes', cancelText: 'Keep editing', onOk: onClose })
  }

  async function refreshAfterSave(confirmedReview?: EligibilityReviewContext) {
    await load(confirmedReview)
    void Promise.resolve().then(onChanged).catch(() => setNotice('Saved. Refresh the candidate list to see the latest score.'))
  }

  async function saveScore() {
    if (!canEdit || !current || !overrideDirty || !validScore || score == null || saving.current || loading || evidenceDirty) return
    saving.current = true
    setBusy('score')
    setError('')
    setNotice('')
    try {
      const response = await overrideApplicationScore(current.id, score, reason.trim(), true)
      if (!response.ok || !response.data) { setError(response.error || 'The score could not be confirmed. Refresh the assessment before retrying.'); return }
      setNotice('Score override saved. The pipeline step stays the same.')
      setManualScore(undefined)
      setReason('')
      await refreshAfterSave()
    } catch { setError('The score could not be confirmed. Refresh the assessment before retrying.') }
    finally { saving.current = false; setBusy(null) }
  }

  async function saveEvidence(update: Partial<EvidenceUpdate>) {
    if (!canOverride || locked || !review?.resumeId || saving.current || loading || confirmBeforeRetry
      || (update.runAtsOnly ? evidenceDirty : !canReviewEvidence)) return
    saving.current = true
    setBusy(update.runAtsOnly ? 'recalculate' : 'evidence')
    setError('')
    setNotice('')
    try {
      const response = await saveApplicationEligibilityReview(id, {
        expectedResumeId: review.resumeId, expectedScoreId: review.scoreId, requirementsHash: review.requirementsHash,
        decisions: [], experienceChanged: false, experienceEvidence: '', runAtsOnly: false, ...update,
      })
      if (!response.ok || !response.data) {
        if (/assessment.*changed|resume.*changed|jd.*changed/i.test(response.error || '')) setReview(previous => previous && { ...previous, scoreIsStale: true })
        if (!response.status || response.status >= 500) setConfirmBeforeRetry(true)
        setError(response.error || 'Evidence could not be saved. Check the latest assessment before retrying.')
        return
      }
      setExperienceDraft(undefined)
      setSelectedItem(undefined)
      setScoringProblem(response.data.scoringError || '')
      if (!response.data.scoringError) {
        focusReview.current = Boolean(!update.runAtsOnly)
        setNotice(update.runAtsOnly ? 'ATS recalculated.' : 'Decision saved and ATS recalculated.')
      }
      await refreshAfterSave(response.data.review)
    } catch {
      setConfirmBeforeRetry(true)
      setError('The review could not be confirmed. Refresh the assessment before retrying.')
    }
    finally { saving.current = false; setBusy(null) }
  }

  function reload() {
    if (!evidenceDirty) { void load(); return }
    dialog.confirm({ title: 'Refresh and discard unsaved evidence edits?', okText: 'Refresh assessment', cancelText: 'Keep editing',
      onOk: () => {
        setExperienceDraft(undefined)
        return load()
      } })
  }

  const reasons = [...new Set(review?.reasons ?? assessment?.application.eligibilityReasons ?? current?.eligibilityReasons ?? [])]
    .filter(value => !items.some(item => item.requirement === value))
  const scoreFactors = (current?.components ?? []).filter(item => item.awardedScore < item.maximumScore)
    .sort((a, b) => (b.maximumScore - b.awardedScore) - (a.maximumScore - a.awardedScore))

  function saveDecision(decision: EligibilityReviewDecision) {
    const note = decision.note.trim()
    if (decision.decision !== 'Pending' && note.length < 8) return
    void saveEvidence({ decisions: [{ ...decision, note }] })
  }

  function startExperience() {
    setExperienceDraft({ months: review?.verifiedExperienceMonths ?? review?.parsedExperienceMonths ?? null })
  }

  function experienceForm() {
    if (!experienceDraft) return null
    const valid = experienceDraft.months != null && Number.isInteger(experienceDraft.months)
      && experienceDraft.months >= 0 && experienceDraft.months <= 960
    return <Form layout="vertical" disabled={fieldsDisabled} className="recruitment-q-editor-grid"
      onFinish={() => { if (valid) void saveEvidence({ experienceChanged: true, verifiedExperienceMonths: experienceDraft.months,
        experienceEvidence: 'Reviewer confirmed a verified total experience of ' + experienceDraft.months + ' months.' }) }}>
      <Form.Item label="Verified experience" required><RecruitmentExperienceInput unit="months" aria-label="Verified experience in months" autoFocus value={experienceDraft.months} min={0} max={960} precision={0}
        onChange={value => setExperienceDraft({ ...experienceDraft, months: value })} /></Form.Item>
      <div className="recruitment-q-ats-choices recruitment-q-editor-wide"><Button htmlType="submit" type="primary" disabled={!valid} loading={busy === 'evidence'}>Confirm verified experience</Button>
        <Button onClick={() => setExperienceDraft(undefined)}>Cancel</Button></div>
    </Form>
  }

  function requirement(item: EligibilityReviewItem, activeReview = false) {
    const waived = item.review?.decision === 'Waived'
    const savedExcerpt = activeReview ? shownResumeEvidence(item, current) : ''
    const isMinimumExperience = item.key === 'experience:minimum'
    return <section key={item.key} className={activeReview ? 'recruitment-q-ats-requirement recruitment-q-ats-active-review' : 'recruitment-q-ats-requirement'}>
      <header><strong>{item.requirement}</strong>
        <Tag color={waived ? 'gold' : item.status === 'Met' ? 'green' : item.status === 'NotMet' ? 'red' : 'gold'}>
          {waived ? 'Exception approved' : item.status === 'Met' ? 'Met' : item.status === 'NotMet' ? 'Not met' : 'Needs review'}
        </Tag></header>
      {item.evidence && <p className="recruitment-q-editor-meta">{item.evidence}</p>}
      {item.review?.reviewerName && <p className="recruitment-q-editor-meta">Reviewed by {item.review.reviewerName}{item.review.note ? ' · ' + item.review.note : ''}</p>}
      {!activeReview && canReviewEvidence && (item.canReview || item.canWaive) &&
        <Button size="small" disabled={fieldsDisabled || evidenceDirty} onClick={() => { focusReview.current = true; setSelectedItem(item.key) }}>Review again</Button>}
      {activeReview && (isMinimumExperience && experienceDraft ? experienceForm() : <div className="recruitment-q-ats-choices">
        {item.canReview && <Button type="primary" icon={<CheckOutlined />} disabled={fieldsDisabled || evidenceDirty}
          onClick={() => saveDecision({ key: item.key, decision: 'Verified',
            note: savedExcerpt || 'Reviewer confirmed that they verified this requirement separately.' })}>
          {savedExcerpt ? 'Confirm shown evidence' : 'Confirm verified separately'}
        </Button>}
        {item.canReview && <Button danger icon={<CloseOutlined />} disabled={fieldsDisabled || evidenceDirty}
          onClick={() => saveDecision({ key: item.key, decision: 'NotMet', note: 'Reviewer confirmed that the application does not meet this requirement.' })}>Does not meet</Button>}
        {isMinimumExperience && <Button disabled={fieldsDisabled || evidenceDirty} onClick={startExperience}>Correct experience</Button>}
        {item.canWaive && <Button disabled={fieldsDisabled || evidenceDirty}
          onClick={() => saveDecision({ key: item.key, decision: 'Waived',
            note: 'Reviewer explicitly approved an exception to this requirement for this application.' })}>Approve exception</Button>}
        {reviewed(item)
          ? <Button disabled={fieldsDisabled || evidenceDirty} onClick={() => saveDecision({ key: item.key, decision: 'Pending', note: '' })}>Reopen requirement</Button>
          : <Button icon={<ArrowRightOutlined />} disabled={fieldsDisabled || evidenceDirty} onClick={() => {
            focusReview.current = true
            setSkipped(previous => [...new Set([...previous, item.key])])
            setSelectedItem(undefined)
          }}>Review later</Button>}
      </div>)}
    </section>
  }

  const hasRounds = canReviewRounds && assessment && (row.hasPriorInterview || row.activeInterviewId ||
    assessment.detail.interviews.some(round => round.applicationId === id && round.clientId === clientId))
  const reviewing = Boolean(showInterviews && hasRounds)
  return <RecruitmentQEditorDrawer open width={reviewing ? 'min(1280px, 100vw)' : comparing ? 'min(1500px, 100vw)' : 'min(1040px, 100vw)'}
    eyebrow={reviewing ? 'Interview review' : comparing ? 'ATS comparison' : 'Candidates / ATS'}
    title={reviewing || comparing ? row.candidateName : mode === 'review' ? 'Review ATS assessment' : 'ATS score and evidence'}
    description={(reviewing || comparing ? [row.positionTitle, row.applicationCode, stage] : [row.candidateName, row.positionTitle]).filter(Boolean).join(' · ')}
    className={comparing && !reviewing ? 'recruitment-q-ats-drawer is-comparing' : 'recruitment-q-ats-drawer'}
    extra={assessment && <Space wrap>
      {hasRounds && <Button disabled={fieldsDisabled} icon={reviewing ? <ArrowLeftOutlined /> : <FileSearchOutlined />}
        onClick={() => setShowInterviews(!reviewing)}>{reviewing ? comparing ? 'Back to comparison' : 'Back to assessment' : 'Interview review'}</Button>}
      {!reviewing && <Button type={comparing ? 'default' : 'primary'} disabled={fieldsDisabled}
        icon={comparing ? <ArrowLeftOutlined /> : <SplitCellsOutlined />} onClick={() => setComparing(value => !value)}>
        {comparing ? 'Back to assessment' : 'View comparison'}
      </Button>}
    </Space>}
    onClose={close} closable={!busy} maskClosable={false} keyboard={!busy}
    footer={!reviewing && !comparing && <div className="recruitment-q-editor-footer"><Button onClick={close} disabled={Boolean(busy)}>Close</Button>
      {showOverride && canEdit && <Button type="primary" loading={busy === 'score'} disabled={!overrideDirty || !validScore || fieldsDisabled || evidenceDirty}
        onClick={() => void saveScore()}>Save score override</Button>}
    </div>}>
    {dialogHolder}
    {reviewing && assessment && <Suspense fallback={<Spin aria-label="Loading interview review" />}>
      <CandidateInterviewReview inline clientId={clientId} applicationId={id} candidateId={candidateId}
        initialInterviewId={row.activeInterviewId ?? undefined} detail={assessment.detail} />
    </Suspense>}
    {!reviewing && comparing && assessment && <RecruitmentQAtsComparison row={row} score={current} importedScore={importedScore}
      application={assessment.application} candidate={assessment.detail.candidate} resumes={assessment.detail.resumes}
      review={review} stale={checklistStale} canPreviewResume={canPreviewResume} />}
    <div className="recruitment-q-editor-stack" hidden={comparing || reviewing}>
      {assessment && (current
        ? <RecruitmentAtsAssessmentHeader score={current} application={assessment.application} compact>
          {current.overrideScore != null && <Tag>Calculated {scoreText(current.totalScore)} / 100</Tag>}
          {stage && <Tag>Pipeline step · {stage}</Tag>}
        </RecruitmentAtsAssessmentHeader>
        : <section className="recruitment-q-ats-metrics" aria-label="Current ATS assessment">
          <div><span>{importedScore != null ? 'Imported ATS score' : 'ATS score'}</span><strong>{loading ? 'Loading…' : scoreText(importedScore)}</strong></div>
          <div><span>Eligibility</span><RecruitmentEligibilityBadge row={assessment.application} /></div>
          <div><span>Pipeline step</span><strong>{stage || '—'}</strong></div>
        </section>)}
      {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={reload} disabled={fieldsDisabled}>Refresh</Button>} />}
      {scoringProblem && <Alert type="warning" showIcon message={scoringProblem} />}
      {notice && <Alert type="info" showIcon message={notice} />}
      {loading && !assessment && <Spin aria-label="Loading ATS assessment" />}
      {assessment && <>
        <div className="recruitment-q-ats-workbench">
          <section className="recruitment-q-editor-section">
            <header className="recruitment-q-ats-section-title"><h2 ref={reviewHeading} tabIndex={-1}>Review mandatory requirements</h2>
              {queue.length > 0 && <Tag color="gold">{queue.length} to review</Tag>}
            </header>
            {reviewError && <Alert type="warning" showIcon message={reviewError} action={<Button size="small" onClick={reload} disabled={fieldsDisabled}>Retry</Button>} />}
            {review && (checklistStale || !review.scoreId) && <Alert type="warning" showIcon
              message={checklistStale ? 'Checklist and current resume or job requirements differ.' : 'No current ATS score for this resume.'}
              description={review.resumeId ? 'Recalculate ATS before reviewing individual requirements.' : 'Attach a resume before running ATS.'} />}
            {review?.resumeId ? <div className="recruitment-q-ats-tools">
              {canPreviewResume && review.attachmentPublicId && <Button icon={<FileSearchOutlined />} size="small"
                onClick={() => void openAttachmentWithTicket(review.attachmentPublicId!, 'Preview')}>View source resume</Button>}
              {canOverride && !locked && <Button icon={<ReloadOutlined />} size="small" loading={busy === 'recalculate'}
                disabled={fieldsDisabled || evidenceDirty || confirmBeforeRetry} onClick={() => void saveEvidence({ runAtsOnly: true })}>Recalculate ATS</Button>}
            </div> : null}
            {reasons.length > 0 && <ul className="recruitment-q-ats-reasons">{reasons.map(value => <li key={value}>{value}</li>)}</ul>}
            {active && requirement(active, true)}
            {!active && canReviewEvidence && !queue.length && <p className="recruitment-q-editor-meta">No more decisions to review.</p>}
            {canReviewEvidence && skippedCount > 0 && <Button size="small" disabled={fieldsDisabled || evidenceDirty}
              onClick={() => { focusReview.current = true; setSkipped([]); setSelectedItem(undefined) }}>Review skipped ({skippedCount})</Button>}
            {completed.some(item => item.key !== active?.key) && <details className="recruitment-q-ats-disclosure">
              <summary>Reviewed decisions ({completed.filter(item => item.key !== active?.key).length})</summary>
              {completed.filter(item => item.key !== active?.key).map(item => requirement(item))}
            </details>}
            {remaining.length > 0 && <details className="recruitment-q-ats-disclosure" open={!canReviewEvidence && !scoringProblem}>
              <summary>Other requirements ({remaining.length})</summary>{remaining.map(item => requirement(item))}
            </details>}
            {review && canReviewEvidence && active?.key !== 'experience:minimum' && <details className="recruitment-q-ats-disclosure">
              <summary>Verified experience{review.verifiedExperienceMonths != null ? ' · ' + review.verifiedExperienceMonths + ' months' : ''}</summary>
              <p className="recruitment-q-editor-meta">JD minimum: {review.requiredExperienceRange || 'None'} · Recorded: {review.parsedExperienceMonths == null ? 'Unknown' : review.parsedExperienceMonths + ' months'}</p>
              {experienceDraft ? experienceForm() : <div className="recruitment-q-ats-choices">
                <Button size="small" onClick={startExperience} disabled={fieldsDisabled || evidenceDirty}>Correct experience</Button>
                {review.verifiedExperienceMonths != null && <Button size="small" disabled={fieldsDisabled || evidenceDirty}
                  onClick={() => void saveEvidence({ experienceChanged: true, verifiedExperienceMonths: null })}>Use recorded experience</Button>}
              </div>}
            </details>}
            {scoreFactors.length > 0 && <details className="recruitment-q-ats-disclosure" open>
              <summary>Score breakdown · {scoreFactors.length} scoring factors below their maximum</summary>
              <dl className="recruitment-q-ats-factors">{scoreFactors.map(factor => <div key={factor.id}>
                <dt>{factor.criterionLabel} <strong>{scoreText(factor.awardedScore)} / {scoreText(factor.maximumScore)}</strong></dt>
                {factor.evidenceSummary && <dd>{factor.evidenceSummary}</dd>}
              </div>)}</dl>
            </details>}
          </section>
          <div className="recruitment-q-editor-stack">
            <section className="recruitment-q-editor-section">
              <header className="recruitment-q-ats-section-title"><h2>{importedScore != null ? 'Imported ATS score' : 'Proposed ATS score'}</h2>
                {!showOverride && canEdit && <Button size="small" onClick={() => setShowOverride(true)}>Manual override</Button>}</header>
              <div className="recruitment-q-ats-proposed-score" aria-live="polite">
                <strong>{scoreText(current?.totalScore ?? importedScore)}</strong>{(current || importedScore != null) && <span>/ 100</span>}
                {(busy === 'evidence' || busy === 'recalculate') && <Spin size="small" aria-label="Recalculating ATS" />}
              </div>
              {importedScore != null && <p className="recruitment-q-editor-meta">This score came from the bulk candidate workbook.</p>}
              {showOverride && (canEdit || manualScore !== undefined || Boolean(reason.trim())) &&
                <Form layout="vertical" disabled={fieldsDisabled || !canEdit} className="recruitment-q-editor-grid" onFinish={() => void saveScore()}>
                  <Form.Item label="Manual override score" required className="recruitment-q-editor-wide" htmlFor="recruitment-q-ats-override-score">
                    <InputNumber id="recruitment-q-ats-override-score" min={0} max={100} precision={2} value={score} onChange={setManualScore} />
                  </Form.Item>
                  <Form.Item label="Reason for changing the score" required className="recruitment-q-editor-wide" htmlFor="recruitment-q-ats-override-reason">
                    <Input.TextArea id="recruitment-q-ats-override-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} rows={3} />
                  </Form.Item>
                </Form>}
              {locked && <p className="recruitment-q-editor-meta">Score editing is closed at the {stage} step.</p>}
            </section>
            {children && <section className="recruitment-q-editor-section"><h2>Next step</h2>
              <fieldset disabled={dirty || fieldsDisabled}>{children}</fieldset></section>}
          </div>
        </div>
        <details className="recruitment-q-editor-section recruitment-q-ats-history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
          <summary>Assessment history and full score evidence</summary>
          {historyOpen && <RecruitmentAtsScoreDetails display="inline" scores={assessment.scores} applications={[assessment.application]}
            featuredScoreId={current?.id} showEligibilityReview={false} />}
        </details>
      </>}
    </div>
  </RecruitmentQEditorDrawer>
}

