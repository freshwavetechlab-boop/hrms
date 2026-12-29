import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DisconnectReason } from 'livekit-client'
import { connectionIssue, interviewRoomOptions } from '../services/interviewCall'
import { interviewDeviceError } from '../services/interviewDeviceCheck'
import InterviewCallStage from './InterviewCallStage'
import type { ReactNode } from 'react'
import { Room, RoomEvent, Track, createLocalAudioTrack, type Participant } from 'livekit-client'
import type { InterviewMediaGrant, ClassicMediaGrant } from '../types/internalInterviews'
import FrevMeetRoom from './FrevMeetRoom'
import { RoomSpeaker } from './InterviewControls'
import type { MeetInterview } from './FrevMeetInterviewer'
import type { GuidedInterview } from './FrevMeetGuide'
import { interviewerVoiceTrackName, isInterviewMicrophone, type InterviewVoicePublisher } from '../services/interviewVoicePlayback'
import type { InterviewDevicePreferences } from '../services/interviewDeviceCheck'
import { startInterviewRoomDevices, switchInterviewRoomDevice } from '../services/interviewRoomDevices'

const microphoneEnabled = (participant: Participant) => [...participant.trackPublications.values()].some(publication => isInterviewMicrophone(publication) && !publication.isMuted)

export type InterviewRoomProps = {
  guide?: GuidedInterview
  interviewer?: MeetInterview
  renew?: () => Promise<InterviewMediaGrant | undefined>
  onEnd?: () => void; details?: ReactNode; tools?: ReactNode; label?: string; onTools?: () => void; recording?: boolean; questionPending?: boolean
  onDisconnected?: () => void
  grant: InterviewMediaGrant; onLeave: () => void; onEvent: (kind: string) => void; onError: (error: string) => void;
  devices: InterviewDevicePreferences; onDevicesChange: (devices: InterviewDevicePreferences) => void;
  onVoicePublisher: (publisher: InterviewVoicePublisher | undefined) => void;
}

export default function InterviewMediaRoom(props: InterviewRoomProps) {
  const [muted, setMuted] = useState(false)
  return <RoomSpeaker.Provider value={{ muted, toggle: () => setMuted(value => !value) }}>
    {props.grant.transport === 'frevmeet'
    ? <FrevMeetRoom {...props} grant={props.grant} />
    : <ClassicMediaRoom {...props} grant={props.grant} />}
  </RoomSpeaker.Provider>
}

