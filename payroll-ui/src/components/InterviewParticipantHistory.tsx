import { useMemo } from 'react'
import { CheckCircleFilled, InfoCircleOutlined } from '@ant-design/icons'
import type { InternalInterviewContext, InternalInterviewEvent } from '../types/internalInterviews'
import { interviewParticipantHistory, interviewPeople, personName, presenceLabels } from '../services/interviewParticipantHistory'

const date = (value: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')

type Props = { events: InternalInterviewEvent[]; candidateName: string; context: InternalInterviewContext | null }

export default function InterviewParticipantHistory({ events, candidateName, context }: Props) {
  const rows = useMemo(() => interviewParticipantHistory(events), [events])
  const people = useMemo(() => interviewPeople(events, rows, candidateName, context), [events, rows, candidateName, context])
  const count = people.filter(person => person.verified).length
  return <section className="iv-log iv-attendees">
    <header><h3>Participants</h3><span>{count ? count + ' confirmed by FrevMeet' : 'No confirmed connections'}</span></header>
    <div className="iv-scroll" role="region" aria-label="Interview participants" tabIndex={0}>
      {people.map(person => <div key={person.identity} className="iv-person">
        <span className="iv-initial" aria-hidden="true">{person.name.slice(0, 1).toUpperCase()}</span>
        <div><b>{person.name}</b><small>{person.role}</small></div>
        <div className={person.verified ? 'iv-confirmed' : ''}>
          <strong>{person.verified && <CheckCircleFilled aria-label="Confirmed by FrevMeet" />} {person.signal}</strong>
          {person.time && <small title={date(person.time).toLocaleString()}>{date(person.time).toLocaleTimeString()}</small>}
        </div>
      </div>)}
      {!!rows.length && <details className="iv-connection-log">
        <summary>FrevMeet connection history ({rows.length})</summary>
        {rows.map(row => <div key={row.id} className="iv-log-entry">
          <b>{['Panel user', 'Candidate', 'Guest'].includes(row.role) ? personName(row.identity, candidateName, context) : row.role} · {presenceLabels[row.eventType]}</b>
          <small>{date(row.occurredAtUtc).toLocaleString()} · Received {date(row.receivedAtUtc).toLocaleString()}</small>
        </div>)}
      </details>}
    </div>
    {count !== people.length && <p className="iv-hint"><InfoCircleOutlined /> Only FrevMeet can confirm a call connection. Lobby, panel and browser activity are shown separately.</p>}
    {rows.some(row => row.eventType === 'participant_observed') && <p className="iv-hint">“Seen in call” shows when FrevMeet first confirmed the connection. The exact join time is unavailable.</p>}
  </section>
}
