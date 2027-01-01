import type { InternalInterviewEvent } from '../types/internalInterviews'

export function guidedActivity(events: InternalInterviewEvent[]) {
  let warnings = 0, camera = '', screen = '', focus = '', lastChange = '', declined = false
  let active = false, warningText = '', blockedShare = ''
  for (const event of events) {
    if (event.source === 'server' && event.kind === 'tab-warning') { warnings++; warningText = event.text || '' }
    if (event.kind === 'questions-requested') {
      declined = false
      blockedShare = ''
    }
    if (event.kind === 'session-ai') {
      active = true
      focus = lastChange = ''
      continue
    }
    if (event.kind === 'session-human') active = false
    if (event.actor !== 'candidate' || event.source !== 'candidate-reported') continue
    if (event.kind.startsWith('screen-') || ['connection-lost', 'reconnected', 'media-connected'].includes(event.kind)) blockedShare = ''
    switch (event.kind) {
      case 'questions-declined': declined = true; break
      case 'camera-on': camera = 'Camera on'; break
      case 'camera-off': camera = 'Camera off'; break
      case 'screen-on': screen = 'Sharing'; break
      case 'screen-tab': screen = 'Tab only'; break
      case 'screen-window': screen = 'Window only'; break
      case 'screen-blocked-tab': blockedShare = 'Tab blocked'; break
      case 'screen-blocked-window': blockedShare = 'Window blocked'; break
      case 'screen-blocked-unverified': blockedShare = 'Unverified share blocked'; break
      case 'screen-monitor': screen = 'Full screen'; break
      case 'screen-off': screen = 'Sharing stopped'; break
      case 'connection-lost': case 'reconnected': case 'media-connected': camera = screen = ''; break
      case 'question-window': if (active) focus = 'Window focus lost'; break
      case 'question-hidden': if (active) focus = 'Tab hidden'; break
      case 'blur': if (active && focus !== 'Tab hidden') focus = 'Focus lost'; break
      case 'focus': case 'visibility-visible': focus = ''; break
      case 'window-resized': if (active) lastChange = event.createdAtUtc; break
    }
  }
  return { warnings, warningText, camera, screen: blockedShare || screen, focus, lastChange, declined }
}

// Blur can precede visibilitychange on a single Alt+Tab. Give the browser time
// to classify it, and ignore momentary focus changes such as dismissing a picker.
export function watchInterviewSwitches(report: (kind: string) => void) {
  let away = document.hidden || !document.hasFocus()
  let pending = 0
  const leave = (kind: string) => {
    if (away) return
    away = true
    report(kind)
  }
  const change = () => {
    window.clearTimeout(pending)
    if (document.hidden) leave('question-hidden')
    else if (document.hasFocus()) away = false
    else if (!away) pending = window.setTimeout(() => {
      if (!document.hasFocus()) leave(document.hidden ? 'question-hidden' : 'question-window')
    }, 500)
  }
  window.addEventListener('blur', change)
  window.addEventListener('focus', change)
  document.addEventListener('visibilitychange', change)
  return () => {
    window.clearTimeout(pending)
    window.removeEventListener('blur', change)
    window.removeEventListener('focus', change)
    document.removeEventListener('visibilitychange', change)
  }
}

export function timeLeft(end: string, now: number) {
  const seconds = Math.max(0, Math.ceil((Date.parse(end) - now) / 1000))
  return { seconds, text: Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') }
}
