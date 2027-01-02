type FrameEvent = 'frame-empty' | 'frame-multiple' | 'frame-single' | 'frame-check-on' | 'frame-check-off' | 'frame-unavailable' | 'frame-offset' | 'frame-centered'
export type FrameState = 'loading' | 'checking' | 'paused' | 'unavailable' | 'empty' | 'multiple' | 'offset'

// Use the middle half of the preview, independent of resolution or mirroring.
// This describes framing only. No identity, eye direction or pose estimate.
export function frameReading(width: number, height: number, detections: {
  boundingBox?: { originX: number; originY: number; width: number; height: number }
}[]) {
  if (!detections.length) return 0
  if (detections.length > 1) return 2
  const box = detections[0].boundingBox
  if (!box || !width || !height) return 1
  const x = (box.originX + box.width / 2) / width
  const y = (box.originY + box.height / 2) / height
  return Math.abs(x - 0.5) > 0.25 || Math.abs(y - 0.5) > 0.25 ? 'offset' : 1
}

// BlazeFace resizes every input to a fixed resolution. Zoom in on the full
// preview with at most six overlapping squares, including in portrait mode.
export function frameCrops(width: number, height: number) {
  const short = Math.min(width, height), long = Math.max(width, height)
  if (short < 128) return []
  const side = Math.min(short, Math.ceil(Math.max(short * 0.66, long * 0.4)))
  const steps = (length: number) => {
    if (length === side) return [0]
    const count = Math.min(side === short ? 6 : 3, Math.ceil((length - side) / (side * 0.8)) + 1)
    return Array.from({ length: count }, (_, index) => Math.round(index * (length - side) / (count - 1)))
  }
  return steps(width).flatMap(x => steps(height).map(y => ({ x, y, side })))
}

// Match the same face across crops in full-frame coordinates before counting.
export type FaceBox = { originX: number; originY: number; width: number; height: number }
export function mergeFrameFaces(faces: FaceBox[], detections: { boundingBox?: FaceBox }[], x: number, y: number, side?: number) {
  for (const { boundingBox: box } of detections) {
    if (faces.length >= 2) break
    if (!box || ![box.originX, box.originY, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) continue
    // Ignore partial faces cut by a crop boundary. A neighbouring crop or
    // the original full-frame pass can still supply a complete detection.
    if (side && (box.originX < -box.width * 0.15 || box.originY < -box.height * 0.15 ||
      box.originX + box.width * 0.85 > side || box.originY + box.height * 0.85 > side)) continue
    const originX = x + box.originX, originY = y + box.originY
    const matches = faces.some(face =>
      Math.abs(originX + box.width / 2 - face.originX - face.width / 2) < Math.max(box.width, face.width) * 0.6 &&
      Math.abs(originY + box.height / 2 - face.originY - face.height / 2) < Math.max(box.height, face.height) * 0.6)
    if (!matches) faces.push({ ...box, originX, originY })
  }
}

// Confirm missing / multiple faces within a few seconds. Keep the longer
// grace period for a person moving sideways. Stale samples break the streak.
export function framingChanges() {
  let last = 0, since = 0, run = 0, current: number | 'offset' = 1, published: number | 'offset' = 1
  return (count: number | 'offset', now: number): FrameEvent | undefined => {
    const fresh = now - last < 3500
    const singleAgain = (published === 0 || published === 2) && fresh &&
      (current === 1 || current === 'offset') && (count === 1 || count === 'offset')
    run = current === count && fresh ? run + 1 : 1
    if (run === 1) since = now
    current = count
    last = now
    // A face returning at the edge ends the previous gap before the offset grace period expires.
    if (singleAgain) {
      published = 1
      return 'frame-single'
    }
    if (published === current || run < (current === 1 ? 2 : 3)) return
    if (current === 'offset' && now - since < 6000) return
    const prior = published
    published = current
    if (current === 'offset') return 'frame-offset'
    if (current === 1 && prior === 'offset') return 'frame-centered'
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
  let closed = false, sampled = false
  let changes = framingChanges()
  function stop(failed = false) {
    if (closed) return
    closed = true
    window.clearTimeout(timer)
    window.clearTimeout(deadline)
    worker?.terminate()
    if (failed) {
      status('unavailable')
      report('frame-unavailable')
    } else if (sampled) report('frame-check-off')
    worker = undefined
  }

  // A tab switch is a separate event. During consented questions keep using
  // the already shared camera while it supplies fresh frames, even when hidden.
  function start() {
    try {
      const active = worker = createWorker()
      const valid = () => worker === active && !closed
      const fail = () => { if (valid()) stop(true) }
      const sample = async () => {
        if (!valid()) return
        try {
          const canvas = camera()
          if (!canvas || canvas.hidden || !canvas.width || !canvas.height) {
            // A missing preview must never become a no-face observation.
            if (sampled) report('frame-check-off')
            sampled = false
            changes = framingChanges()
            status('paused')
            timer = window.setTimeout(sample, 1000)
            return
          }
          deadline = window.setTimeout(fail, 10000)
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
        if (data === 'ready') {
          void sample()
          return
        }
        if (data !== 0 && data !== 1 && data !== 2 && data !== 'offset') return fail()
        if (!sampled) {
          sampled = true
          status('checking')
          report('frame-check-on')
        }
        const event = changes(data, performance.now())
        if (event) {
          status(event === 'frame-offset' ? 'offset' : event === 'frame-empty' ? 'empty' : event === 'frame-multiple' ? 'multiple' : 'checking')
          report(event)
        }
        timer = window.setTimeout(sample, 750)
      }
    } catch { stop(true) }
  }
  start()
  return () => stop()
}
