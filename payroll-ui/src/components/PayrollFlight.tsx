import { createPortal } from 'react-dom'
import './PayrollFlight.css'

export function FlightIcon() {
  return <svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">
    <path d="M24 2c2.3 0 3.5 4.1 3.5 7.8v7.1l16.6 10.6v4.8l-16.6-5.4-.9 11 6.2 4.4v3.5L24 43.2l-8.8 2.6v-3.5l6.2-4.4-.9-11-16.6 5.4v-4.8l16.6-10.6V9.8C20.5 6.1 21.7 2 24 2Z" />
    <path fill="#fff" opacity=".38" d="M24 4v37l-2-3-1.2-15.5L7 28.7l15-10.5V10c0-3 .9-5.6 2-6Z" />
  </svg>
}


// The action can be replaced by a queued run before takeoff finishes.
export default function PayrollFlight({ origin, onFinish }: { origin: { x: number; y: number }; onFinish: () => void }) {
  return createPortal(<div className="regular-payroll-flight" aria-hidden="true" style={{ left: origin.x, top: origin.y }}
    onAnimationEnd={onFinish}>
    <FlightIcon />
  </div>, document.fullscreenElement ?? document.body)
}
