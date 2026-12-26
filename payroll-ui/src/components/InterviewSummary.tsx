import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from 'antd'
import { ArrowRightOutlined, DownOutlined } from '@ant-design/icons'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewView } from '../types/internalInterviews'
import type { ArtworkName } from '../theme/workspaceIcons'

type SummarySection = 'history' | 'timeline' | 'review'
type SummaryProps = {
  view: InternalInterviewView
  candidate: boolean
  roomId: number
  date: ReactNode
  history: ReactNode
  timeline: ReactNode
  review: ReactNode
}

export default function InterviewSummary({ view, candidate, roomId, date, history, timeline, review }: SummaryProps) {
  const [open, setOpen] = useState<SummarySection | null>(null)
  const navigate = useNavigate()
  const closing = view.mediaState === 'Closing'
  const completed = view.status === 'Completed'
  const title = closing ? 'Closing the room…' : view.mediaState === 'Closed' ? 'Room closed for everyone'
    : view.status === 'Cancelled' ? 'Interview cancelled' : view.status === 'No Show' ? 'Interview did not start' : 'Interview ended'
  const sub = closing ? 'Waiting for the video server to confirm. FrevOne will retry automatically.'
    : candidate ? 'You can close this tab. Contact your recruiter if you have questions.'
      : completed ? 'The call has ended. Feedback and the hiring decision are separate steps.' : 'This session is no longer open to participants.'
  const sections: { key: SummarySection; name: string; icon: ArtworkName; content: ReactNode }[] = []
  if (!candidate) sections.push({ key: 'history', name: 'Participant history', icon: 'employees', content: history })
  if (!candidate || view.transcriptionConsent) sections.push({ key: 'timeline', name: candidate ? 'Questions & answers' : 'Timeline & notes', icon: 'smsChat', content: timeline })
  if (!candidate && (view.configuration.recordingEnabled || view.transcriptionConsent)) {
    sections.push({ key: 'review', name: 'Recording & review', icon: 'mailPreview', content: review })
  }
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
      {!candidate && <div className="iv-next">
        <span className="iv-record-label"><i className={view.configuration.recordingEnabled ? 'enabled' : ''}/>{view.configuration.recordingEnabled ? 'Recording enabled' : 'Recording off'}</span>
        {view.canManage && <Button size="large" onClick={() => navigate('/recruitment/interviews?decisionInterviewId=' + roomId)}>Decision or next round</Button>}
        <Button size="large" type="primary" onClick={() => navigate('/recruitment/interviews?feedbackInterviewId=' + roomId)}>Panel feedback <ArrowRightOutlined/></Button>
      </div>}
    </div>
    {!!sections.length && <div className="iv-report-links">
      {sections.map(({key, icon, name}) => <button key={key} type="button" aria-expanded={open === key}
        onClick={() => setOpen(open === key ? null : key)}>
        <WorkspaceIcon icon={icon}/>{name}<DownOutlined/>
      </button>)}
    </div>}
    {open && <div className="iv-report" key={open}>{sections.find(section => section.key === open)?.content}</div>}
  </section>
}
