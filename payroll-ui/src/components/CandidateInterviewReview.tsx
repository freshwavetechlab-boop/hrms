import { useEffect, useState } from 'react'
import { Button, Drawer, Empty, Spin } from 'antd'
import { FileSearchOutlined, ReloadOutlined, UserOutlined } from '@ant-design/icons'
import { getJsonResult } from '../services/apiClient'
import { getApplicationsPage } from '../services/recruitmentTalentService'
import { getInternalInterviewContext, InterviewSessionClient, InterviewSessionError } from '../services/internalInterviewService'
import { isFrevoInterview } from '../services/interviewDelivery'
import { interviewSessionActivity } from '../services/interviewSessionActivity'
import { recruitmentEligibility } from '../utils/recruitmentEligibility'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { RecruitmentCandidateDetail, RecruitmentInterview } from '../types/payroll'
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
  const events: InternalInterviewEvent[] = []
  // The API pages by event ID. A long interview can have more than 500 activity events.
  let cursor = 0
  while (!signal.aborted) {
    const page = await client.events(cursor)
    for (const event of page) {
      if (event.interviewId !== row.id || !(event.id > cursor)) throw new Error('The interview timeline is incomplete.')
      events.push(event)
      cursor = event.id
    }
    if (page.length < 500) break
  }
  return { client, view, context, events }
}

function ProfileHeader({ detail, applicationId, round }: { detail?: RecruitmentCandidateDetail; applicationId: number; round?: RecruitmentInterview }) {
  const person = detail?.candidate
  const application = detail?.applications.find(a => a.id === applicationId)
  const scores = detail?.scores.filter(s => s.applicationId === applicationId) ?? []
  const current = scores.find(s => s.isCurrent)
  const ats = current?.overrideScore ?? current?.totalScore ?? application?.atsScore
  const eligibility = recruitmentEligibility(current ?? application ?? {})
  const skills = detail?.skills.map(skill => skill.skillName).filter(Boolean) ?? []
  return <section className="cir-profile">
    <div className="cir-person">
      <span className="cir-icon"><WorkspaceIcon icon="employeeId"><UserOutlined/></WorkspaceIcon></span>
      <div><h2>{person?.candidateName || round?.candidateName || 'Candidate'}</h2>
        <p>{[application?.positionTitle || round?.positionTitle, application?.applicationCode, application?.currentStage].filter(Boolean).join(' · ')}</p>
        <p>{[person?.email || round?.candidateEmail, person?.phone, person?.currentLocation].filter(Boolean).join(' · ')}</p>
      </div>
      {application && <div className="cir-ats"><small>ATS match</small><strong>{eligibility.showScore ? score(ats) : eligibility.label}</strong></div>}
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
      {scores.length > 0 ? <RecruitmentAtsScoreDetails display="inline" scores={scores} applications={[application]} showEligibilityReview={false}/>
        : <p>No detailed ATS assessment saved for this application.</p>}
    </details>}
  </section>
}

function ReviewPanel({ review }: { review: Review }) {
  const { view, client, events } = review
  const [error, setError] = useState('')
  const [card, setCard] = useState<InterviewScorecard>()
  const activity = interviewSessionActivity(view, events)
  const cutoff = events.some(e => e.kind === 'tab-limit-reached' && e.source === 'server')
  const recorded = view.configuration.recordingEnabled && view.recordingConsent
  const scored = view.status === 'Completed' && view.configuration.mode !== 'Human' && view.transcriptionConsent
  useEffect(() => {
    if (!scored) return
    let active = true
    void client.scorecard().then(data => {
      if (active && data.interviewId === client.id && data.panel) setCard(data)
    }).catch(() => { if (active) setError('Could not load the scorecard. Open Score comparison to retry.') })
    return () => { active = false }
  }, [client, scored])
  if (view.status === 'Live' || view.status === 'Waiting' || view.status === 'Scheduled')
    return <p className="cir-notice">This round is {view.status.toLowerCase()}. Replay becomes available after the interview ends.</p>
  return <>
    <div className="cir-metrics" aria-label="Round scorecard">
      {scored && <>
        <div><span>FrevoPilot</span><b>{card?.panel.awaitingOwn ? 'After feedback' : score(card?.marks?.total)}</b></div>
        <div><span>{card?.panel.method === 'Own' ? 'Your score' : 'Panel score'}</span><b>{score(card?.panel.total)}</b></div>
      </>}
      {activity && <div><span>Session trust{activity.trust.score != null && !activity.observed ? ' · partial' : ''}</span><b>{score(activity.trust.score)}</b></div>}
      <div><span>Recording</span><b>{recorded ? view.mediaState === 'Finalizing' ? 'Processing' : 'Enabled' : 'Off'}</b></div>
    </div>
    {cutoff && <p className="cir-notice">The room closed after the tab or window switch limit. The panel records the hiring decision separately.</p>}
    {error && <p className="cir-notice" role="alert">{error}</p>}
    <InterviewEvidenceReview {...review} preferRecording feedbackRevision={0} feedbackError="" feedbackLoading={false} onError={setError}/>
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
