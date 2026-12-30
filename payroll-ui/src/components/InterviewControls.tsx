import { createContext, useContext, type ReactNode } from 'react'
import { participantLabel } from '../services/interviewCall'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import './VoiceRipples.css'

export function VoiceRipples() {
  return <span className="iv-voice-ripples" aria-hidden="true"><i/><i/><i/><i/><i/><i/></span>
}

export function ParticipantName({ name, localLabel, suffix }: { name: string; localLabel?: string; suffix?: string }) {
  const { label, guest } = participantLabel(name)
  const text = (localLabel || label) + (suffix || '')
  if (!guest) return <>{text}</>
  return <span className="iv-guest-label">
    <span title={text}>{text}</span>
    <span className="iv-guest-badge"><WorkspaceIcon icon="role"/>Guest</span>
  </span>
}

const paths = {
  speaker: <path d="M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14"/>,
  speakerOff: <path d="M3 9h4l5-4v14l-5-4H3z M16 9l6 6m0-6-6 6"/>,
  mic: <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/></>,
  micOff: <path d="M3 3l18 18M9 9v3a3 3 0 0 0 5 2M9 5a3 3 0 0 1 6 0v5M5 10v2a7 7 0 0 0 11.8 5M19 14V10M12 19v3"/>,
  camera: <><rect x="2" y="5" width="14" height="14" rx="2.5"/><path d="M16 10l6-4v12l-6-4"/></>,
  cameraOff: <path d="M2 2l20 20M5 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2M10 5h4a2 2 0 0 1 2 2v3l6-4v12l-6-4"/>,
  present: <><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M8 12l4-4 4 4M12 8v8"/></>,
  hand: <path d="M7 13V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-12 5L2.7 13a1.6 1.6 0 0 1 2.5-2Z"/>,
  hangup: <path fill="currentColor" stroke="none" d="M1 13q11-10 22 0 1 1 0 2l-2.5 2q-1 .6-2-.4l-2-3.4a15 15 0 0 0-9 0l-2 3.4q-1 1-2 .4L1 15q-1-1 0-2"/>,
  chat: <path d="M5 4h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-5 3V6a2 2 0 0 1 2-2ZM8 9h8m-8 5h5"/>,
  people: <><circle cx="9" cy="8" r="3.3"/><path d="M2 20v-1a7 5 0 0 1 14 0v1ZM16 5a3 3 0 1 1 0 6m2 4q4 1 4 5"/></>,
  more: <path strokeWidth="3.5" d="M12 5h.01M12 12h.01M12 19h.01"/>,
  smile: <><circle cx="12" cy="12" r="9.5"/><path d="M8 14q4 5 8 0M9 9h.01M15 9h.01"/></>,
  info: <><circle cx="12" cy="12" r="9.5"/><path d="M12 11v5M12 7.5h.01"/></>,
  notes: <path d="M16 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3v3h8V3ZM8 3h8M8 11h8m-8 5h5"/>,
  full: <path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/>,
  close: <path d="M6 6l12 12M6 18 18 6"/>,
  pin: <path d="m14 3 7 7-4 1-4 5v4l-9-9h4l5-4ZM8 16l-5 5"/>,
  up: <path d="m7 14 5-5 5 5"/>,
}
export type CallIconName = keyof typeof paths
// Local playback only. Each room instance owns this preference independently of mic publishing.
export const RoomSpeaker = createContext({ muted: false, toggle: () => {} })
export function SpeakerButton({ disabled }: { disabled: boolean }) {
  const { muted, toggle } = useContext(RoomSpeaker)
  return <CallButton icon={muted ? 'speakerOff' : 'speaker'} pressed={muted} tone={muted ? 'off' : ''}
    label={muted ? 'Unmute speaker' : 'Mute speaker'} disabled={disabled} onClick={toggle}/>
}
export function CallIcon({ icon }: { icon: CallIconName }) {
  return <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">{paths[icon]}</svg>
}

export function CallButton({ icon, label, disabled, onClick, tone = '', className = '', children, pressed }: {
  icon: CallIconName; label: string; disabled?: boolean; onClick: () => void; tone?: 'off' | 'active' | 'end' | 'plain' | ''
  className?: string; children?: ReactNode; pressed?: boolean
}) {
  return <button type="button" className={'iv-control ' + tone + ' ' + className} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <CallIcon icon={icon} />{children}
  </button>
}
