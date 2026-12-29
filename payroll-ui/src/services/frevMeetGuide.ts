import type { InternalInterviewEvent } from '../types/internalInterviews'

export function guidedActivity(events: InternalInterviewEvent[]) {
  let warnings = 0, camera = '', screen = '', focus = '', lastChange = '', declined = false
  let active = false
  for (const event of events) {
    if (event.source === 'server' && event.kind === 'tab-warning') warnings++
    if (event.kind === 'questions-requested') declined = false
    if (event.kind === 'session-ai') {
      active = true
      focus = lastChange = ''
      continue
    }
    if (event.kind === 'session-human') active = false
    if (event.actor !== 'candidate' || event.source !== 'candidate-reported') continue
    switch (event.kind) {
      case 'questions-declined': declined = true; break
      case 'camera-on': camera = 'Camera on'; break
      case 'camera-off': camera = 'Camera off'; break
      case 'screen-on': screen = 'Sharing'; break
      case 'screen-tab': screen = 'Tab only'; break
      case 'screen-window': screen = 'Window only'; break
      case 'screen-monitor': screen = 'Full screen'; break
      case 'screen-off': screen = 'Sharing stopped'; break
      case 'connection-lost': case 'reconnected': case 'media-connected': camera = screen = ''; break
      case 'question-hidden': if (active) focus = 'Tab hidden'; break
      case 'blur': if (active && focus !== 'Tab hidden') focus = 'Focus lost'; break
      case 'focus': case 'visibility-visible': focus = ''; break
      case 'window-resized': if (active) lastChange = event.createdAtUtc; break
    }
  }
  return { warnings, camera, screen, focus, lastChange, declined }
}

export function timeLeft(end: string, now: number) {
  const seconds = Math.max(0, Math.ceil((Date.parse(end) - now) / 1000))
  return { seconds, text: Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') }
}
