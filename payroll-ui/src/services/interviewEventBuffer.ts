// Payload-free, candidate-reported browser evidence only. Never queues answers, clipboard contents or credentials.
export const interviewBrowserEvents = new Set(['focus', 'blur', 'visibility-hidden', 'visibility-visible', 'fullscreen-exit', 'camera-off', 'camera-on', 'microphone-off', 'microphone-on', 'device-disconnected', 'connection-lost', 'reconnected', 'copy', 'paste', 'page-exit', 'page-reload',
  'question-hidden', 'question-window', 'screen-on', 'screen-off', 'screen-window', 'screen-tab', 'screen-monitor', 'window-resized',
  'screen-blocked-tab', 'screen-blocked-window', 'screen-blocked-unverified',
  'frame-empty', 'frame-multiple', 'frame-single', 'frame-offset', 'frame-centered', 'frame-check-on', 'frame-check-off', 'frame-unavailable'])
export type BufferedInterviewEvent = { eventKey: string; kind: string; offsetMs?: number; capturedAt: number }
type Options = {
  key: string; storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  send: (event: BufferedInterviewEvent) => Promise<unknown>
  onStatus: (message: string) => void
  now?: () => number; uuid?: () => string
}
const maxAge = 4 * 60 * 60 * 1000
const maxEntries = 100
export class InterviewEventBuffer {
  private options: Options
  private queue: BufferedInterviewEvent[] = []
  private stopped = false
  private closing = false
  private sending = false
  private nextSlot = 0
  private retryAt = 0
  private retrying = false
  private lost = 0
  private persistent = true
  constructor(options: Options) {
    this.options = options
    try {
      const text = options.storage?.getItem(options.key)
      if (text && text.length <= 32768) {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) this.queue = parsed.filter((e): e is BufferedInterviewEvent => !!e && typeof e === 'object'
          && typeof e.eventKey === 'string' && /^[0-9a-f-]{36}$/i.test(e.eventKey) && interviewBrowserEvents.has(e.kind)
          && Number.isFinite(e.capturedAt) && e.capturedAt <= this.now() && this.now() - e.capturedAt < maxAge
          && (e.offsetMs === undefined || (Number.isInteger(e.offsetMs) && e.offsetMs >= 0 && e.offsetMs <= 86400000)))
          .slice(-maxEntries).map(e => ({ eventKey: e.eventKey, kind: e.kind, offsetMs: e.offsetMs, capturedAt: e.capturedAt }))
      }
    } catch { this.persistent = false }
    this.persist()
  }
  private now() { return this.options.now?.() ?? Date.now() }
  private persist() {
    try {
      if (!this.options.storage) { this.persistent = false; return }
      if (this.queue.length) this.options.storage.setItem(this.options.key, JSON.stringify(this.queue))
      else this.options.storage.removeItem(this.options.key)
    } catch { this.persistent = false }
  }
  private report() {
    // A short queue is normal when a tab switch produces several events in one tick.
    let message = ''
    if (this.lost) message = `${this.lost} browser activity ${this.lost === 1 ? 'event' : 'events'} could not be confirmed. This only affects the activity log. Submitted answers are saved separately.`
    else if (this.queue.length && !this.persistent) message = 'Temporary memory only. Browser storage is unavailable. Keep this tab open to sync browser activity.'
    else if (this.queue.length && this.retrying) message = 'Browser activity is pending sync. Retrying automatically. No clipboard contents are stored.'
    this.options.onStatus(message)
  }
  enqueue(kind: string, offsetMs?: number) {
    if (this.stopped || !interviewBrowserEvents.has(kind)) return
    if (this.queue.length >= maxEntries) { this.lost++; this.report(); return }
    this.queue.push({ eventKey: this.options.uuid?.() ?? crypto.randomUUID(), kind, offsetMs, capturedAt: this.now() })
    this.persist(); this.report()
  }
  async flush(online = true, drain = false) {
    if (this.stopped || !this.queue.length) return
    if (!online) { this.retrying = true; this.report(); return }
    if (this.sending || this.now() < this.retryAt || this.now() < this.nextSlot) return
    this.sending = true
    try {
      // Visibility, focus and device events often arrive together. Allow a short
      // burst, then pace at 100/minute to leave room for answers and other events.
      do {
        const event = this.queue[0]
        if (this.now() - event.capturedAt >= maxAge) { this.queue.shift(); this.lost++; continue }
        this.nextSlot = Math.max(this.nextSlot, this.now() - 1800) + 600
        await this.options.send(event)
        if (this.stopped && !this.closing) return
        this.queue.shift()
        this.persist()
        this.retrying = false
      } while (drain && !this.stopped && this.queue.length && this.now() >= this.nextSlot)
    } catch (error) {
      if (this.stopped) return
      const status = typeof error === 'object' && error ? (error as { status?: number }).status : undefined
      // An optional observation can reach an older API during rollout or arrive after a handoff.
      // Drop that observation only, without disabling later camera, focus or screen reports.
      const kind = this.queue[0]?.kind
      if ((kind?.startsWith('frame-') || kind?.startsWith('screen-blocked-')) && (status === 400 || status === 403 || status === 409)) {
        this.queue.shift()
        this.retrying = false
      } else if (status && [400, 401, 403, 404, 409, 410, 413].includes(status)) {
        this.lost += this.queue.length; this.queue = []; this.stopped = true
      } else {
        this.retrying = true
        this.retryAt = this.now() + (status === 429 ? 60000 : 5000)
      }
    } finally {
      this.sending = false
      if (this.closing) this.finishClose()
      else if (!this.stopped || this.lost) { this.persist(); this.report() }
    }
  }
  private finishClose() {
    this.lost += this.queue.length
    this.queue = []
    this.persist()
    this.report()
  }
  // The server acknowledged a room-ending event. Later focus/visibility changes
  // are outside this room and must not be retried on reloading the closed link.
  endRoom() {
    this.stopped = true
    this.closing = this.retrying = false
    this.queue = []
    this.persist()
    this.report()
  }
  close() {
    if (this.stopped) return
    // Stop collecting immediately. The outstanding POST can still be acknowledged.
    this.stopped = this.closing = true
    if (!this.sending) this.finishClose()
  }
  dispose() { this.stopped = true; this.persist() }
}
