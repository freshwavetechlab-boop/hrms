import { useState, type ReactNode } from 'react'
import type { InterviewMediaGrant } from '../types/internalInterviews'
import FrevMeetRoom from './FrevMeetRoom'
import { RoomSpeaker } from './InterviewControls'
import type { MeetInterview } from './FrevMeetInterviewer'
import type { GuidedInterview } from './FrevMeetGuide'
import type { InterviewDevicePreferences } from '../services/interviewDeviceCheck'

export type InterviewRoomProps = {
  guide?: GuidedInterview
  interviewer?: MeetInterview
  renew?: () => Promise<InterviewMediaGrant | undefined>
  onEnd?: () => void; details?: ReactNode; tools?: ReactNode; label?: string; onTools?: () => void; recording?: boolean; transcript?: boolean; questionPending?: boolean
  onDisconnected?: () => void
  grant: InterviewMediaGrant; onLeave: () => void; onEvent: (kind: string) => void; onError: (error: string) => void;
  devices: InterviewDevicePreferences; onDevicesChange: (devices: InterviewDevicePreferences) => void;
}

export default function InterviewMediaRoom(props: InterviewRoomProps) {
  const [muted, setMuted] = useState(false)
  return <RoomSpeaker.Provider value={{ muted, toggle: () => setMuted(value => !value) }}>
    <FrevMeetRoom {...props} />
  </RoomSpeaker.Provider>
}
