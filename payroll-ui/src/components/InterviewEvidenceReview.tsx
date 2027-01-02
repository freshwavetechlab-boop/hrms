import { useEffect, useRef, useState, type ReactNode } from 'react'
import { HistoryOutlined, LeftOutlined, RightOutlined, ReloadOutlined } from '@ant-design/icons'
import type { InterviewRecording, InterviewSessionClient } from '../services/internalInterviewService'
import { buildInterviewReport, type InterviewReportRow, type ReviewState } from '../services/interviewReviewEvidence'
import { validInterviewChoices } from '../services/interviewChoices'
import { InterviewActivitySummary, SessionActivity } from './InterviewActivitySummary'
import { getInterviewFeedbackResult } from '../services/recruitmentTalentService'
import { panelRecommendationLabel } from '../services/recruitmentInterviewEligibility'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewEvent, InternalInterviewView, InternalInterviewContext, InterviewScorecard } from '../types/internalInterviews'
import type { RecruitmentInterviewFeedback } from '../types/payroll'
import { personName } from '../services/interviewParticipantHistory'
import InterviewRecordingReview from './InterviewRecordingReview'
import InterviewAnswerPlayback from './InterviewAnswerPlayback'
import './InterviewEvidenceReview.css'

type ReviewProps = {
  scorecardState?: { card?: InterviewScorecard; loading: boolean; error: string; refresh: () => void }
  onRetryRequested?: () => void
  preferRecording?: boolean
  context?: InternalInterviewContext | null
  client: InterviewSessionClient
  events: InternalInterviewEvent[]
  view: InternalInterviewView
  onError: (message: string) => void
  feedbackRevision: number
  feedbackLoading: boolean
  feedbackError: string
  onFeedback?: () => void
}
type Report = NonNullable<ReturnType<typeof buildInterviewReport>>
type Tab = 'answers' | 'summary' | 'scores' | 'panel' | 'replay' | 'transcript' | 'activity'
const labels: Record<string, string> = {
  interviewSummary: 'Interview summary', answerSummary: 'Answer summary', skillEvidence: 'Answer analysis',
  needsHumanReview: 'Check with the panel', inconsistency: 'Clarification needed', crossAnswerInconsistency: 'Compare these answers',
}
const status: Record<ReviewState, string> = {
  correct: 'Correct', incorrect: 'Incorrect',
  ready: 'Reviewed', clarify: 'Check with panel', manual: 'Manual review', failed: 'Review failed',
  unanswered: 'Unanswered', timedOut: 'Time expired', pending: 'FrevoPilot pending', live: 'Awaiting completion',
}
const reason: Partial<Record<ReviewState, string>> = {
  manual: 'No verifiable AI observation was returned. Review the submitted answer manually.',
  failed: 'FrevoPilot could not review this answer. Retry the review or assess the answer manually.',
  pending: 'Feedback will appear here when processing finishes.',
  live: 'FrevoPilot review runs after the interview ends.',
  unanswered: 'There is no submitted answer to evaluate.',
  timedOut: 'The answer window closed without a submission.',
}
const utc = (value: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')
const questionLabel = (row: InterviewReportRow) => row.parentNumber
  ? 'Follow-up to Q' + row.parentNumber : (row.choice ? 'MCQ · ' : '') + (row.skill || (row.question.source === 'panel' ? 'Panel question' : 'Question'))

function ChoiceDetail({ row }: { row: InterviewReportRow }) {
  const { question, answer, choice, expected } = row
  if (!choice) return null
  return <section className="ire-card">
    <h3><WorkspaceIcon icon="tasks"/>Answer key</h3>
    {validInterviewChoices(question.options) && <ol className="ire-choices">
      {question.options.map((option, i) => <li key={option} className={i === choice.correct ? 'correct' : i === choice.selected ? 'selected' : ''}>
        <b>{'ABCD'[i]}.</b><span>{option}</span>
        {i === choice.selected && <strong>Candidate choice</strong>}
        {i === choice.correct && <strong>Correct answer</strong>}
      </li>)}
    </ol>}
    {choice.correct == null && <p>The saved answer key could not be verified.</p>}
    {answer ? <>
      {choice.selected == null && <p>Review the submitted answer manually. The recorded answer was “{answer.text}”.</p>}
      <small>{choice.feedback} Submitted at {utc(answer.createdAtUtc).toLocaleTimeString()}</small>
    </> : <p>{reason[row.state]}</p>}
    {expected && <div className="ire-observation"><b>Saved evaluation criteria</b><p>{expected}</p></div>}
  </section>
}

type Marks = InterviewScorecard['marks']
type Mark = NonNullable<Marks>['items'][number]
type AnswerProps = { row: InterviewReportRow; go: (id: number) => void; audio?: ReactNode; mark?: Mark }

function AnswerDetail({ row, go, audio, mark }: AnswerProps) {
  return <article className="ire-detail" aria-label={'Question ' + row.number}>
    <div className="ire-detail-meta">
      <b>Q{row.number} · {questionLabel(row)}</b>
      <span className={'ire-state ' + row.state}>{status[row.state]}</span>
    </div>
    <h2>{row.question.text}</h2>
    {mark && <div className="ire-verdict">
      <b>{mark.points == null ? 'Ungraded' : mark.points + ' / 4 · ' + gradeNames[mark.result]}</b>
      <span>Weight {mark.weight}</span>
      {mark.points == null && <span>{markExplanation(mark)}</span>}
    </div>}
    {row.choice ? <ChoiceDetail row={row}/> : <OpenAnswerDetail row={row} go={go} audio={audio}/>}
  </article>
}

function OpenAnswerDetail({ row, go, audio }: AnswerProps) {
  return <>
    <div className="ire-pair">
      <section className="ire-card ire-answer">
        <h3><WorkspaceIcon icon="contactMessage"/>Candidate answer</h3>
        {row.answer ? <><p>{row.answer.text}</p>{audio}<small>Submitted at {utc(row.answer.createdAtUtc).toLocaleTimeString()}</small></>
          : <p>{row.state === 'timedOut' ? 'Time expired before submission.' : 'No answer submitted.'}</p>}
      </section>
      <section className="ire-card ire-expected">
        <h3><WorkspaceIcon icon="mailRead"/>Expected answer</h3>
        {row.parentNumber && row.question.questionEventId &&
          <button type="button" className="ire-reference" onClick={() => go(row.question.questionEventId!)}>
            View main question Q{row.parentNumber}</button>}
        <p>{row.expected || 'No expected answer was saved for this question.'}</p>
        {row.expected && <small>{row.parentNumber ? 'Reference from the main question' : 'Saved for this interview'}</small>}
      </section>
    </div>
    <section className="ire-card ire-observations">
      <h3><WorkspaceIcon icon="pilot"/>FrevoPilot feedback <span className="ire-draft">Draft</span></h3>
      {!row.observations.length && <p>{reason[row.state]}</p>}
      {row.observations.map((item, index) => <div className="ire-observation" key={index}>
        <strong>{labels[item.kind]}</strong><p>{item.note}</p>
        <blockquote><b>From the answer</b>“{item.evidenceQuote}”</blockquote>
        {item.criterionQuote && <blockquote className="ire-criterion"><b>From the saved criteria</b>“{item.criterionQuote}”</blockquote>}
        {item.verificationQuestion && <p className="ire-verify"><b>Suggested panel question</b>{item.verificationQuestion}</p>}
      </div>)}
    </section>
  </>
}

function Questions({ rows, selectedId, go, audioClient, marks }: {
  rows: InterviewReportRow[]; selectedId?: number; go: (id: number) => void; audioClient?: InterviewSessionClient
  marks?: Marks
}) {
  const [filter, setFilter] = useState('all')
  const visible = rows.filter(row => {
    if (filter === 'mcq') return !!row.choice
    if (filter === 'unanswered') return !row.answer
    if (filter === 'attention') return ['failed', 'clarify', 'manual'].includes(row.state)
    return filter === 'all' || row.state === filter
  })
  const selected = Math.max(0, visible.findIndex(row => row.question.id === selectedId))
  const current = visible[selected]
  // Fetch the room index once for all questions. Refresh it if another answer arrives.
  const lastAnswer = rows.reduce((id, row) => row.choice ? id : Math.max(id, row.answer?.id ?? 0), 0)
  const [index, setIndex] = useState<{ client: InterviewSessionClient; clips?: InterviewRecording[] }>()
  const [retry, reload] = useState(0)
  useEffect(() => {
    if (!audioClient || !lastAnswer) return
    let active = true
    void audioClient.recordings().then(records => {
      if (active) setIndex({ client: audioClient, clips: records.filter(record =>
        record.interviewId === audioClient.id && record.status === 'Ready' && record.contentType.startsWith('audio/')
        && record.answerEventId && record.clipIndex && record.clipIndex > 0) })
    }).catch(() => { if (active) setIndex({ client: audioClient }) })
    return () => { active = false }
  }, [audioClient, lastAnswer, retry])
  const audio = audioClient && current?.answer && index?.client === audioClient && (index.clips
    ? <InterviewAnswerPlayback key={current.answer.id} client={audioClient}
        clips={index.clips.filter(c => c.answerEventId === current.answer?.id)} />
    : <button type="button" onClick={() => { setIndex(undefined); reload(n => n + 1) }}>Audio unavailable · Retry</button>)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = list.current
    const button = container?.querySelector<HTMLButtonElement>('[aria-current="true"]')
    if (!container || !button) return
    const start = button.offsetTop
    if (start < container.scrollTop || start + button.offsetHeight > container.scrollTop + container.clientHeight)
      container.scrollTop = start
  }, [current?.question.id])
  if (!rows.length) return <p className="ire-empty">No saved questions for this interview.</p>
  return <div className="ire-questions">
    <nav aria-label="Interview questions" className="ire-rail">
      <div className="ire-filters">
        <select aria-label="Filter questions" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All questions ({rows.length})</option>
          {rows.some(row => row.choice) && <>
            <option value="mcq">Multiple choice</option>
            <option value="incorrect">Incorrect choices</option>
          </>}
          <option value="attention">Needs panel review</option>
          <option value="unanswered">Unanswered</option>
          {rows.some(row => !row.choice) && <option value="pending">FrevoPilot pending</option>}
        </select>
        <div className="ire-paging">
          <button type="button" aria-label="Previous question" disabled={selected === 0} onClick={() => go(visible[selected - 1].question.id)}><LeftOutlined/></button>
          <button type="button" aria-label="Next question" disabled={selected + 1 >= visible.length} onClick={() => go(visible[selected + 1].question.id)}><RightOutlined/></button>
        </div>
      </div>
      <div ref={list} className="ire-list">
        {visible.map(row => <button key={row.question.id} type="button" aria-current={current === row} onClick={() => go(row.question.id)}>
          <b>Q{row.number} · {questionLabel(row)}</b>
          <span className="ire-excerpt">{row.question.text}</span>
          <span className={'ire-state ' + row.state}>{status[row.state]}</span>
        </button>)}
      </div>
      {!!current && <select className="ire-picker" aria-label="Select question" value={current.question.id} onChange={e => go(Number(e.target.value))}>
        {visible.map(row => <option key={row.question.id} value={row.question.id}>Q{row.number} · {row.question.text}</option>)}
      </select>}
    </nav>
    {current ? <AnswerDetail key={current.question.id} row={current} go={id => { setFilter('all'); go(id) }} audio={audio}
      mark={marks?.items.find(item => item.questionEventId === current.question.id)}/>
      : <p className="ire-empty">No questions match this filter.</p>}
  </div>
}

