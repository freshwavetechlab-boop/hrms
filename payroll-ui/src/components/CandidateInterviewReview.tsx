import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Drawer, Empty, Spin } from 'antd'
import { FileSearchOutlined, PlayCircleOutlined, ReloadOutlined, RobotOutlined, SafetyCertificateOutlined, TeamOutlined, UserOutlined } from '@ant-design/icons'
import { getJsonResult } from '../services/apiClient'
import { getApplicationsPage } from '../services/recruitmentTalentService'
import { getInternalInterviewContext, InterviewSessionClient, InterviewSessionError } from '../services/internalInterviewService'
import { isFrevoInterview } from '../services/interviewDelivery'
import { interviewSessionActivity } from '../services/interviewSessionActivity'
import { buildInterviewReport } from '../services/interviewReviewEvidence'
import { recruitmentEligibility } from '../utils/recruitmentEligibility'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { RecruitmentApplicationListRow, RecruitmentCandidateDetail, RecruitmentInterview } from '../types/payroll'
import type { InternalInterviewContext, InternalInterviewEvent, InternalInterviewView, InterviewScorecard } from '../types/internalInterviews'
import RecruitmentAtsScoreDetails from './RecruitmentAtsScoreDetails'
import InterviewEvidenceReview from './InterviewEvidenceReview'
import './CandidateInterviewReview.css'

type Props = {
  clientId: number
  candidateId: number
  applicationId: number
  detail?: RecruitmentCandidateDetail
  initialRound?: RecruitmentInterview
  initialInterviewId?: number
  inline?: boolean
  onClose?: () => void
}

type Profile = { detail?: RecruitmentCandidateDetail; rounds: RecruitmentInterview[] }
type Review = {
  client: InterviewSessionClient
  view: InternalInterviewView
  context: InternalInterviewContext
  events: InternalInterviewEvent[]
}

const score = (value?: number | null) => value == null ? '—' : Number(value.toFixed(2)) + ' / 100'
const quiet = { loader: false, toast: false }

// A candidate can apply to several jobs. Never merge ATS scores or recordings by name or email.
async function loadProfile({ clientId, candidateId, applicationId, detail, initialRound }: Props, signal: AbortSignal): Promise<Profile> {
  const options = { ...quiet, signal }
  const roundsRequest = getJsonResult<RecruitmentInterview[]>(
    `/api/recruitment/interviews?clientId=${clientId}&applicationId=${applicationId}`, [], options)
  if (!candidateId) {
    const result = await getApplicationsPage({ clientId, applicationId, pageSize: 1, includeFacets: false }, options)
    candidateId = result.data?.rows.find(a => a.id === applicationId && a.clientId === clientId)?.candidateId || 0
  }
  if (!detail && candidateId && !signal.aborted) {
    const result = await getJsonResult<RecruitmentCandidateDetail | null>('/api/recruitment/candidates/' + candidateId, null, options)
    if (result.ok && result.data) detail = result.data
  }
  if (!detail || detail.candidate.id !== candidateId || !detail.applications.some(a =>
    a.id === applicationId && a.clientId === clientId && a.candidateId === candidateId)) detail = undefined
  const result = await roundsRequest
  const items = result.ok ? result.data : detail?.interviews ?? (initialRound ? [initialRound] : [])
  if (!result.ok && !items.length) throw new Error('Could not load this application’s interview rounds.')
  const rounds = items.filter(r => !r.isStandalone && r.clientId === clientId && r.applicationId === applicationId
    && (!candidateId || !r.candidateId || candidateId === r.candidateId)).sort((a, b) => b.id - a.id)
  return { detail, rounds }
}

async function loadRound(row: RecruitmentInterview, signal: AbortSignal): Promise<Review> {
  const client = new InterviewSessionClient(row.id)
  const [record, view] = await Promise.all([getInternalInterviewContext(row.id, signal), client.status()])
  const context = record.data
  if (!record.ok || !context || context.clientId !== row.clientId || context.applicationId !== row.applicationId
    || context.interviewId !== row.id || view.applicationId !== row.applicationId || view.interviewId !== row.id || view.isCandidate)
    throw new Error('This interview is outside the current application or your review access.')
  return { client, view, context, events: await readEvents(client, signal) }
}

