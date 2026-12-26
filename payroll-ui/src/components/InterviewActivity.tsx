import { useMemo, useState, type ReactNode } from 'react'
import { EditOutlined, InfoCircleOutlined, MessageOutlined } from '@ant-design/icons'
import type { InternalInterviewContext, InternalInterviewEvent } from '../types/internalInterviews'
import { activityDetail, activityLabel, interviewActivity } from '../services/interviewActivity'
import { eventAuthor } from '../services/interviewParticipantHistory'

const categories = { notes: 'Notes', session: 'Session', browser: 'Browser' }
type Category = keyof typeof categories
type Props = {
  events: InternalInterviewEvent[]; context: InternalInterviewContext | null; candidate: boolean
  finished: boolean; children: ReactNode
}

function ActivityList({ items, label, context, questions = false }: {
  items: InternalInterviewEvent[]; label: string; context: InternalInterviewContext | null; questions?: boolean
}) {
  if (!items.length) return <p className="iv-empty">{questions ? 'No written questions or answers.' : 'No entries yet.'}</p>
  return <div className="iv-scroll" role="region" aria-label={label} tabIndex={0}>
    {items.map(event => {
      const detail = activityDetail(event)
      const time = new Date(/Z$|[+-]\d\d:\d\d$/.test(event.createdAtUtc) ? event.createdAtUtc : event.createdAtUtc + 'Z')
      return <section key={event.id} id={questions ? 'interview-event-' + event.id : undefined} className="iv-log-entry">
        <div><b>{event.kind === 'note' ? eventAuthor(event.actor, context) : activityLabel(event.kind)}</b>
          <time title={time.toLocaleString()}>{time.toLocaleTimeString()}</time></div>
        {event.kind !== 'note' && <small>{eventAuthor(event.actor, context)}</small>}
        {detail && <p>{detail}</p>}
      </section>
    })}
  </div>
}

export default function InterviewActivity({ events, context, candidate, finished, children }: Props) {
  const groups = useMemo(() => interviewActivity(events, finished), [events, finished])
  const [selected, setSelected] = useState<Category | null>(null)
  const current = selected ?? (groups.notes.length ? 'notes' : 'session')
  const showQuestions = candidate || !finished || groups.questions.length > 0
  return <div className="internal-interview-columns iv-activity">
    {showQuestions && <section className="iv-log">
      <header><h3><MessageOutlined /> Questions &amp; answers</h3><span>{groups.questions.length}</span></header>
      <ActivityList items={groups.questions} label="Questions and answers" context={context} questions />
      {children}
    </section>}
    {!candidate && <section className="iv-log">
      <header><h3><EditOutlined /> Panel notes &amp; activity</h3></header>
      <div className="iv-log-switch" role="group" aria-label="Activity type">
        {(Object.keys(categories) as Category[]).map(key => <button key={key} type="button" aria-pressed={key === current}
          onClick={() => setSelected(key)}>{categories[key]} <span>{groups[key].length}</span></button>)}
      </div>
      {current === 'browser' && <p className="iv-hint"><InfoCircleOutlined /> Reported by browsers for review only. These events cannot confirm attendance or misconduct.</p>}
      <ActivityList key={current} items={groups[current]} label={categories[current] + ' activity'} context={context} />
    </section>}
  </div>
}