function Highlights({ report, completed, go }: { report: Report; completed: boolean; go: (id: number) => void }) {
  const { mcq } = report
  return <section className="ire-section">
    {mcq.total > 0 && <>
      <h2>Multiple-choice results</h2>
      <div className="ire-stats">
        <span><b>{mcq.correct}/{mcq.total}</b> correct</span>
        <span><b>{mcq.incorrect}</b> incorrect</span>
        <span><b>{mcq.unanswered}</b> unanswered</span>
        {mcq.ungraded > 0 && <span><b>{mcq.ungraded}</b> for manual review</span>}
      </div>
      <p>Results use the answer key saved for this interview. The panel makes the final assessment.</p>
      <div className="ire-choice-links">{report.rows.filter(row => row.choice).map(row =>
        <button key={row.question.id} type="button" onClick={() => go(row.question.id)}>
          Q{row.number} <span className={'ire-state ' + row.state}>{status[row.state]}</span>
        </button>)}</div>
    </>}
    {(!mcq.total || mcq.total < report.rows.length) && <OpenHighlights report={report} completed={completed} go={go}/>}
  </section>
}

function OpenHighlights({ report, completed, go }: { report: Report; completed: boolean; go: (id: number) => void }) {
  const open = report.rows.filter(row => !row.choice && row.answer)
  const reviewed = open.filter(row => row.observations.length > 0)
  const flagged = reviewed.filter(row => row.state === 'clarify')
  return <>
    <div className="ire-digest-heading">
      <WorkspaceIcon icon="pilot"/>
      <div><h2>FrevoPilot summary</h2>
        <p>{reviewed.length} of {open.length} submitted open answers have feedback.
          {flagged.length > 0 && ' Check ' + flagged.map(row => 'Q' + row.number).join(', ') + ' with the panel.'}</p>
      </div>
    </div>
    {!report.highlights.length && !reviewed.length && <p className="ire-empty">{!completed ? 'Highlights are available after the interview.'
      : !open.length ? 'No submitted open-ended answers to summarize.'
      : report.summaryFailed ? 'FrevoPilot summary failed. You can still review individual answers.'
      : report.summaryReceived ? 'No supported combined observation was returned.' : 'FrevoPilot summary pending. Individual answers are available now.'}</p>}
    {report.highlights.map((item, i) => <div className="ire-card ire-observation" key={i}>
      <strong>{labels[item.kind] || 'Review highlight'}</strong><p>{item.note}</p>
      {item.evidence.map((ref, j) => <button className="ire-source" type="button" key={j} onClick={() => go(ref.questionEventId)}>
        <b>Q{report.rows.find(row => row.question.id === ref.questionEventId)?.number}</b>
        <span>“{ref.evidenceQuote}”</span><RightOutlined/>
      </button>)}
    </div>)}
    {!!reviewed.length && <section className="ire-digest" aria-label="Answer highlights">
      <h3>Answer highlights</h3>
      <p>Open a question to compare the original answer with its saved criteria. Feedback can be available before grading.</p>
      {reviewed.map(row => {
        const note = row.observations.find(item => ['needsHumanReview', 'inconsistency'].includes(item.kind)) ?? row.observations[0]
        return <button type="button" key={row.question.id} onClick={() => go(row.question.id)}>
          <b>Q{row.number}</b>
          <span><strong>{row.question.text}</strong>
            <span>{note.note}</span>
            <small>“{note.evidenceQuote}”</small>
          </span>
          <RightOutlined/>
        </button>
      })}
    </section>}
  </>
}

