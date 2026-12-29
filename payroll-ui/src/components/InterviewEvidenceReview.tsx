import { useEffect, useRef, useState } from 'react'
import { LeftOutlined, RightOutlined, ReloadOutlined } from '@ant-design/icons'
import type { InterviewSessionClient } from '../services/internalInterviewService'
import { buildInterviewReport, type InterviewReportRow, type ReviewState } from '../services/interviewReviewEvidence'
import { getInterviewFeedbackResult } from '../services/recruitmentTalentService'
import { panelRecommendationLabel } from '../services/recruitmentInterviewEligibility'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewEvent, InternalInterviewView, InternalInterviewContext } from '../types/internalInterviews'
import type { RecruitmentInterviewFeedback } from '../types/payroll'
import { personName } from '../services/interviewParticipantHistory'
import InterviewRecordingReview from './InterviewRecordingReview'
import './InterviewEvidenceReview.css'

type ReviewProps = {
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
type Tab = 'answers' | 'summary' | 'panel' | 'replay' | 'transcript'
const labels: Record<string, string> = {
  interviewSummary: 'Interview summary', answerSummary: 'Answer summary', skillEvidence: 'Skill evidence',
  needsHumanReview: 'Check with the panel', inconsistency: 'Clarification needed', crossAnswerInconsistency: 'Compare these answers',
}
const status: Record<ReviewState, string> = {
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
  ? 'Follow-up to Q' + row.parentNumber : row.skill || (row.question.source === 'panel' ? 'Panel question' : 'Question')

function AnswerDetail({ row, go }: { row: InterviewReportRow; go: (id: number) => void }) {
  return <article className="ire-detail" aria-label={'Question ' + row.number}>
    <div className="ire-detail-meta">
      <b>Q{row.number} · {questionLabel(row)}</b>
      <span className={'ire-state ' + row.state}>{status[row.state]}</span>
    </div>
    <h2>{row.question.text}</h2>
    <div className="ire-pair">
      <section className="ire-card ire-answer">
        <h3><WorkspaceIcon icon="contactMessage"/>Candidate answer</h3>
        {row.answer ? <><p>{row.answer.text}</p><small>Submitted at {utc(row.answer.createdAtUtc).toLocaleTimeString()}</small></>
          : <p>{row.state === 'timedOut' ? 'Time expired before submission.' : 'No answer submitted.'}</p>}
      </section>
      <section className="ire-card ire-expected">
        <h3><WorkspaceIcon icon="mailRead"/>Expected answer</h3>
        {row.parentNumber && row.question.questionEventId &&
          <button type="button" className="ire-reference" onClick={() => go(row.question.questionEventId!)}>
            View main question Q{row.parentNumber}</button>}
        <p>{row.expected || 'No expected answer was saved for this question.'}</p>
        {row.expected && <small>{row.parentNumber ? 'Reference from the main question' : 'Saved in Interview Studio'}</small>}
      </section>
    </div>
    <section className="ire-card ire-observations">
      <h3><WorkspaceIcon icon="pilot"/>FrevoPilot feedback <span className="ire-draft">Draft</span></h3>
      {!row.observations.length && <p>{reason[row.state]}</p>}
      {row.observations.map((item, index) => <div className="ire-observation" key={index}>
        <strong>{labels[item.kind]}</strong><p>{item.note}</p>
        <blockquote>“{item.evidenceQuote}”</blockquote>
      </div>)}
    </section>
  </article>
}

function Questions({ rows, selectedId, go }: { rows: InterviewReportRow[]; selectedId?: number; go: (id: number) => void }) {
  const [filter, setFilter] = useState('all')
  const visible = rows.filter(row => {
    if (filter === 'unanswered') return !row.answer
    if (filter === 'attention') return ['failed', 'clarify', 'manual'].includes(row.state)
    return filter === 'all' || row.state === filter
  })
  const selected = Math.max(0, visible.findIndex(row => row.question.id === selectedId))
  const current = visible[selected]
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
          <option value="attention">Needs panel review</option>
          <option value="unanswered">Unanswered</option>
          <option value="pending">FrevoPilot pending</option>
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
    {current ? <AnswerDetail key={current.question.id} row={current} go={id => { setFilter('all'); go(id) }}/>
      : <p className="ire-empty">No questions match this filter.</p>}
  </div>
}

function Highlights({ report, completed, go }: { report: Report; completed: boolean; go: (id: number) => void }) {
  return <section className="ire-section">
    <h2>FrevoPilot highlights</h2>
    <p>Review these draft observations against the original answers. The panel makes the final assessment.</p>
    {!report.highlights.length && <p className="ire-empty">{!completed ? 'Highlights are available after the interview.'
      : !report.answered ? 'No submitted answers to summarize.'
      : report.summaryFailed ? 'FrevoPilot summary failed. You can still review individual answers.'
      : report.summaryReceived ? 'No supported combined observation was returned.' : 'FrevoPilot summary pending. Individual answers are available now.'}</p>}
    {report.highlights.map((item, i) => <div className="ire-card ire-observation" key={i}>
      <strong>{labels[item.kind] || 'Review highlight'}</strong><p>{item.note}</p>
      {item.evidence.map((ref, j) => <button className="ire-source" type="button" key={j} onClick={() => go(ref.questionEventId)}>
        <b>Q{report.rows.find(row => row.question.id === ref.questionEventId)?.number}</b>
        <span>“{ref.evidenceQuote}”</span><RightOutlined/>
      </button>)}
    </div>)}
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

function ReviewErrors({ report, client, completed }: { report: Report; client: InterviewSessionClient; completed: boolean }) {
  const [retrying, setRetrying] = useState(false)
  const [message, setMessage] = useState('')
  const { active, recovered } = report.errors
  const retry = async () => {
    setRetrying(true)
    try { await client.retryAi(); setMessage('Retry requested. This report updates automatically.') }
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
  const [tab, setTab] = useState<Tab>('answers')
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
          <button type="button" aria-pressed={active === 'summary'} onClick={() => setTab('summary')}>FrevoPilot summary</button>
        </>}
        {view.applicationId > 0 && <button type="button" aria-pressed={active === 'panel'} onClick={() => setTab('panel')}>
          <WorkspaceIcon icon="approvals"/>Panel review</button>}
        {transcript && <button type="button" aria-pressed={active === 'transcript'} onClick={() => setTab('transcript')}>Room transcript</button>}
        {replay && <button type="button" aria-pressed={active === 'replay'} onClick={() => setTab('replay')}>Recording</button>}
      </nav>
      {report && <div className="ire-stats" role="status">
        <span><b>{report.answered}/{report.rows.length}</b> answered</span>
        <span><b>{report.reviewed}</b> with FrevoPilot feedback</span>
        {report.rows.length > report.answered && <span><b>{report.rows.length - report.answered}</b> unanswered</span>}
      </div>}
    </div>
    {report && active === 'answers' && <Questions rows={report.rows} selectedId={selected} go={go}/>}
    {report && active === 'summary' && <Highlights report={report} completed={completed} go={go}/>}
    {active === 'panel' && view.applicationId > 0 && <PanelReview key={props.feedbackRevision} {...props}/>}
    {active === 'transcript' && transcript && <section className="ire-transcript" aria-label="FrevMeet transcript">
      <p role="status">{status || (view.mediaError || (completed ? 'Preparing the room transcript…' : 'The transcript will be available after the meeting.'))}</p>
      {segments.map(line => {
        const seconds = Math.floor((line.offsetMs || 0) / 1000)
        const who = personName(line.actor, view.candidateName, props.context)
        return <article key={line.id}><time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
          <div><strong>{who}</strong><p>{line.text}</p></div></article>
      })}
    </section>}
    {active === 'replay' && replay && <InterviewRecordingReview client={client} events={events} onError={onError}/>}
    {report && <ReviewErrors report={report} client={client} completed={completed}/>}
  </section>
}
