import { useEffect, useRef, useState } from 'react'
import { AudioOutlined, CloseOutlined, PauseCircleFilled } from '@ant-design/icons'
import { Button } from 'antd'
import { getJsonResult } from '../services/apiClient'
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
type Session = { controller: AbortController; stream?: MediaStream; recorder?: MediaRecorder; timer?: number }

function release(s: Session) {
  window.clearTimeout(s.timer)
  s.stream?.getTracks().forEach(track => track.stop())
}

// Dictation fills an editable field. Sending the prompt always stays a separate user action.
export default function FrevoPilotMic({ purpose = 'assistant', clientId, value, onChange, disabled, maxLength = 2000, onBusy }: Props) {
  const [phase, setPhase] = useState<'idle' | 'opening' | 'listening' | 'transcribing'>('idle')
  const [language, setLanguage] = useState('en')
  const [error, setError] = useState('')
  const session = useRef<Session | null>(null)
  const current = useRef({ value, onChange, onBusy })
  useEffect(() => { current.current = { value, onChange, onBusy } }, [value, onChange, onBusy])
  useEffect(() => {
    setPhase('idle')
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

  async function start() {
    if (disabled || session.current) return
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setError('Voice input needs HTTPS and a browser with microphone support.')
      return
    }
    const s: Session = { controller: new AbortController() }
    session.current = s
    setError('')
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
      }
      recorder.start()
      setPhase('listening')
      s.timer = window.setTimeout(() => { if (recorder.state === 'recording') recorder.stop() }, 45000)
    } catch (problem) {
      finish(s, problem instanceof Error && problem.name === 'NotAllowedError'
        ? 'Allow microphone access in site settings, then retry.' : 'Microphone unavailable. Check your device and retry.')
    }
  }

  const listening = phase === 'listening'
  const active = phase !== 'idle'
  return <span className="pilot-dictation" data-listening={listening}>
    <Button size="small" htmlType="button" type="text" danger={listening} disabled={disabled || (active && !listening)}
      aria-label={listening ? 'Stop and transcribe' : 'Dictate with FrevoPilot'} title={listening ? 'Stop and transcribe' : 'Speak for up to 45 seconds. Review the text before sending.'}
      icon={listening ? <PauseCircleFilled /> : <AudioOutlined />}
      onClick={() => { if (listening) session.current?.recorder?.stop(); else void start() }} />
    {active ? <>
      <small role="status">{listening ? 'Tap to transcribe' : phase === 'opening' ? 'Allow mic…' : 'Transcribing…'}</small>
      <Button htmlType="button" size="small" type="text" aria-label="Cancel dictation" icon={<CloseOutlined />} onClick={() => session.current && finish(session.current)} />
    </> : <select aria-label="Dictation language" value={language} disabled={disabled} onChange={e => setLanguage(e.target.value)}>
      <option value="en">EN</option><option value="hi">हिंदी</option>
    </select>}
    {error && <small role="alert">{error}</small>}
  </span>
}
