import { useEffect, useRef, useState } from 'react'
import { Button, Space, Tag } from 'antd'
import type { InterviewRecording, InterviewSessionClient } from '../services/internalInterviewService'
import type { InternalInterviewEvent } from '../types/internalInterviews'

const utc = (value: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')

export default function InterviewRecordingReview({ client, events, onError }: {
  client: InterviewSessionClient; events: InternalInterviewEvent[]; onError: (message: string) => void
}) {
  const [recordings, setRecordings] = useState<InterviewRecording[]>([])
  const [selected, setSelected] = useState<InterviewRecording>()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [currentSeconds, setCurrentSeconds] = useState(0)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    let active = true
    const load = () => void client.recordings().then(value => { if (active) setRecordings(value) }).catch(error => { if (active) onError(error instanceof Error ? error.message : 'Recording metadata unavailable.') })
    load(); const timer = window.setInterval(load, 15000)
    return () => { active = false; window.clearInterval(timer) }
  }, [client, onError])
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const open = async (record: InterviewRecording) => {
    setBusy(true)
    try { const source = await client.recordingSource(record.id); if (mounted.current) { setUrl(source); setSelected(record); setCurrentSeconds(0) } }
    catch (error) { if (mounted.current) onError(error instanceof Error ? error.message : 'Recording could not be opened.') }
    finally { if (mounted.current) setBusy(false) }
  }
  const seconds = (event: InternalInterviewEvent) => event.kind === 'room-transcript' ? (event.offsetMs || 0) / 1000
    : selected ? Math.max(0, (utc(event.createdAtUtc).getTime() - utc(selected.startedAtUtc).getTime()) / 1000) : 0
  const timeline = events.filter(e => ['question', 'answer', 'transcript', 'room-transcript'].includes(e.kind)).sort((a, b) => seconds(a) - seconds(b))
  const activeEvent = selected ? [...timeline].reverse().find(e => seconds(e) <= currentSeconds) : undefined
  return <div className="ire-replay">
      {!recordings.length && <p>No recordings are available for this interview.</p>}
      {recordings.map(record => <Space wrap key={record.id}><Tag color={record.status === 'Ready' ? 'green' : record.status === 'Failed' ? 'red' : 'orange'}>{record.status}</Tag><span>{utc(record.startedAtUtc).toLocaleString()}</span><Button loading={busy} disabled={record.status !== 'Ready'} onClick={() => void open(record)}>Load protected replay</Button></Space>)}
      {url && <><video ref={video} crossOrigin="use-credentials" src={url} preload="metadata" controls playsInline style={{ width: '100%', maxHeight: 420 }} onError={() => { setUrl(''); onError('Protected replay stopped. Check your login, recording access and API connectivity, then load it again.') }} onTimeUpdate={() => setCurrentSeconds(video.current?.currentTime ?? 0)} />
        <small>Transcript markers use server event timestamps. Voice answer submission is not word-level speech alignment.</small>
        {timeline.map(event => <section key={event.id} className={`interview-timeline-item ${activeEvent?.id === event.id ? 'interview-evidence-active' : ''}`}><Button size="small" onClick={() => { if (video.current) video.current.currentTime = seconds(event) }}>Seek {Math.floor(seconds(event))}s</Button><p>{event.text}</p></section>)}</>}
  </div>
}
