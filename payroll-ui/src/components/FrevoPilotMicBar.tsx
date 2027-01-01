import type { ReactNode } from 'react'
import { CallIcon, VoiceRipples } from './InterviewControls'
import './FrevoPilotMic.css'

type Props = {
  phase: 'idle' | 'opening' | 'listening' | 'transcribing'
  speaking: boolean
  time: string
  disabled?: boolean
  label?: string
  onToggle: () => void
  onCancel: () => void
  error?: string
  children?: ReactNode
}

// Share the control, not the recorder. The interview must use its existing room mic.
export default function FrevoPilotMicBar({ phase, speaking, time, disabled, label, onToggle, onCancel, error, children }: Props) {
  const listening = phase === 'listening'
  const active = phase !== 'idle'
  const status = phase === 'opening' ? 'Allow mic…' : phase === 'transcribing' ? 'Transcribing…' : ''
  return <span className="pilot-dictation" data-phase={phase}>
    <span className="pilot-mic-bar">
      <button type="button" className="pilot-mic-toggle" disabled={active ? !listening : disabled}
        aria-label={listening ? 'Stop and transcribe' : status || label || 'Dictate with FrevoPilot'}
        title={listening ? 'Stop recording and fill the text field' : status || label || 'Speak for up to 45 seconds'}
        onClick={onToggle}>
        <span className="pilot-mic-orb" aria-hidden="true">
          {listening && speaking && <VoiceRipples />}
          {listening ? <span className="pilot-mic-stop" /> : phase === 'transcribing'
            ? <span className="pilot-mic-wave"><i/><i/><i/><i/><i/></span> : <CallIcon icon="mic" />}
        </span>
        {listening ? <>Stop <span className="pilot-mic-time">{time}</span></> : status || label}
      </button>
      {active ? <button type="button" className="pilot-mic-cancel" aria-label="Cancel dictation"
        title={listening ? 'Discard recording' : 'Cancel dictation'} onClick={onCancel}>
        <CallIcon icon="close" />
      </button> : children}
    </span>
    <span className="pilot-mic-status" role="status">{listening ? 'Recording' : status}</span>
    {error && <small role="alert">{error}</small>}
  </span>
}