const gradeNames: Record<string, string> = {
  correct: 'Correct', incorrect: 'Incorrect', unanswered: 'No answer', manual: 'Needs review', pending: 'Awaiting review',
  offTopic: 'Off topic', contradicted: 'Contradicted', limited: 'Limited', partial: 'Partial', substantial: 'Substantial', complete: 'Complete',
}
function markExplanation(item: Mark) {
  switch (item.reason ?? item.result) {
    case 'missingCriteria': return 'No usable criteria were saved. Review manually and update the bank for future rounds.'
    case 'unverified': return 'Feedback could not be verified against both the answer and saved criteria.'
    case 'missingGrade': return 'FrevoPilot returned feedback without a supported grade.'
    case 'unanswered': return 'No submitted answer.'
    case 'pending': return 'No review saved yet. Check processing issues below.'
    default: return 'Review the saved answer and question manually.'
  }
}
const signed = (n: number) => (n > 0 ? '+' : '') + n

function ScoreComparison({ client, events, report, go, onFeedback, feedbackLoading, feedbackError, scorecardState, onRetryRequested }: ReviewProps & {
  report: Report; go: (id: number) => void
}) {
  const [localCard, setCard] = useState<InterviewScorecard>()
  const [localError, setError] = useState('')
  const [request, setRequest] = useState('')
  const [revision, reload] = useState(0)
  const shared = !!scorecardState
  const card = scorecardState ? scorecardState.card : localCard
  const error = scorecardState ? scorecardState.error : localError
  const reviews = events.filter(e => e.kind === 'ai-review').length
  useEffect(() => {
    if (shared) return
    let active = true
    void client.scorecard().then(data => {
      if (data.interviewId !== client.id || !data.panel) throw new Error('Scorecard unavailable.')
      if (active) { setCard(data); setError('') }
    }).catch(() => { if (active) { setCard(undefined); setError('Unable to load scores. Refresh to try again.') } })
    return () => { active = false }
  }, [client, revision, reviews, shared])
  const { panel, gap, agreement } = card ?? {}
  const marks = panel?.awaitingOwn ? undefined : card?.marks
  const graded = marks?.items.filter(q => q.points != null) ?? []
  const count = graded.length
  const eligible = marks?.items.filter(q => q.canRecheck && q.points == null) ?? []
  const earned = graded.reduce((sum, q) => sum + (q.points ?? 0) * q.weight / 4, 0)
  const assessed = graded.reduce((sum, q) => sum + q.weight, 0)
  const totalWeight = marks?.items.reduce((sum, q) => sum + q.weight, 0) ?? 0
  const refresh = () => {
    if (scorecardState) scorecardState.refresh()
    else { setCard(undefined); setError(''); reload(n => n + 1) }
  }
  const recheck = async () => {
    setRequest('busy')
    try {
      await client.retryAi(true)
      setRequest('queued')
      if (onRetryRequested) onRetryRequested()
      else refresh()
    } catch (err) { setRequest(err instanceof Error ? err.message : 'Could not request re-evaluation.') }
  }
  return <section className="ire-section ire-scoring">
    <div className="ire-panel-actions">
      <h2>AI and panel scores</h2>
      <button type="button" aria-label="Refresh scores" disabled={scorecardState?.loading || (!card && !error)}
        onClick={refresh}><ReloadOutlined/></button>
      {onFeedback && panel?.awaitingOwn && <button type="button" className="ire-primary" disabled={feedbackLoading} onClick={onFeedback}>
        {feedbackLoading ? 'Opening…' : 'Give feedback'}
      </button>}
    </div>
    {(error || feedbackError) && <p role="alert">{error || feedbackError}</p>}
    {!error && !card && <p role="status">Checking submitted answers and panel feedback…</p>}
    {panel?.awaitingOwn && <p className="ire-card">Submit your own feedback first to compare it with FrevoPilot.</p>}
    {panel && marks && <>
      <div className="ire-score-summary">
        <div><span>FrevoPilot</span><strong>{marks.total == null ? count + ' of ' + marks.planned + ' graded' : marks.total + ' / 100'}</strong>
          <small>{marks.total == null && count ? earned + ' of ' + assessed + ' weighted points on graded answers'
            : count + ' of ' + marks.planned + ' main questions scored'}</small>
          {!!marks.planned && <progress aria-label="Grading coverage" value={count} max={marks.planned}/>}</div>
        <div><span>{panel.method === 'Own' ? 'Your feedback' : 'Panel · ' + panel.method}</span>
          <strong>{panel.total == null ? panel.required ? 'Pending' : 'Unavailable' : panel.total + ' / 100'}</strong>
          <small>{panel.required ? panel.submitted + ' of ' + panel.required + ' submitted' : 'No feedback in your scope'}</small></div>
        <div><span>AI minus human</span><strong>{gap == null ? '—' : signed(gap) + ' pts'}</strong>
          <small>{gap == null ? 'Both scores required' : gap === 0 ? 'Scores match' : gap > 0 ? 'AI scored higher' : 'AI scored lower'}</small></div>
      </div>
      {marks.total == null && <div className="ire-card ire-recheck">
        <h3><WorkspaceIcon icon="pilot"/>What still needs review</h3>
        <p>All planned main questions need grades for a round score. Unverified answers are left unscored.</p>
        {marks.planned > marks.items.length && <p>{marks.planned - marks.items.length} planned questions have no matching question record.</p>}
        {!!eligible.length && <div className="ire-panel-actions">
          <button type="button" className="ire-primary" disabled={request === 'busy' || request === 'queued' || scorecardState?.loading}
            onClick={() => void recheck()}>Re-evaluate unscored answers</button>
          <span role="status">{request === 'busy' ? 'Requesting review…' : request === 'queued'
            ? 'Requested. Check the grades and any processing issues below.'
            : request || 'Check ' + eligible.length + (eligible.length === 1 ? ' open answer' : ' open answers') + ' against the original criteria. Existing marks stay unchanged.'}</span>
        </div>}
      </div>}
      <div className="ire-score-rows">
        {marks.items.map(item => {
          const row = report.rows.find(r => r.question.id === item.questionEventId)
          return <button type="button" key={item.questionEventId} disabled={!row} onClick={() => go(item.questionEventId)}>
            <span><b>{row ? 'Q' + row.number + ' · ' : ''}{item.skill}</b><small>{row?.question.text}</small>
              {item.points == null && <small className="ire-reason">{markExplanation(item)}</small>}</span>
            <span>Weight {item.weight}{marks.items.length === marks.planned && totalWeight > 0 && <small>{Math.round(item.weight * 1000 / totalWeight) / 10}% of total</small>}</span>
            <span>{item.points != null && <b>{item.points} / 4</b>}<small>{gradeNames[item.result]}</small></span>
            <RightOutlined/>
          </button>
        })}
      </div>
      <details className="ire-card">
        <summary>How the weighted score works</summary>
        <p>FrevoPilot compares meaning and cites both the submitted answer and the saved criteria. A clearly off-topic or contradictory answer earns 0. Limited evidence earns 1, partial 2, substantial 3 and complete 4. MCQs earn 4 or 0 against the saved key.</p>
        <p>Multiply each mark by its weight, divide the sum by the total weight and multiply by 25. Follow-ups and human discussion are available for review without extra marks.</p>
      </details>
      {agreement && <article className="ire-card">
        <h3><WorkspaceIcon icon="history"/>Job validation · {agreement.pairs} paired {agreement.pairs === 1 ? 'interview' : 'interviews'}</h3>
        {agreement.meanAbsoluteGap != null && agreement.meanSignedGap != null && <div className="ire-stats">
          <span>Mean absolute gap <b>{agreement.meanAbsoluteGap} pts</b></span>
          <span>Mean AI minus panel <b>{signed(agreement.meanSignedGap)} pts</b></span>
        </div>}
        <p>Includes complete pairs from this interview and up to 49 recent interviews for this job with matching questions, weights, timing and panel method. This measures agreement with reviewers. It does not establish hiring accuracy.</p>
      </article>}
      <p>For panel review only. Scores here never change the hiring decision.</p>
    </>}
  </section>
}

