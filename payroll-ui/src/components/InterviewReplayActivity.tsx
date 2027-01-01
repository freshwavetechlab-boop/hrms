import { useMemo } from 'react'
import { activeReplayMarker, replayActivity } from '../services/interviewReplayActivity'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import './InterviewReplayActivity.css'

type Props = {
  view?: InternalInterviewView
  events: InternalInterviewEvent[]
  start: string
  currentSeconds: number
  duration: number
  onSeek: (seconds: number) => void
}

function clock(seconds: number) {
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

const points = (amount: number) => (amount ? '−' : '') + amount + (amount === 1 ? ' pt' : ' pts')

export default function InterviewReplayActivity({ view, events, start, currentSeconds, duration, onSeek }: Props) {
  const { markers, score } = useMemo(() => replayActivity(events, start, view), [events, start, view])
  if (!markers.length || !(duration > 0) || !Number.isFinite(duration)) return null
  const active = activeReplayMarker(markers, currentSeconds, duration)
  return <>
    {active && <div className="ira-now" role="status" data-tone={active.tone}>
      <strong>{active.label}</strong>
      {active.detail && <span>{active.detail}</span>}
      {active.deduction != null && <b>Trust {points(active.deduction)}</b>}
    </div>}
    <section className="ira-log" aria-label="Recording activity">
      <div className="ira-key">
        <strong>Session activity</strong>
        {score != null && <span>Final session trust <b>{score}/100</b></span>}
      </div>
      <div className="ira-track" aria-hidden="true">
        <span style={{ width: Math.min(100, currentSeconds * 100 / duration) + '%' }}/>
        {markers.map(m => m.at >= 0 && m.at <= duration && <i key={m.id} data-tone={m.tone} style={{ left: m.at * 100 / duration + '%' }}/>)}
      </div>
      <p>Times are approximate. Other tabs and windows are visible only if shared and recorded. Trust points do not affect interview marks.</p>
      <div className="ira-rows" role="group" aria-label="Jump to an event">
        {markers.map(m => {
          const outside = m.at < 0 || m.at > duration
          return <button type="button" key={m.id} data-tone={m.tone} aria-current={m === active}
            disabled={outside} onClick={() => onSeek(m.at)}>
            <time>{outside ? (m.at < 0 ? 'Before video' : 'After video') : clock(m.at)}</time>
            <span>{m.label}{m.elapsedMs != null && <small> · {m.elapsedMs < 1000 ? '<1s' : Math.floor(m.elapsedMs / 1000) + 's'}</small>}
              {m.detail && <strong>{m.detail}</strong>}
            </span>
            {m.deduction != null && <b>{points(m.deduction)}</b>}
          </button>
        })}
      </div>
    </section>
  </>
}