async function readEvents(client: InterviewSessionClient, signal: AbortSignal, cursor = 0) {
  const events: InternalInterviewEvent[] = []
  // The API pages by event ID. A long interview can have more than 500 activity events.
  while (!signal.aborted) {
    const page = await client.events(cursor)
    for (const event of page) {
      if (event.interviewId !== client.id || !(event.id > cursor)) throw new Error('The interview timeline is incomplete.')
      events.push(event)
      cursor = event.id
    }
    if (page.length < 500) break
  }
  return events
}

function ProfileHeader({ detail, applicationId, round }: { detail?: RecruitmentCandidateDetail; applicationId: number; round?: RecruitmentInterview }) {
  const person = detail?.candidate
  const application: RecruitmentApplicationListRow | undefined = detail?.applications.find(a => a.id === applicationId)
  const scores = detail?.scores.filter(s => s.applicationId === applicationId) ?? []
  const current = scores.find(s => s.isCurrent && s.resumeId === application?.resumeId)
  const fromProfile = !current && application?.profileAtsScore != null
  const ats = fromProfile ? application?.profileAtsScore : current?.overrideScore ?? current?.totalScore ?? application?.atsScore
  const eligibility = recruitmentEligibility(current ?? application ?? {})
  const skills = detail?.skills.map(skill => skill.skillName).filter(Boolean) ?? []
  return <section className="cir-profile">
    <div className="cir-person">
      <span className="cir-icon"><WorkspaceIcon icon="employeeId"><UserOutlined/></WorkspaceIcon></span>
      <div><h2>{person?.candidateName || round?.candidateName || 'Candidate'}</h2>
        <p>{[application?.positionTitle || round?.positionTitle, application?.applicationCode, application?.currentStage].filter(Boolean).join(' · ')}</p>
        <p>{[person?.email || round?.candidateEmail, person?.phone, person?.currentLocation].filter(Boolean).join(' · ')}</p>
      </div>
      {application && <div className="cir-ats"><small>{fromProfile ? 'Profile ATS' : 'ATS match'}</small>
        <strong>{ats != null && (fromProfile || eligibility.showScore) ? score(ats) : eligibility.label}</strong>
        {fromProfile && application.resumeId != null && <small>Resume assessment pending</small>}
      </div>}
    </div>
    {detail && person && application && <details className="cir-more">
      <summary>Profile and ATS evidence</summary>
      <dl>{[
        ['Current role', [person.currentTitle, person.currentCompany].filter(Boolean).join(' · ')],
        ['Experience', person.totalExperienceMonths != null ? Number((person.totalExperienceMonths / 12).toFixed(1)) + ' years' : ''],
        ['Qualification', person.highestQualification],
        ['Notice period', person.noticePeriodDays != null ? person.noticePeriodDays + ' days' : ''],
        ['Skills', skills.join(', ')],
        ['Work history', detail.experience.map(e => [e.jobTitle, e.employer].filter(Boolean).join(' · ')).join('\n')],
        ['Education', detail.education.map(e => [e.qualification, e.specialization, e.institution, e.completionYear].filter(Boolean).join(' · ')).join('\n')],
        ['Certifications', detail.certifications.map(c => c.certificationName).join(', ')],
      ].filter(([, value]) => value).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      {fromProfile && <p>The profile score uses confirmed details for this application. It is separate from the interview score.</p>}
      {scores.length > 0 ? <RecruitmentAtsScoreDetails display="inline" scores={scores} applications={[application]} showEligibilityReview={false}/>
        : !fromProfile && <p>No detailed ATS assessment saved for this application.</p>}
    </details>}
  </section>
}

// Completed rounds can still have queued reviews. A retry is its own event:
// only a later failure, or the actual saved observation, completes that work.
function awaitingReview(events: InternalInterviewEvent[]) {
  const retry = events.findLast(e => e.kind === 'ai-retry')?.id ?? 0
  const done = new Set<string>()
  const pending = new Set<string>()
  for (const e of events) {
    if (e.kind === 'ai-review' || e.kind === 'ai-summary') done.add(e.eventKey)
    if (e.kind === 'ai-error' && e.id > retry) done.add(e.eventKey.split(':failed:')[0])
    if (e.kind === 'answer' && e.actor === 'candidate') {
      pending.add('review:' + e.id)
      pending.add('review:summary')
    }
    if (e.kind === 'ai-recheck' && e.source === 'panel' && /^request:review:\d+:grade$/.test(e.eventKey))
      pending.add(e.eventKey.slice('request:'.length))
  }
  return [...pending].some(key => !done.has(key))
}

type Snapshot = { events: InternalInterviewEvent[]; card?: InterviewScorecard; loading: boolean; error: string }

function useRoundScores(review: Review, enabled: boolean) {
  const { client } = review
  const latest = useRef(review.events)
  const [snapshot, setSnapshot] = useState<Snapshot>({ events: review.events, loading: enabled, error: '' })
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => {
    setSnapshot(old => ({ ...old, loading: true, error: '' }))
    setRevision(n => n + 1)
  }, [])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    let card: InterviewScorecard | undefined
    let attempts = 0
    const update = async () => {
      try {
        const added = revision || attempts ? await readEvents(client, signal, latest.current.at(-1)?.id) : []
        if (signal.aborted) return
        // Fetch the authoritative comparison only on opening, explicit refresh
        // or new grades. Polling an idle queue must not re-score a whole cohort.
        if (added.length) latest.current = [...latest.current, ...added]
        const reloadCard = !card || added.some(e => e.kind === 'ai-review')
        if (reloadCard) {
          const result = await client.scorecard()
          if (signal.aborted) return
          if (result.interviewId !== client.id || !result.panel) throw new Error('Invalid scorecard.')
          card = result.panel.awaitingOwn ? { interviewId: result.interviewId, panel: result.panel } : result
        }
        if (reloadCard || added.length) setSnapshot({ events: latest.current, card, loading: false, error: '' })
        if (!awaitingReview(latest.current)) return
      } catch (error) {
        if (signal.aborted) return
        card = undefined
        setSnapshot({ events: latest.current, loading: false, error: 'Could not update this round. Open Score comparison to retry.' })
        if (error instanceof InterviewSessionError && [401, 403, 404, 410].includes(error.status)) return
      }
      if (++attempts <= 32) timer = window.setTimeout(update, attempts < 8 ? 3000 : 8000)
    }
    void update()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [client, enabled, revision])
  return { ...snapshot, refresh }
}