function PanelReview({ view, feedbackLoading, feedbackError, onFeedback }: ReviewProps) {
  const [version, reload] = useState(0)
  const [rows, setRows] = useState<RecruitmentInterviewFeedback[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void getInterviewFeedbackResult(view.interviewId).then(result => {
      if (!active) return
      if (result.ok) setRows(result.data.filter(row => row.interviewId === view.interviewId))
      else setError(result.error || 'Unable to load panel feedback.')
    })
    return () => { active = false }
  }, [view.interviewId, version])
  return <section className="ire-section">
    <div className="ire-panel-actions">
      <h2>Panel review</h2>
      <button type="button" aria-label="Refresh panel feedback" disabled={!rows && !error}
        onClick={() => { setError(''); setRows(undefined); reload(n => n + 1) }}><ReloadOutlined/></button>
      {onFeedback && <button type="button" className="ire-primary" disabled={feedbackLoading} onClick={onFeedback}>
        {feedbackLoading ? 'Opening…' : rows?.length ? 'Open feedback' : 'Give feedback'}
      </button>}
    </div>
    <p>Only feedback available to your account is shown. Scores and recommendations come from the panel.</p>
    {(error || feedbackError) && <p role="alert">{error || feedbackError}</p>}
    {!error && !rows && <p role="status">Loading panel feedback…</p>}
    {rows?.length === 0 && <p className="ire-empty">No submitted feedback is visible yet.</p>}
    {rows?.map(row => <article className="ire-card ire-member" key={row.id}>
      <div className="ire-detail-meta">
        <h3><WorkspaceIcon icon="employeeId"/>{row.panelUserName || 'Panel member'}</h3>
        <b>{panelRecommendationLabel(row.recommendation)} · {row.overallScore}/100</b>
      </div>
      <p>{row.comments || 'No comments added.'}</p>
      {row.competencyScores?.map(score => <div key={score.id} className="ire-competency">
        <strong>{score.competencyName} · Score {score.score}</strong> <small>Minimum {score.minimumScore}</small>
        {score.comments && <p>{score.comments}</p>}
      </div>)}
    </article>)}
  </section>
}