function ClassicMediaRoom({ grant, devices, onDevicesChange, onLeave, onEvent, onError, onVoicePublisher, onDisconnected, onEnd, details, tools, label, onTools, recording, questionPending }: InterviewRoomProps & { grant: ClassicMediaGrant }) {
  const [room] = useState(() => new Room({ ...interviewRoomOptions(grant.url),
    videoCaptureDefaults: devices.cameraId ? { deviceId: { exact: devices.cameraId } } : undefined,
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, ...(devices.microphoneId ? { deviceId: { exact: devices.microphoneId } } : {}) },
  }))
  const initialDevices = useRef(devices)
  const [availableDevices, setAvailableDevices] = useState<MediaDeviceInfo[]>([])
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [, setRevision] = useState(0)
  const [connection, setConnection] = useState('connecting')
  const [deviceBusy, setDeviceBusy] = useState(false)
  const deviceChanging = useRef(false)
  const callbacks = useRef({ onEvent, onError, onVoicePublisher, onDevicesChange, devices, onDisconnected })
  useLayoutEffect(() => {
    callbacks.current = { onEvent, onError, onVoicePublisher, onDevicesChange, devices, onDisconnected }
  }, [onEvent, onError, onVoicePublisher, onDevicesChange, devices, onDisconnected])
  useEffect(() => {
    let active = true
    let attempted = false
    let joined = false
    let failed = false
    const fail = (message: string) => {
      if (!active || failed) return
      failed = true
      callbacks.current.onError(message)
      callbacks.current.onDisconnected?.()
    }
    const refresh = () => { if (active) setRevision(value => value + 1) }
    const enumerate = () => { void navigator.mediaDevices?.enumerateDevices().then(items => { if (active) setAvailableDevices(items) }).catch(() => {}) }
    const playback = () => { if (active) setAudioBlocked(!room.canPlaybackAudio) }
    navigator.mediaDevices?.addEventListener('devicechange', enumerate); enumerate()
    room.on(RoomEvent.AudioPlaybackStatusChanged, playback)
    const changed = (state: string) => {
      if (!active) return
      setConnection(state); refresh()
      callbacks.current.onVoicePublisher(state === 'connected' ? async track => {
        if (!active || room.state !== 'connected') throw new Error('Call disconnected before interviewer voice could be shared. Rejoin and retry.')
        // SDK supports multiple audio publications. Keep this name separate from the real mic,
        // and publish only under the already allowed microphone source; no broader room grant.
        const publication = await room.localParticipant.publishTrack(track, { source: Track.Source.Microphone, name: interviewerVoiceTrackName, dtx: false })
        if (!active || room.state !== 'connected') { if (publication.track) await room.localParticipant.unpublishTrack(publication.track); throw new Error('Call disconnected while sharing interviewer voice.') }
        return async () => { if (publication.track) await room.localParticipant.unpublishTrack(publication.track) }
      } : undefined)
      if (state === 'reconnecting' || state === 'disconnected') callbacks.current.onEvent('connection-lost')
      if (state === 'connected') {
        callbacks.current.onEvent(joined ? 'reconnected' : 'media-connected')
        joined = true
      }
    }
    room.on(RoomEvent.ConnectionStateChanged, changed)
    room.on(RoomEvent.Disconnected, reason => {
      if (!joined) return // The initial connect promise carries a more specific failure.
      fail(reason === DisconnectReason.DUPLICATE_IDENTITY ? 'This seat joined in another tab. Close the other call before rejoining here.'
        : reason === DisconnectReason.ROOM_DELETED ? 'The organizer closed the video room.'
        : reason === DisconnectReason.PARTICIPANT_REMOVED ? 'Your access to this room has changed. Contact the organizer.'
        : 'You lost the media connection. Check your network and rejoin.')
    })
    room.on(RoomEvent.ActiveSpeakersChanged, refresh)
    room.on(RoomEvent.ParticipantConnected, refresh).on(RoomEvent.ParticipantDisconnected, refresh)
    room.on(RoomEvent.TrackSubscribed, refresh).on(RoomEvent.TrackUnsubscribed, refresh)
    room.on(RoomEvent.TrackMuted, refresh).on(RoomEvent.TrackUnmuted, refresh)
    room.on(RoomEvent.LocalTrackPublished, refresh).on(RoomEvent.LocalTrackUnpublished, refresh)
    room.on(RoomEvent.MediaDevicesError, error => { if (active) { callbacks.current.onEvent('device-disconnected'); callbacks.current.onError(interviewDeviceError(error)) } })
    // Skip the discarded StrictMode effect. A stale connect must never close a newer session.
    const connect = async () => {
      if (!active) return
      attempted = true
      await room.connect(grant.url, grant.token, { websocketTimeout: 14000, peerConnectionTimeout: 18000 })
      if (!active) { await room.disconnect(); return }
      // Respect pre-join mute/device choices; a camera failure must not prevent audio.
      const selected = initialDevices.current
      const results = await startInterviewRoomDevices(room, selected)
      if (!active) { await room.disconnect(); return }
      const issues = results.flatMap((result, i) => result.status === 'rejected' ? [[ 'Camera', 'Microphone', 'Speaker' ][i] + ' · ' + interviewDeviceError(result.reason)] : [])
      if (issues.length) callbacks.current.onError(issues.join(' '))
      callbacks.current.onDevicesChange({ ...callbacks.current.devices, cameraEnabled: room.localParticipant.isCameraEnabled, microphoneEnabled: microphoneEnabled(room.localParticipant) })
      callbacks.current.onEvent(room.localParticipant.isCameraEnabled ? 'camera-on' : 'camera-off')
      callbacks.current.onEvent(microphoneEnabled(room.localParticipant) ? 'microphone-on' : 'microphone-off')
      playback(); enumerate(); refresh()
    }
    void Promise.resolve().then(connect).catch(problem => fail(connectionIssue(problem)))
    return () => {
      active = false
      callbacks.current.onVoicePublisher(undefined)
      navigator.mediaDevices?.removeEventListener('devicechange', enumerate)
      room.removeAllListeners()
      if (attempted) void room.disconnect()
    }
  }, [room, grant.url, grant.token])
  const toggle = async (kind: 'camera' | 'microphone') => {
    if (deviceChanging.current || room.state !== 'connected') return
    deviceChanging.current = true; setDeviceBusy(true)
    try {
      if (kind === 'camera') { const next = !room.localParticipant.isCameraEnabled; await room.localParticipant.setCameraEnabled(next); onEvent(next ? 'camera-on' : 'camera-off') }
      else {
        const publication = [...room.localParticipant.trackPublications.values()].find(isInterviewMicrophone)
        const next = !microphoneEnabled(room.localParticipant)
        if (publication?.track) { if (next) await publication.track.unmute(); else await publication.track.mute() }
        else { const track = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, ...(devices.microphoneId ? { deviceId: { exact: devices.microphoneId } } : {}) }); try { await room.localParticipant.publishTrack(track, { source: Track.Source.Microphone, name: 'microphone' }) } catch (error) { track.stop(); throw error } }
        onEvent(next ? 'microphone-on' : 'microphone-off')
      }
      setRevision(value => value + 1)
      onDevicesChange({ ...devices, cameraEnabled: room.localParticipant.isCameraEnabled, microphoneEnabled: microphoneEnabled(room.localParticipant) })
    } finally { deviceChanging.current = false; setDeviceBusy(false) }
  }
  const selectDevice = async (kind: MediaDeviceKind, id: string) => {
    if (deviceChanging.current || room.state !== 'connected') return
    deviceChanging.current = true; setDeviceBusy(true)
    try {
      await switchInterviewRoomDevice(room, kind, id)
      callbacks.current.onDevicesChange({ ...callbacks.current.devices, [kind === 'videoinput' ? 'cameraId' : kind === 'audioinput' ? 'microphoneId' : 'speakerId']: id })
      setRevision(value => value + 1)
    } catch { onError('Device change failed. Check permissions and choose an available device. No device check guarantees network audio quality.') }
    finally { deviceChanging.current = false; setDeviceBusy(false) }
  }
  return <InterviewCallStage room={room} connection={connection} interactive={!!grant.interviewTools}
    devices={devices} availableDevices={availableDevices} busy={deviceBusy} onSelect={selectDevice}
    onToggle={toggle} micOn={microphoneEnabled(room.localParticipant)} audioBlocked={audioBlocked}
    onError={onError} onLeave={onLeave} onEnd={onEnd} details={details} tools={tools} label={label}
    onTools={onTools} recording={recording} questionPending={questionPending} />
}