function Metric({ icon, label, value, note, tone = 'blue' }: {
  icon: ReactNode; label: string; value: string; note: string; tone?: 'blue' | 'violet' | 'amber' | 'green' | 'slate'
}) {
  return <div className="cir-metric" data-tone={tone}>
    <span className="cir-metric-icon" aria-hidden="true">{icon}</span>
    <div><span>{label}</span><b>{value}</b></div>
    <small>{note}</small>
  </div>
}

function RoundScores({ card, loading, error, events, view }: Snapshot & { view: InternalInterviewView }) {
  const { marks, panel } = card ?? {}
  const graded = marks?.items.filter(q => q.points != null).length ?? 0
  const coverage = marks?.planned ? graded + '/' + marks.planned + ' graded' : ''
  const feedback = useMemo(() => buildInterviewReport(view, events)?.reviewed ?? 0, [view, events])
  const pending = loading ? 'Checking…' : 'Unavailable'
  const ai = panel?.awaitingOwn ? 'After feedback' : marks?.total != null ? score(marks.total)
    : !marks ? pending : graded ? coverage : feedback ? 'Feedback only' : 'Not graded'
  const aiNote = panel?.awaitingOwn ? 'Submit your assessment first' : error ? 'Refresh score comparison'
    : !marks ? 'Interview assessment' : marks.total != null ? (coverage || 'Weighted score')
      : !graded ? (coverage || 'No graded questions') : 'Full score pending'
  const human = panel?.total != null ? score(panel.total) : !panel ? pending : panel.required ? 'Pending' : 'Not visible'
  const humanNote = !panel ? 'Panel assessment' : panel.required ? panel.submitted + ' of ' + panel.required + ' reviews submitted'
    : 'No reviews in your scope'
  return <>
    <Metric label="FrevoPilot" value={ai} note={aiNote} tone="violet" icon={<WorkspaceIcon icon="pilot"><RobotOutlined/></WorkspaceIcon>}/>
    <Metric label={panel?.method === 'Own' ? 'Your score' : 'Panel score'} value={human} note={humanNote}
      icon={<WorkspaceIcon icon="employees"><TeamOutlined/></WorkspaceIcon>}/>
  </>
}

