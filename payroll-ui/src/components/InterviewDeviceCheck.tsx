import { useEffect, useRef, useState } from 'react'
import { SettingOutlined } from '@ant-design/icons'
import { CallButton } from './InterviewControls'
import MeetingAccessHelp from './MeetingAccessHelp'
import { initials } from '../services/interviewCall'
import { InterviewDeviceCheck, InterviewSpeakerCheck, supportsInterviewSpeakerSelection, watchInterviewMicrophone,
  type InterviewDevicePreferences, type InterviewInputKind, type MeetingAccessIssue } from '../services/interviewDeviceCheck'

export function InterviewDeviceSelectors({ preferences, devices, disabled, onSelect }: {
  preferences: InterviewDevicePreferences; devices: MediaDeviceInfo[]; disabled?: boolean;
  onSelect: (kind: MediaDeviceKind, id: string) => void;
}) {
  return <div className="interview-device-selectors">{([
    ['videoinput', 'Camera', preferences.cameraId], ['audioinput', 'Microphone', preferences.microphoneId],
    ['audiooutput', 'Speaker', preferences.speakerId],
  ] as const).map(([kind, label, selected]) => {
    const options = devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default')
      .map((device, index) => ({ value: device.deviceId, label: device.label || `${label} ${index + 1}` }))
    if (selected && !options.some(option => option.value === selected)) options.push({ value: selected, label: 'Selected device unavailable — choose another' })
    return <label key={kind}><span>{label}</span><select aria-label={`Interview ${label.toLowerCase()} device`} value={selected}
      disabled={disabled || (kind === 'audiooutput' && !supportsInterviewSpeakerSelection())}
      onChange={e => onSelect(kind, e.target.value)}>
      <option value="">System default</option>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></label>
  })}</div>
}

