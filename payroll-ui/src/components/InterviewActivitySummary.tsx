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

export function InterviewActivitySummary({ view, events, onOpen }: Props & { onOpen?: () => void }) {
  const activity = useInterviewActivity({ view, events })
  if (!activity) return null
  const { coverage, counts, framing, observed, frameState, timeline } = activity
  const live = view.status === 'Live' && activity.guided
  const framingLabel = frameState === 'frame-unavailable' ? 'Unavailable' : frameState === 'frame-check-off' ? 'Paused / off'
    : frameState ? 'Active' : live ? 'Unconfirmed' : observed ? 'Reported' : 'No reports'
  const current = timeline.filter(row => row.ongoing && ongoingKinds.has(row.kind))
  return <section className="iv-activity-summary" aria-label="Session activity for panel review">
    <div className="iv-activity-title">
      <div><strong>Session trust</strong>
        <span>Camera + entire screen coverage</span></div>
      <b title={coverage ? duration(coverage.coveredMs) + ' of ' + duration(coverage.totalMs) : 'Waiting for complete device timings'}>
        {coverage ? coverage.percent + '%' : '—'}
      </b>
    </div>
    <div className="iv-activity-counts">
      <span>Tab / window <b>{counts.focus}</b></span>
      <span>No face <b>{observed ? framing.empty : '—'}</b></span>
      <span>Multiple faces <b>{observed ? framing.multiple : '—'}</b></span>
      <span>Off centre <b>{observed ? framing.offset : '—'}</b></span>
    </div>
    <div className="iv-activity-notice">
      <span>Framing · {framingLabel}</span>
      {onOpen && <button type="button" onClick={onOpen}>Session activity</button>}
    </div>
    {current.map(row => <div className="iv-activity-current" key={row.id}>
      <strong>{activityLabel(row.kind)}</strong> · {duration(row.elapsedMs!)}
    </div>)}
    <span>Browser estimates. Focus and framing don’t affect scores.</span>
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
  const { started, counts, framing, observed, coverage, timeline } = activity
  return <section className="ire-section ire-activity" aria-label="Candidate browser reports">
    <header>
      <div>
        <h2>Session trust · Device coverage</h2>
        <p>Share of AI question time with camera and entire screen reported on.</p>
      </div>
      <div>
        <strong>{coverage ? coverage.percent + '%' : 'Unknown'}</strong>
        {coverage && <p>{duration(coverage.coveredMs)} of {duration(coverage.totalMs)}</p>}
      </div>
    </header>
    {!started ? <p>No FrevoPilot question session recorded.</p>
      : !coverage && <p>Incomplete timing or device reports. Coverage cannot be confirmed.</p>}
    <dl>
      <div><dt>Tab or window</dt><dd>{counts.focus}</dd></div>
      <div><dt>Camera off</dt><dd>{counts.camera}</dd></div>
      <div><dt>Screen changes</dt><dd>{counts.screen}</dd></div>
      <div><dt>Connection lost</dt><dd>{counts.connection}</dd></div>
      <div><dt>No face</dt><dd>{observed ? framing.empty : '—'}</dd></div>
      <div><dt>Multiple faces</dt><dd>{observed ? framing.multiple : '—'}</dd></div>
      <div><dt>Off centre</dt><dd>{observed ? framing.offset : '—'}</dd></div>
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
