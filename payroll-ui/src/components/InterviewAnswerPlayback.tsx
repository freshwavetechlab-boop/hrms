import { useEffect, useRef, useState } from 'react'
import { PlayCircleFilled } from '@ant-design/icons'
import type { InterviewRecording, InterviewSessionClient } from '../services/internalInterviewService'

export default function InterviewAnswerPlayback({ client, clips }: {
  client: InterviewSessionClient; clips: InterviewRecording[]
}) {
  const player = useRef<HTMLAudioElement>(null)
  const [loading, setLoading] = useState('')
  const [selected, setSelected] = useState('')
  const [message, setMessage] = useState('')
  const available = clips.length > 0
  useEffect(() => {
    const audio = player.current
    return () => {
      if (!audio) return
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
  }, [available])
  if (!available) return null

  const play = async (id: string) => {
    const audio = player.current
    if (!audio || loading) return
    audio.pause()
    setMessage('')
    setSelected('')
    setLoading(id)
    try {
      // Issue a fresh, scoped ticket only for the requested part. A late response
      // must not play audio after the reviewer moves to another question.
      const source = await client.recordingSource(id)
      if (audio !== player.current) return
      audio.src = source
      setSelected(id)
      await audio.play()
    } catch (error) {
      if (audio !== player.current) return
      if (error instanceof DOMException && error.name === 'NotAllowedError') setMessage('Press play in the audio controls to listen.')
      else { setSelected(''); setMessage('Unable to play this recording. Check your access and try again.') }
    } finally {
      if (audio === player.current) setLoading('')
    }
  }

  return <div className="ire-voice">
    <div className="ire-voice-parts">
      {clips.length > 1 && <strong>Original audio</strong>}
      {clips.slice().sort((a, b) => a.clipIndex! - b.clipIndex!).map(clip =>
        <button type="button" key={clip.id} disabled={!!loading} aria-pressed={selected === clip.id}
          onClick={() => void play(clip.id)}>
          <PlayCircleFilled aria-hidden="true"/>
          {loading === clip.id ? 'Loading…' : clips.length === 1 ? 'Play original audio' : 'Part ' + clip.clipIndex}
        </button>)}
    </div>
    <audio controls controlsList="nodownload" preload="none" ref={player} hidden={!selected}
      aria-label="Candidate’s original audio" crossOrigin="use-credentials"
      onError={() => { setSelected(''); setMessage('Audio unavailable. Select the clip to retry.') }}/>
    {message && <span role="status">{message}</span>}
    <span>The candidate may have edited the submitted text.</span>
  </div>
}
