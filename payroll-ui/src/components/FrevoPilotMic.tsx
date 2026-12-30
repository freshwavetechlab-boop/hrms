import { useEffect, useRef, useState } from 'react'
import { CloseOutlined, DownOutlined } from '@ant-design/icons'
import { getJsonResult } from '../services/apiClient'
import { watchInterviewMicrophone } from '../services/interviewDeviceCheck'
import { CallIcon, VoiceRipples } from './InterviewControls'
import './FrevoPilotMic.css'

type Props = {
  purpose?: 'hiring' | 'analytics' | 'assistant'
  clientId?: number
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  maxLength?: number
  onBusy?: (active: boolean) => void
}
type Session = {
  controller: AbortController
  stream?: MediaStream
  recorder?: MediaRecorder
  timer?: number
  clock?: number
  stopMeter?: () => void
}

function release(s: Session) {
  window.clearTimeout(s.timer)
  window.clearInterval(s.clock)
  s.stopMeter?.()
  s.stopMeter = undefined
  s.stream?.getTracks().forEach(track => track.stop())
  s.stream = undefined
}

// Dictation fills an editable field. Sending the prompt always stays a separate user action.
export default function FrevoPilotMic({ purpose = 'assistant', clientId, value, onChange, disabled, maxLength = 2000, onBusy }: Props) {
  const [phase, setPhase] = useState<'idle' | 'opening' | 'listening' | 'transcribing'>('idle')
  const [language, setLanguage] = useState('en')
  const [speaking, setSpeaking] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const session = useRef<Session | null>(null)
  const current = useRef({ value, onChange, onBusy })
  useEffect(() => { current.current = { value, onChange, onBusy } }, [value, onChange, onBusy])
  useEffect(() => {
    setPhase('idle')
    setError('')
    return () => {
      const s = session.current
      if (!s) return
      session.current = null
      s.controller.abort()
      release(s)
      current.current.onBusy?.(false)
    }
  }, [clientId, purpose, disabled])

  function finish(s: Session, problem = '') {
    if (session.current !== s) return
    session.current = null
    s.controller.abort()
    release(s)
    setError(problem)
    setPhase('idle')
    current.current.onBusy?.(false)
  }

  function stop(s: Session) {
    if (session.current !== s || s.recorder?.state !== 'recording') return
    // MediaRecorder delivers the final chunk before onstop. Stop and the limit use the same path.
    s.recorder.stop()
    release(s)
    setPhase('transcribing')
  }

  async function start() {
    if (disabled || session.current) return
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setError('Voice input needs HTTPS and a browser with microphone support.')
      return
    }
    const s: Session = { controller: new AbortController() }
    session.current = s
    setError('')
    setSpeaking(false)
    setSeconds(0)
    setPhase('opening')
    current.current.onBusy?.(true)
    try {
      s.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
      if (s.controller.signal.aborted) { release(s); return }
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']
        .find(type => MediaRecorder.isTypeSupported(type))
      if (!mimeType) { finish(s, 'This browser cannot record supported audio. Try Chrome or Edge.'); return }
      const recorder = new MediaRecorder(s.stream, { mimeType, audioBitsPerSecond: 48000 })
      s.recorder = recorder
      const chunks: Blob[] = []
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      recorder.onerror = () => finish(s, 'Recording failed. Check the microphone and retry.')
      recorder.onstop = async () => {
        release(s)
        if (s.controller.signal.aborted) return
        const audio = new Blob(chunks, { type: mimeType.split(';')[0] })
        if (!audio.size || audio.size > 4 * 1024 * 1024) { finish(s, 'Record a shorter, audible prompt.'); return }
        setPhase('transcribing')
        const query = new URLSearchParams({ purpose, language })
        if (clientId) query.set('clientId', String(clientId))
        try {
          const result = await getJsonResult('/api/agentic/transcribe?' + query, { text: '' }, {
            method: 'POST', body: audio, headers: { 'Content-Type': audio.type },
            signal: s.controller.signal, timeoutMs: 95000, loader: false, toast: false,
          })
          if (s.controller.signal.aborted) return
          const words = result.data?.text?.trim()
          if (!result.ok || !words) { finish(s, result.error || 'No speech detected. Try again or type your prompt.'); return }
          const next = [current.current.value.trimEnd(), words].filter(Boolean).join(' ')
          if (next.length > maxLength) { finish(s, 'That would exceed ' + maxLength + ' characters. Try a shorter phrase.'); return }
          current.current.onChange(next)
          finish(s)
        } catch { finish(s, 'Transcription failed. Try again or type your prompt.') }
      }
      recorder.start()
      setPhase('listening')
      const started = performance.now()
      s.clock = window.setInterval(() => setSeconds(Math.min(45, Math.floor((performance.now() - started) / 1000))), 1000)
      s.timer = window.setTimeout(() => stop(s), 45000)
      // Visual feedback uses the same track. A browser without an audio meter can still dictate.
      try {
        let lastSound = -Infinity
        s.stopMeter = watchInterviewMicrophone(s.stream, level => {
          const now = performance.now()
          if (level >= 4) {
            if (now - lastSound < 200) setSpeaking(true)
            lastSound = now
          } else if (now - lastSound > 380) setSpeaking(false)
        }, () => setSpeaking(false))
      } catch { /* The meter is optional. */ }
    } catch (problem) {
      finish(s, problem instanceof Error && problem.name === 'NotAllowedError'
        ? 'Allow microphone access in site settings, then retry.' : 'Microphone unavailable. Check your device and retry.')
    }
  }

  const listening = phase === 'listening'
  const active = phase !== 'idle'
  const status = phase === 'opening' ? 'Allow mic…' : phase === 'transcribing' ? 'Transcribing…' : ''
  return <span className="pilot-dictation" data-phase={phase}>
    <span className="pilot-mic-bar">
      <button type="button" className="pilot-mic-toggle" disabled={disabled || (active && !listening)}
        aria-label={listening ? 'Stop and transcribe' : status || 'Dictate with FrevoPilot'}
        title={listening ? 'Stop recording and fill the text field' : status || 'Speak for up to 45 seconds'}
        onClick={() => { if (session.current) stop(session.current); else void start() }}>
        <span className="pilot-mic-orb" aria-hidden="true">
          {listening && speaking && <VoiceRipples />}
          {listening ? <span className="pilot-mic-stop" /> : phase === 'transcribing'
            ? <span className="pilot-mic-wave"><i/><i/><i/><i/><i/></span> : <CallIcon icon="mic" />}
        </span>
        {listening && <>Stop <span className="pilot-mic-time">0:{String(seconds).padStart(2, '0')}</span></>}
        {status && <span>{status}</span>}
      </button>
      {active ? <button type="button" className="pilot-mic-cancel" aria-label="Cancel dictation"
        title={listening ? 'Discard recording' : 'Cancel dictation'} onClick={() => session.current && finish(session.current)}>
        <CloseOutlined />
      </button> : <span className="pilot-mic-language">
        <select aria-label="Dictation language" value={language} disabled={disabled} onChange={e => setLanguage(e.target.value)}>
          <option value="en">EN</option><option value="hi">हिंदी</option>
        </select>
        <DownOutlined aria-hidden="true" />
      </span>}
    </span>
    <span className="pilot-mic-status" role="status">{listening ? 'Recording' : status}</span>
    {error && <small role="alert">{error}</small>}
  </span>
}
