type FrameEvent = 'frame-empty' | 'frame-multiple' | 'frame-single' | 'frame-check-off' | 'frame-unavailable'
export type FrameState = 'loading' | 'checking' | 'paused' | 'unavailable' | 'empty' | 'multiple'

// Two seconds per sample. Ignore brief changes and restart the streak after
// a gap. A single face is only reported to close a prior framing episode.
export function framingChanges() {
  let last = 0, run = 0, current = 1, published = 1
  return (count: number, now: number): FrameEvent | undefined => {
    run = current === count && now - last < 3500 ? run + 1 : 1
    current = count
    last = now
    if (published === current || run < (current === 1 ? 2 : 4)) return
    published = current
    return current === 1 ? 'frame-single' : current === 0 ? 'frame-empty' : 'frame-multiple'
  }
}

export function startFrameCheck(
  camera: () => HTMLCanvasElement | undefined,
  report: (event: FrameEvent) => void,
  status: (value: FrameState) => void,
  createWorker: () => Worker,
) {
  let worker: Worker | undefined, timer = 0, deadline = 0
  let closed = false
  function stop(failed = false) {
    if (closed) return
    closed = true
    document.removeEventListener('visibilitychange', visibility)
    window.clearTimeout(timer)
    window.clearTimeout(deadline)
    worker?.terminate()
    if (failed) {
      status('unavailable')
      report('frame-unavailable')
    } else if (worker) report('frame-check-off')
    worker = undefined
  }

  function visibility() {
    if (closed) return
    if (document.hidden) {
      if (worker) {
        window.clearTimeout(timer)
        window.clearTimeout(deadline)
        worker.terminate()
        worker = undefined
        report('frame-check-off')
      }
      status('paused')
      return
    }
    if (worker) return
    try {
      const active = worker = createWorker()
      const changes = framingChanges()
      const valid = () => worker === active && !document.hidden && !closed
      const fail = () => { if (valid()) stop(true) }
      const sample = async () => {
        if (!valid()) return
        try {
          const canvas = camera()
          if (!canvas || canvas.hidden || !canvas.width || !canvas.height) {
            // A missing preview must never become a no-face observation.
            timer = window.setTimeout(sample, 1000)
            return
          }
          const bitmap = await createImageBitmap(canvas)
          if (!valid()) { bitmap.close(); return }
          active.postMessage(bitmap, [bitmap])
        } catch { fail() }
      }
      status('loading')
      deadline = window.setTimeout(fail, 45000)
      active.onerror = active.onmessageerror = fail
      active.onmessage = ({ data }) => {
        if (!valid()) return
        window.clearTimeout(deadline)
        deadline = window.setTimeout(fail, 10000)
        if (data === 'ready') {
          status('checking')
          void sample()
          return
        }
        if (data !== 0 && data !== 1 && data !== 2) return fail()
        const event = changes(data, performance.now())
        if (event) {
          status(data === 1 ? 'checking' : data === 0 ? 'empty' : 'multiple')
          report(event)
        }
        timer = window.setTimeout(sample, 2000)
      }
    } catch { stop(true) }
  }
  document.addEventListener('visibilitychange', visibility)
  visibility()
  return () => stop()
}