function RecordingMetric({ review }: { review: Review }) {
  const { client, view } = review
  const recorded = view.configuration.recordingEnabled && view.recordingConsent
  const [state, setState] = useState({ value: 'Checking…', note: 'Room replay' })
  useEffect(() => {
    if (!recorded) return
    let active = true
    let timer: number | undefined
    const check = async (attempt: number) => {
      try {
        // Metadata only. A submitted voice clip never proves that a room video exists.
        const files = (await client.recordings()).filter(record => record.interviewId === client.id)
        if (!active) return
        const video = files.find(file => file.answerEventId == null && file.contentType.startsWith('video/'))
        const clips = files.filter(file => file.answerEventId && file.contentType.startsWith('audio/') && file.status === 'Ready').length
        const pending = video && ['Pending', 'Recording', 'Finalizing'].includes(video.status)
        setState({ value: video?.status === 'Ready' ? 'Replay ready' : pending ? 'Processing' : 'No replay',
          note: clips ? clips + (clips === 1 ? ' answer clip' : ' answer clips')
            : video?.status === 'Failed' ? 'Room capture failed' : 'No saved answer clips' })
        if (pending && attempt < 8) timer = window.setTimeout(() => void check(attempt + 1), 15000)
      } catch {
        if (active) setState({ value: 'Unavailable', note: 'Check the Recording tab' })
      }
    }
    void check(0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [client, recorded])
  return <Metric label="Recording" icon={<PlayCircleOutlined/>} tone={recorded && state.value === 'Replay ready' ? 'green' : 'slate'}
    value={recorded ? state.value : 'Off'} note={recorded ? state.note : 'No consented room video'}/>
}

function TrustMetric({ activity }: { activity: NonNullable<ReturnType<typeof interviewSessionActivity>> }) {
  const { score: total, deductions } = activity.trust
  const note = total != null ? activity.observed ? 'Separate from interview marks' : 'Partial · no framing'
    : deductions > 0 ? '−' + deductions + ' pts observed · coverage unknown'
    : activity.counts.connection ? 'Connection interrupted' : 'Device coverage unknown'
  return <Metric label="Session trust" icon={<WorkspaceIcon icon="shield"><SafetyCertificateOutlined/></WorkspaceIcon>}
    value={total == null ? 'Unconfirmed' : score(total)} tone={total == null ? 'amber' : 'blue'} note={note}/>
}

function ReviewPanel({ review }: { review: Review }) {
  const { view } = review
  const [error, setError] = useState('')
  const scored = view.status === 'Completed' && view.configuration.mode !== 'Human' && view.transcriptionConsent
  const snapshot = useRoundScores(review, scored)
  const { events, ...scorecardState } = snapshot
  const activity = useMemo(() => interviewSessionActivity(view, events), [view, events])
  const cutoff = events.some(e => e.kind === 'tab-limit-reached' && e.source === 'server')
  if (view.status === 'Live' || view.status === 'Waiting' || view.status === 'Scheduled')
    return <p className="cir-notice">This round is {view.status.toLowerCase()}. Replay becomes available after the interview ends.</p>
  return <>
    <div className="cir-metrics" aria-label="Round scorecard">
      {scored && <RoundScores {...snapshot} view={view}/>}
      {activity && <TrustMetric activity={activity}/>}
      <RecordingMetric review={review}/>
    </div>
    {cutoff && <p className="cir-notice">The room closed after the tab or window switch limit. The panel records the hiring decision separately.</p>}
    {error && <p className="cir-notice" role="alert">{error}</p>}
    <InterviewEvidenceReview {...review} events={events} preferRecording scorecardState={scorecardState} onRetryRequested={snapshot.refresh}
      feedbackRevision={0} feedbackError="" feedbackLoading={false} onError={setError}/>
  </>
}

function Round({ row }: { row: RecruitmentInterview }) {
  const internal = isFrevoInterview(row.mode, row.locationOrLink)
  const [review, setReview] = useState<Review>()
  const [problem, setProblem] = useState('')
  useEffect(() => {
    if (!internal) return
    const controller = new AbortController()
    void loadRound(row, controller.signal).then(data => {
      if (!controller.signal.aborted) setReview(data)
    }).catch(error => {
      if (controller.signal.aborted) return
      setProblem(error instanceof InterviewSessionError && error.status === 410 ? 'The replay retention period has expired.'
        : 'This round has no available FrevMeet report in your access scope.')
    })
    return () => controller.abort()
  }, [row, internal])
  const decision = row.result && row.result !== 'Pending' ? row.result : 'Decision pending'
  const hasScore = Number.isFinite(row.overallScore) && (row.overallScore > 0 || !!row.submittedPanelUserIds?.length
    || row.panelFeedbackStatus?.some(person => person.submitted))
  return <section className="cir-round">
    <div className="cir-caption">
      <span>{[row.roundCode, row.scheduledStart?.replace('T', ' ').slice(0, 16), row.timeZoneId].filter(Boolean).join(' · ')}</span>
      <strong>{hasScore && 'Recorded score ' + score(row.overallScore) + ' · '}{decision}</strong>
    </div>
    {row.overallFeedback && <p className="cir-notice"><b>Round feedback</b> · {row.overallFeedback}</p>}
    {!internal ? <p className="cir-notice">This round has no FrevMeet room recording.</p>
      : problem ? <p className="cir-notice" role="status">{problem}</p>
      : review ? <ReviewPanel review={review}/> : <Spin aria-label="Loading round evidence"/>}
  </section>
}

function ProfileReview(props: Props & { onSelect: (id: number) => void }) {
  const [profile, setProfile] = useState<Profile>()
  const [error, setError] = useState('')
  const selected = props.initialInterviewId
  const { clientId, candidateId, applicationId, detail, initialRound } = props
  useEffect(() => {
    const controller = new AbortController()
    void loadProfile({ clientId, candidateId, applicationId, detail, initialRound }, controller.signal).then(data => {
      if (!controller.signal.aborted) setProfile(data)
    }).catch(() => { if (!controller.signal.aborted) setError('Could not load this application. Refresh and try again.') })
    return () => controller.abort()
  }, [clientId, candidateId, applicationId, detail, initialRound])
  if (error) return <p role="alert">{error}</p>
  if (!profile) return <Spin aria-label="Loading candidate and interview rounds"/>
  const { rounds } = profile
  const active = selected ? rounds.find(r => r.id === selected)
    : rounds.find(r => r.roomClosed || r.roomStatus === 'Completed' || r.status === 'Completed') ?? rounds[0]
  return <>
    <ProfileHeader detail={profile.detail} applicationId={applicationId} round={active}/>
    {rounds.length > 0 && <nav className="cir-rounds" aria-label="Interview rounds">
      {rounds.map(row => <button key={row.id} type="button" aria-pressed={row.id === active?.id} onClick={() => props.onSelect(row.id)}>
        <WorkspaceIcon icon="calendarCheck"><FileSearchOutlined/></WorkspaceIcon>
        <span>{row.roundCode || 'Interview'}{row.attemptNumber > 1 && ' · Attempt ' + row.attemptNumber}
          <small>{row.scheduledStart?.slice(0, 10)} · #{row.id}</small>
        </span>
      </button>)}
    </nav>}
    {active ? <Round key={active.id} row={active}/> : <Empty description={rounds.length ? 'Select an available round.' : 'No interviews for this application.'}/>}
  </>
}

function ReviewBody(props: Props) {
  const [revision, refresh] = useState(0)
  const [selected, setSelected] = useState(props.initialInterviewId)
  return <div className="cir-review">
    <div className="cir-tools"><strong>Interview rounds</strong>
      <Button size="small" icon={<ReloadOutlined/>} onClick={() => refresh(v => v + 1)}>Refresh</Button>
    </div>
    {props.applicationId > 0 && props.clientId > 0 &&
      <ProfileReview key={revision} {...props} initialInterviewId={selected} onSelect={setSelected}/>}
  </div>
}

export default function CandidateInterviewReview(props: Props) {
  const body = <ReviewBody key={[props.clientId, props.applicationId, props.candidateId, props.initialInterviewId].join(':')} {...props}/>
  return props.inline ? body : <Drawer open onClose={props.onClose} width="min(1280px, 100vw)"
    rootClassName="cir-drawer" title={<span><WorkspaceIcon icon="employeeCards"><UserOutlined/></WorkspaceIcon> Candidate profile and interview report</span>}>
    {body}
  </Drawer>
}
