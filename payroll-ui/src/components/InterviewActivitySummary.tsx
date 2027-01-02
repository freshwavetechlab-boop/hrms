import { useEffect, useMemo, useState } from 'react'
import { activityLabel } from '../services/interviewActivity'
import { interviewSessionActivity } from '../services/interviewSessionActivity'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import './InterviewActivitySummary.css'

type Props = { view: InternalInterviewView; events: InternalInterviewEvent[] }
const ongoingKinds = new Set(['frame-empty', 'frame-multiple', 'frame-offset', 'question-hidden', 'question-window',
  'camera-off', 'screen-off', 'screen-window', 'screen-tab', 'connection-lost'])

function duration(ms: number) {
  if (ms < 1000) return ms ? 'Under 1s' : '0s'
  const seconds = Math.floor(ms / 1000)
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
}

function useInterviewActivity({ view, events }: Props) {
  const [now, setNow] = useState(Date.now)
  const running = view.status === 'Live' && !view.isCandidate && view.configuration.mode !== 'Human'
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  return useMemo(() => interviewSessionActivity(view, events, now), [view, events, now])
}

type Activity = NonNullable<ReturnType<typeof interviewSessionActivity>>

function TrustTitle({ activity, report = false }: { activity: Activity; report?: boolean }) {
  const { coverage, trust, observed } = activity
  const Title = report ? 'h2' : 'strong'
  return <div className="iv-activity-title">
    <div>
      <Title>Session trust</Title>
      <span>Device coverage {coverage ? coverage.percent + '%' : 'unconfirmed'}</span>
      {trust.score == null && trust.deductions > 0 && <span> · Recorded deductions −{trust.deductions} pts</span>}
    </div>
    <div className="iv-trust-score">
      {trust.score != null && !observed && <span>Partial · no framing</span>}
      <b>{trust.score ?? '—'}{trust.score != null && <small>/100</small>}</b>
    </div>
  </div>
}

function TrustBreakdown({ activity }: { activity: Activity }) {
  const { coverage, trust, observed } = activity
  return <div className="iv-trust-breakdown">
    <div className="iv-trust-line">
      <span>Camera + entire screen{coverage && <small>{duration(coverage.coveredMs)} of {duration(coverage.totalMs)}</small>}</span>
      <b>{coverage ? coverage.percent + ' pts' : 'Unknown'}</b>
    </div>
    {trust.rules.map(rule => <div className="iv-trust-line" key={rule.label}>
      <span>{rule.label}{rule.count != null && <strong> × {rule.count}</strong>}
        <small>{rule.points} pt{rule.points === 1 ? '' : 's'} each
          {rule.stepSeconds && ' + 1 per full ' + rule.stepSeconds + 's in each episode'}
          {!!rule.extra && ' (' + rule.extra + (rule.extra === 1 ? ' interval)' : ' intervals)')}
          {' · Max ' + rule.cap}</small>
      </span>
      <b data-loss={!!rule.deduction}>{rule.deduction == null ? '—' : rule.deduction ? '−' + rule.deduction : '0'}</b>
    </div>)}
    <span>Start with device coverage. Subtract the points shown, down to zero. A switch counts once until the tab or window regains focus.</span>
    <span>{observed ? 'Framing requires three consecutive readings. Off-centre alerts require at least six seconds. Extra time starts at detection.'
      : 'No framing reports. Only device coverage and tab or window switches are included.'}</span>
    {observed && <span>Face checks can miss small faces or count a photo on a screen. They cannot identify phones or confirm another person was present.</span>}
  </div>
}

export function InterviewActivitySummary({ view, events, onOpen }: Props & { onOpen?: () => void }) {
  const activity = useInterviewActivity({ view, events })
  if (!activity) return null
  const { trust, observed, frameState, timeline } = activity
  const live = view.status === 'Live' && activity.guided
  const framingLabel = frameState === 'frame-unavailable' ? 'Unavailable' : frameState === 'frame-check-off' ? 'Paused / off'
    : frameState ? 'Active' : live ? 'Unconfirmed' : observed ? 'Reported' : 'No reports'
  const current = timeline.filter(row => row.ongoing && ongoingKinds.has(row.kind))
  return <section className="iv-activity-summary" aria-label="Session activity for panel review">
    <TrustTitle activity={activity}/>
    {!activity.coverage && activity.counts.connection > 0 &&
      <span>Connection interrupted. Device time is incomplete, so the total is unavailable.</span>}
    <div className="iv-activity-counts">
      {trust.rules.map(rule => <span key={rule.label}>{rule.label}
        <b>{rule.count ?? '—'}{!!rule.deduction && <em>−{rule.deduction} {rule.deduction === 1 ? 'pt' : 'pts'}</em>}</b>
      </span>)}
    </div>
    <div className="iv-activity-notice">
      <span>Framing · {framingLabel}</span>
      {onOpen && <button type="button" onClick={onOpen}>Session activity</button>}
    </div>
    {current.map(row => <div className="iv-activity-current" key={row.id}>
      <strong>{activityLabel(row.kind)}</strong> · {duration(row.elapsedMs!)}
    </div>)}
    <details className="iv-trust-details">
      <summary>How points are calculated</summary>
      <TrustBreakdown activity={activity}/>
    </details>
    <span>Session conditions only. These estimates do not establish cheating or change interview marks.</span>
  </section>
}

function ActivityClock({ ms }: { ms: number }) {
  if (!Number.isFinite(ms)) return <>Unknown</>
  const time = new Date(ms)
  return <time dateTime={time.toISOString()} title={time.toLocaleString()}>{time.toLocaleTimeString()}</time>
}

export function SessionActivity({ view, events }: Props) {
  const activity = useInterviewActivity({ view, events })
  if (!activity) return null
  const { started, counts, coverage, timeline } = activity
  return <section className="ire-section ire-activity" aria-label="Candidate browser reports">
    <header><TrustTitle activity={activity} report/></header>
    {!started ? <p>No FrevoPilot question session recorded.</p>
      : !coverage && <p>Incomplete timing or device reports. Coverage cannot be confirmed.</p>}
    {started && <TrustBreakdown activity={activity}/>}
    <dl>
      <div><dt>Camera off</dt><dd>{counts.camera}</dd></div>
      <div><dt>Screen changes</dt><dd>{counts.screen}</dd></div>
      <div><dt>Connection lost</dt><dd>{counts.connection}</dd></div>
    </dl>
    <p>Counts cover AI questions only. Browser reports can be incomplete. Lighting and camera placement affect framing.
      These signals cannot establish gaze or outside assistance. They do not change interview marks.</p>
    <h3>Event history · {timeline.length}</h3>
    <p>Local times. Durations run from detection to the reported change. A single switch may create several entries.
      “Received” means the browser supplied no usable start time.</p>
    {!!timeline.length && <div className="ire-activity-log" tabIndex={0} role="region" aria-label="Session event history">
      <table>
        <thead><tr><th scope="col">Start</th><th scope="col">Event</th><th scope="col">End</th><th scope="col">Duration</th></tr></thead>
        <tbody>{timeline.map(row => <tr key={row.id} className={row.ongoing ? 'ire-live-row' : undefined}>
          <td>{row.receiptOnly && <small>Received </small>}<ActivityClock ms={row.at}/></td>
          <td>{activityLabel(row.kind)}</td>
          <td>{row.endedAt != null ? <ActivityClock ms={row.endedAt}/> : row.ongoing ? 'Ongoing' : row.interval ? 'Unconfirmed' : '—'}</td>
          <td>{row.elapsedMs != null ? duration(row.elapsedMs) : row.interval ? 'Unknown' : 'Instant'}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>
}