function ReviewErrors({ report, client, completed, onRetryRequested }: { report: Report; client: InterviewSessionClient; completed: boolean; onRetryRequested?: () => void }) {
  const [retrying, setRetrying] = useState(false)
  const [message, setMessage] = useState('')
  const { active, recovered } = report.errors
  const retry = async () => {
    setRetrying(true)
    try { await client.retryAi(); onRetryRequested?.(); setMessage('Retry requested. This report updates automatically.') }
    catch (error) { setMessage(error instanceof Error ? error.message : 'AI retry failed.') }
    finally { setRetrying(false) }
  }
  return <>
    {!!active.length && <div className="ire-warning">
      <details><summary>{active.length} AI processing {active.length === 1 ? 'issue' : 'issues'}</summary>
        {active.map(event => <p key={event.id}>{event.text}</p>)}
      </details>
      {completed && active.some(event => event.eventKey.startsWith('review:')) &&
        <button type="button" disabled={retrying} onClick={() => void retry()}>Retry FrevoPilot review</button>}
      {message && <span role="status">{message}</span>}
    </div>}
    {!!recovered.length && <details className="ire-recovered"><summary>Recovered AI issues ({recovered.length})</summary>
      {recovered.map(event => <p key={event.id}>{utc(event.createdAtUtc).toLocaleTimeString()} · {event.text}</p>)}
    </details>}
  </>
}

