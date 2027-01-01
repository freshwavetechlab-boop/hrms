import { interviewDeviceError, permissionBlocked, type MeetingAccessIssue } from '../services/interviewDeviceCheck'
import { EntireScreenRequired } from '../shared/RelayVideo'
import MeetingPrompt from './MeetingPrompt'
import './FrevMeet.css'

const labels = { both: 'Camera and microphone', microphone: 'Microphone', camera: 'Camera', screen: 'Screen sharing' }

export default function MeetingAccessHelp({ issue: { kind, error }, close, retry, entireScreen }: {
  issue: MeetingAccessIssue; entireScreen?: boolean; close: () => void; retry: () => void
}) {
  const screen = kind === 'screen'
  const supported = typeof navigator.mediaDevices?.[screen ? 'getDisplayMedia' : 'getUserMedia'] === 'function'
  const denied = !screen && permissionBlocked(error)
  const unsupported = !supported || (error instanceof DOMException && error.name === 'NotSupportedError')
  const title = labels[kind] + (unsupported ? ' unavailable' : denied ? ' access blocked' : ' could not start')
  return <MeetingPrompt title={title} icon="shield" close={close}>
    {!window.isSecureContext || (!screen && !supported)
      ? <p>Open the HTTPS meeting link directly in Chrome or Edge to use your devices.</p>
      : screen ? unsupported
        ? <p>This browser can’t share your screen. You can still watch presentations here. To present, open the meeting on a computer in Chrome or Edge.</p>
        : entireScreen && error instanceof EntireScreenRequired ? <p role="alert">{error.message}</p>
        : entireScreen ? <p>Close private content first. Choose <b>Entire Screen</b>, click the screen preview, then click <b>Share</b>.</p>
        : <p>Choose a tab, window or screen in the browser picker, then select Share.</p>
      : denied ? <ol className="fm-permission-steps">
        <li>In Chrome, tap the site controls next to the address, then <b>Permissions</b>.</li>
        <li>Allow <b>{labels[kind]}</b> for this site. To see the browser prompt again, reset the permission and retry.</li>
        <li>Still blocked on Android? Check <b>Settings → Apps → Chrome → Permissions</b>, then return to the meeting.</li>
      </ol>
      : unsupported ? <p>Open the meeting in an up-to-date browser that supports {kind === 'microphone' ? 'meeting audio' : 'video calling'}.</p>
      : <p>{interviewDeviceError(error)}</p>}
    {kind === 'both' && supported && <p>You can also turn on the mic or camera separately.</p>}
    <footer>
      <button type="button" className="fm-action" onClick={close}>Close</button>
      {supported && !unsupported && <button type="button" className="fm-primary" onClick={() => { close(); retry() }}>Try again</button>}
    </footer>
  </MeetingPrompt>
}