export default function InterviewDevicePreflight({ preferences, onChange, name, locked = false }: {
  name: string; locked?: boolean;
  preferences: InterviewDevicePreferences; onChange: (value: InterviewDevicePreferences) => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [streams, setStreams] = useState<Partial<Record<InterviewInputKind, MediaStream>>>({})
  const [errors, setErrors] = useState<Partial<Record<InterviewInputKind, string>>>({})
  const [settings, setSettings] = useState(false)
  const [issue, setIssue] = useState<MeetingAccessIssue>()
  const [pending, setPending] = useState({ camera: false, microphone: false })
  const [level, setLevel] = useState(0), [heardInput, setHeardInput] = useState(false)
  const [meterError, setMeterError] = useState(false), [cameraReady, setCameraReady] = useState(false)
  const [speakerState, setSpeakerState] = useState<'idle' | 'playing' | 'confirm' | 'heard' | 'error'>('idle')
  const [listError, setListError] = useState(false)
  const checker = useRef<InterviewDeviceCheck | null>(null), speaker = useRef<InterviewSpeakerCheck | null>(null)
  const video = useRef<HTMLVideoElement>(null), active = useRef(true)
  const current = useRef(preferences)
  useEffect(() => { current.current = preferences }, [preferences])
  const enumerate = async () => {
    try { const items = await navigator.mediaDevices?.enumerateDevices(); if (active.current) { setDevices(items || []); setListError(!items) } }
    catch { if (active.current) setListError(true) }
  }
  useEffect(() => {
    active.current = true
    checker.current = new InterviewDeviceCheck((kind, stream, error) => {
      setStreams(values => ({ ...values, [kind]: stream || undefined }))
      setErrors(values => ({ ...values, [kind]: error }))
      if (kind === 'camera') setCameraReady(false)
      else { setLevel(0); setHeardInput(false); setMeterError(false) }
      if (stream || error) {
        setPending(values => ({ ...values, [kind]: false }))
        void enumerate()
      }
      // A stopped or replaced preview must never enable an unseen device on admission.
      if (current.current[kind === 'camera' ? 'cameraEnabled' : 'microphoneEnabled'] !== !!stream) {
        current.current = { ...current.current, [kind + 'Enabled']: !!stream }
        if (kind === 'microphone' && stream) current.current.microphoneMutedByUser = false
        onChange(current.current)
      }
    })
    if (locked) return () => { active.current = false; checker.current?.dispose(); speaker.current?.stop() }
    const first = window.setTimeout(enumerate, 0)
    const changed = () => { void enumerate(); speaker.current?.stop(); speaker.current = null; setSpeakerState('idle') }
    navigator.mediaDevices?.addEventListener?.('devicechange', changed)
    return () => { active.current = false; window.clearTimeout(first); checker.current?.dispose(); speaker.current?.stop(); navigator.mediaDevices?.removeEventListener?.('devicechange', changed) }
  }, [locked, onChange])
  useEffect(() => {
    const element = video.current
    if (!element) return
    element.srcObject = streams.camera || null
    if (streams.camera) void element.play().catch(() => {
      if (!active.current || element.srcObject !== streams.camera) return
      checker.current?.stop('camera')
      setErrors(values => ({ ...values, camera: 'Preview could not play. Retry the camera check.' }))
    })
    return () => { element.srcObject = null }
  }, [streams.camera])
  useEffect(() => {
    if (!streams.microphone) return
    const failed = () => setMeterError(true)
    try { return watchInterviewMicrophone(streams.microphone, value => { setLevel(value); if (value > 2) setHeardInput(true) }, failed) }
    catch { const id = window.setTimeout(failed, 0); return () => window.clearTimeout(id) }
  }, [streams.microphone])
  const stop = (kind: InterviewInputKind) => {
    checker.current?.stop(kind)
    if (kind === 'microphone') {
      current.current = { ...current.current, microphoneEnabled: false, microphoneMutedByUser: true }
      onChange(current.current)
    }
    setPending(values => ({ ...values, [kind]: false }))
  }
  const start = async (kind: InterviewInputKind | 'both') => {
    const check = checker.current
    if (locked || !check) return
    setIssue(undefined)
    setPending(values => kind === 'both' ? { camera: true, microphone: true } : { ...values, [kind]: true })
    const { cameraId, microphoneId } = current.current
    const problem = await (kind === 'both' ? check.startBoth(cameraId, microphoneId)
      : check.start(kind, kind === 'camera' ? cameraId : microphoneId))
    if (problem && active.current && checker.current === check) setIssue(problem)
  }
  const select = (kind: MediaDeviceKind, id: string) => {
    const field = kind === 'videoinput' ? 'cameraId' : kind === 'audioinput' ? 'microphoneId' : 'speakerId'
    current.current = { ...current.current, [field]: id }
    onChange(current.current)
    if (kind === 'audiooutput') { speaker.current?.stop(); setSpeakerState('idle'); return }
    const device = kind === 'videoinput' ? 'camera' : 'microphone'
    if (streams[device] || pending[device]) start(device)
  }
  const toggle = (kind: InterviewInputKind) => streams[kind] || pending[kind] ? stop(kind) : start(kind)
  const testSpeaker = async () => {
    speaker.current?.stop(); setSpeakerState('playing')
    let test: InterviewSpeakerCheck | undefined
    try {
      test = new InterviewSpeakerCheck(); speaker.current = test
      await test.play(current.current.speakerId, () => { if (active.current && speaker.current === test) setSpeakerState('confirm') })
    } catch { if (active.current && (!test || speaker.current === test)) setSpeakerState('error') }
  }
  return <section className="iv-preflight">
    <div className="iv-preview">
      <video ref={video} muted autoPlay playsInline aria-label="Your local camera preview" onLoadedData={() => setCameraReady(!!video.current?.srcObject)} />
      {!cameraReady && <div className="iv-preview-empty">
        <span className="iv-avatar">{initials(name)}</span>
        <span>{locked ? 'Review the notice to preview your devices' : pending.camera ? 'Allow camera access in your browser' : streams.camera ? 'Starting camera…' : 'Camera is off'}</span>
      </div>}
      <strong>{name}</strong>
      <div className="iv-preview-controls">
        <CallButton icon={streams.microphone ? 'mic' : 'micOff'} disabled={locked} tone={streams.microphone ? '' : 'off'} label={pending.microphone ? 'Cancel microphone check' : streams.microphone ? 'Mute microphone' : 'Turn on microphone'} onClick={() => toggle('microphone')} />
        <CallButton icon={streams.camera ? 'camera' : 'cameraOff'} disabled={locked} tone={streams.camera ? '' : 'off'} label={pending.camera ? 'Cancel camera check' : streams.camera ? 'Turn camera off' : 'Turn camera on'} onClick={() => toggle('camera')} />
      </div>
      {streams.microphone && <div className="iv-level" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}><span style={{ height: level + '%' }} /></div>}
    </div>
    <div className="iv-device-bar">
      {!locked && !streams.camera && !streams.microphone && !pending.camera && !pending.microphone
        ? <button className="fm-action" type="button" onClick={() => void start('both')}>Preview camera & mic</button>
        : <span role="status">{locked ? 'Confirm the required checkboxes first' : pending.microphone ? 'Allow microphone access in your browser' : meterError ? 'Mic level unavailable' : streams.microphone ? heardInput ? 'Microphone working' : 'Speak to test your mic' : 'Microphone off'}</span>}
      <button className="fm-action" type="button" disabled={locked} aria-expanded={settings} onClick={() => setSettings(!settings)}><SettingOutlined aria-hidden /> Audio & video</button>
    </div>
    {!locked && issue && <MeetingAccessHelp issue={issue} close={() => setIssue(undefined)}
      retry={() => { if (issue.kind !== 'screen') void start(issue.kind) }} />}
    {!issue && [...new Set(Object.values(errors))].map(message => message && <div className="fm-alert" key={message} role="alert">{message}</div>)}
    {settings && <div className="iv-device-panel">
      <InterviewDeviceSelectors preferences={preferences} devices={devices} onSelect={select} />
      {!supportsInterviewSpeakerSelection() && <small>Use system settings to change your speaker.</small>}
      {listError && <div className="fm-alert" role="alert">Device list unavailable. Check your browser permissions.</div>}
      <div className="iv-device-bar"><button className="fm-action" type="button" onClick={() => void testSpeaker()} disabled={speakerState === 'playing'}>Test speaker</button>{speakerState === 'confirm' && <button className="fm-action" type="button" onClick={() => setSpeakerState('heard')}>I heard the test sound</button>}</div>
      <p role="status">{speakerState === 'playing' ? 'Playing a short test tone…' : speakerState === 'heard' ? 'Speaker confirmed' : speakerState === 'error' ? 'Test audio could not play. Check your system output.' : ''}</p>
    </div>}
  </section>
}