export default function InterviewEvidenceReview(props: ReviewProps) {
  const { client, events, view, onError } = props
  const [tab, setTab] = useState<Tab>(props.preferRecording && view.configuration.recordingEnabled && view.recordingConsent ? 'replay' : 'answers')
  const [selected, setSelected] = useState<number>()
  if (view.isCandidate || view.interviewId !== client.id) return null
  const report = view.configuration.mode === 'Human' && !events.some(e => e.kind === 'question')
    ? null : buildInterviewReport(view, events)
  const completed = view.status === 'Completed'
  const go = (id: number) => { setSelected(id); setTab('answers') }
  const replay = view.configuration.recordingEnabled && view.recordingConsent
  const transcript = view.configuration.roomTranscriptEnabled && view.transcriptionConsent
  const segments = events.filter(row => row.source === 'frevmeet' && row.kind === 'room-transcript')
  const status = events.find(row => row.source === 'frevmeet' && row.kind === 'transcript-status')?.text
  const active = (!report && (tab === 'answers' || tab === 'summary')) ? transcript ? 'transcript' : replay ? 'replay' : 'panel' : tab
  return <section className="ire" aria-label="Interview evaluation">
    <div className="ire-bar">
      <nav aria-label="Report sections">
        {report && <>
          <button type="button" aria-pressed={active === 'answers'} onClick={() => setTab('answers')}>Questions</button>
          <button type="button" aria-pressed={active === 'summary'} onClick={() => setTab('summary')}>{report.mcq.total ? 'Summary' : 'FrevoPilot summary'}</button>
        </>}
        {report && completed && view.transcriptionConsent && view.applicationId > 0 && view.configuration.mode !== 'Human' &&
          <button type="button" aria-pressed={active === 'scores'} onClick={() => setTab('scores')}>
            <WorkspaceIcon icon="tasks"/>Score comparison</button>}
        {view.applicationId > 0 && <button type="button" aria-pressed={active === 'panel'} onClick={() => setTab('panel')}>
          <WorkspaceIcon icon="approvals"/>Panel review</button>}
        {report && view.transcriptionConsent && view.applicationId > 0 && view.configuration.mode !== 'Human' &&
          <button type="button" aria-pressed={active === 'activity'} onClick={() => setTab('activity')}>
            <WorkspaceIcon icon="history"><HistoryOutlined/></WorkspaceIcon>Session activity</button>}
        {transcript && <button type="button" aria-pressed={active === 'transcript'} onClick={() => setTab('transcript')}>Room transcript</button>}
        {replay && <button type="button" aria-pressed={active === 'replay'} onClick={() => setTab('replay')}>Recording</button>}
      </nav>
      {report && <div className="ire-stats" role="status">
        <span><b>{report.answered}/{report.rows.length}</b> answered</span>
        {report.mcq.total > 0 && <span><b>{report.mcq.correct}/{report.mcq.total}</b> MCQs correct</span>}
        {report.mcq.total < report.rows.length && <span><b>{report.reviewed}</b> with FrevoPilot feedback</span>}
        {report.rows.length > report.answered && <span><b>{report.rows.length - report.answered}</b> unanswered</span>}
      </div>}
    </div>
    {report && active === 'answers' && <Questions key={view.interviewId} rows={report.rows} selectedId={selected} go={go}
      marks={props.scorecardState?.card?.panel.awaitingOwn ? undefined : props.scorecardState?.card?.marks}
      audioClient={replay ? client : undefined}/>}
    {report && active === 'summary' && <Highlights report={report} completed={completed} go={go}/>}
    {report && active === 'scores' && completed && view.transcriptionConsent && view.configuration.mode !== 'Human' &&
      <ScoreComparison key={view.interviewId + '-' + props.feedbackRevision} {...props} report={report} go={go}/>}
    {active === 'panel' && view.applicationId > 0 && <>
      <InterviewActivitySummary view={view} events={events} onOpen={() => setTab('activity')}/>
      <PanelReview key={props.feedbackRevision} {...props}/>
    </>}
    {active === 'activity' && <SessionActivity view={view} events={events}/>}
    {active === 'transcript' && transcript && <section className="ire-transcript" aria-label="FrevMeet transcript">
      <p role="status">{status || (view.mediaError || (completed ? 'Preparing the room transcript…' : 'The transcript will be available after the meeting.'))}</p>
      {segments.map(line => {
        const seconds = Math.floor((line.offsetMs || 0) / 1000)
        const who = personName(line.actor, view.candidateName, props.context)
        return <article key={line.id}><time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
          <div><strong>{who}</strong><p>{line.text}</p></div></article>
      })}
    </section>}
    {active === 'replay' && replay && <InterviewRecordingReview client={client} view={view} events={events} onError={onError}/>}
    {report && <ReviewErrors key={report.errors.active.map(event => event.id).join(',')} report={report} client={client} completed={completed}
      onRetryRequested={props.onRetryRequested}/>}
  </section>
}
