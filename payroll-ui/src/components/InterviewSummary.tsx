import { lazy, Suspense, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from 'antd'
import { ArrowRightOutlined, DownOutlined } from '@ant-design/icons'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewEvent, InternalInterviewView, InternalInterviewContext } from '../types/internalInterviews'
import type { InterviewSessionClient } from '../services/internalInterviewService'
import InterviewEvidenceReview from './InterviewEvidenceReview'
import type { ArtworkName } from '../theme/workspaceIcons'
import type { RecruitmentInterview } from '../types/payroll'
import { getJsonResult } from '../services/apiClient'

const FeedbackEditor = lazy(() => import('./RecruitmentInterviewEditor'))

type SummarySection = 'history' | 'timeline' | 'review'
type SummaryProps = {
  view: InternalInterviewView
  context?: InternalInterviewContext | null
  candidate: boolean
  roomId: number
  date: ReactNode
  history: ReactNode
  timeline: ReactNode
  client: InterviewSessionClient
  events: InternalInterviewEvent[]
  onError: (message: string) => void
  departure?: 'lost' | 'left'
  rejoin?: ReactNode
  end?: ReactNode
}

export default function InterviewSummary({ context, view, candidate, roomId, date, history, timeline, client, events, onError, departure, rejoin, end }: SummaryProps) {
  const panel = !candidate && !view.isCandidate
  const canReview = panel && (view.transcriptionConsent || (view.configuration.recordingEnabled && view.recordingConsent))
  const [selected, setSelected] = useState<SummarySection | null>()
  const open = selected === undefined ? canReview && view.status === 'Completed' ? 'review' : null : selected
  const [interview, setInterview] = useState<RecruitmentInterview>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(0)
  const feedback = async () => {
    if (loading || !panel || !view.applicationId) return
    setLoading(true)
    setError('')
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      const result = await getJsonResult<RecruitmentInterview[]>('/api/recruitment/interviews?applicationId=' + view.applicationId, [], { toast: false, loader: false })
      const row = result.data.find(item => item.id === roomId && item.applicationId === view.applicationId)
      if (!row) return setError(result.error || 'This interview is no longer available to you. Check your panel assignment.')
      setInterview(row)
    } catch { setError('Unable to open feedback. Try again outside fullscreen.') }
    finally { setLoading(false) }
  }
  const navigate = useNavigate()
  const closing = view.mediaState === 'Closing'
  const completed = view.status === 'Completed'
  const title = departure ? departure === 'left' ? 'You left the interview' : 'Connection lost'
    : closing ? 'Closing the room…' : ['Closed', 'Finalizing', 'Releasing'].includes(view.mediaState || '') ? 'Room closed for everyone'
    : view.status === 'Cancelled' ? 'Interview cancelled' : view.status === 'No Show' ? 'Interview did not start' : 'Interview ended'
  const sub = events.some(e => e.source === 'server' && e.kind === 'tab-limit-reached')
    ? 'The interview ended after four reported tab or window switches. This does not decide the hiring outcome.'
    : departure ? rejoin ? 'The room is still open. You can rejoin while the interview is in progress.' : 'Rejoin is unavailable while the room is closed or unreachable.'
    : closing ? 'Waiting for the video server to confirm. FrevOne will retry automatically.'
    : candidate ? 'You can close this tab. Contact your recruiter if you have questions.'
      : completed ? 'The call has ended. Feedback and the hiring decision are separate steps.' : 'This session is no longer open to participants.'
  const sections: { key: SummarySection; name: string; icon: ArtworkName; content: ReactNode }[] = []
  if (canReview) {
    sections.push({ key: 'review', name: view.configuration.mode !== 'Human' ? 'AI evaluation report' : 'Meeting review', icon: 'pilot',
      content: <InterviewEvidenceReview context={context} client={client} view={view} events={events} onError={onError}
        feedbackRevision={saved} feedbackLoading={loading} feedbackError={error}
        onFeedback={(view.assignedPanel || view.canManage) && view.applicationId ? feedback : undefined} /> })
  }
  if (panel) sections.push({ key: 'history', name: 'Participant history', icon: 'employees', content: history })
  if (panel || view.transcriptionConsent) sections.push({ key: 'timeline', name: candidate ? 'Questions & answers' : 'Timeline & notes', icon: 'smsChat', content: timeline })
  return <section className="iv-summary" aria-label="Interview summary">
    <div className="iv-summary-card">
      <div className="iv-completion" role="status">
        <div className="iv-finish-art" aria-hidden="true"><div className="iv-camera-art" />
          <WorkspaceIcon icon={closing ? 'history' : completed ? 'activate' : 'deactivate'} />
        </div>
        <div><span className="iv-kicker">Interview · Room {roomId}</span>
          <h1>{title}</h1><p>{sub}</p></div>
      </div>
      <div className="iv-facts">
        <div><WorkspaceIcon icon="employeeId"/><div><small>Candidate</small><strong>{view.candidateName}</strong></div></div>
        <div><WorkspaceIcon icon="jobBag"/><div><small>{view.roundCode}</small><strong>{view.positionTitle}</strong></div></div>
        <div><WorkspaceIcon icon="calendarCheck"/><div><small>Scheduled time</small><strong>{date}</strong></div></div>
      </div>
      {panel && <div className="iv-next">
        <span className="iv-record-label"><i className={view.configuration.recordingEnabled ? 'enabled' : ''}/>{view.configuration.recordingEnabled ? 'Recording enabled' : 'Recording off'}</span>
        {rejoin}
        {end}
        {!departure && view.canManage && <Button size="large" onClick={() => navigate('/recruitment/interviews?decisionInterviewId=' + roomId)}>Decision or next round</Button>}
        {(view.assignedPanel || view.canManage) && !!view.applicationId && <Button size="large" type="primary" loading={loading} onClick={() => void feedback()}>
          {saved ? 'Feedback saved' : view.assignedPanel && (departure || completed) ? 'Give feedback' : 'Panel feedback'} <ArrowRightOutlined aria-hidden="true"/>
        </Button>}
      </div>}
      {error && <div role="alert" className="fm-alert">{error}</div>}
    </div>
    {panel && interview && <Suspense fallback={<p role="status">Opening feedback…</p>}>
      <FeedbackEditor mode="feedback" presentation="q" open applications={[]} interview={interview}
        ownFeedbackOnly={view.assignedPanel} readOnly={interview.status === 'Completed'}
        panelUsers={(interview.panelFeedbackStatus ?? []).map(member => ({ id: member.userId, displayName: member.displayName, email: '', clientName: '' }))}
        onClose={() => setInterview(undefined)} onSaved={() => { setSaved(n => n + 1); setInterview(undefined) }}/>
    </Suspense>}
    {!!sections.length && <div className="iv-report-links">
      {sections.map(({key, icon, name}) => <button key={key} type="button" aria-expanded={open === key}
        onClick={() => setSelected(open === key ? null : key)}>
        <WorkspaceIcon icon={icon}/>{name}<DownOutlined/>
      </button>)}
    </div>}
    {open && <div className="iv-report" key={open}>{sections.find(section => section.key === open)?.content}</div>}
  </section>
}
