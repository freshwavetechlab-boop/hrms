import { useEffect, useId, useRef, type RefObject } from 'react'

const width = 240
const height = 54
const surfaceLevel = 30
const rippleDuration = 900
const stillSurface = `M0 ${surfaceLevel} Q60 28.5 120 ${surfaceLevel} T${width} ${surfaceLevel}`
const closeFill = ` V${height} H0 Z`

type Ripple = { origin: number; start: number; strength: number }

function rippledSurface(ripples: Ripple[], time: number) {
  const points: string[] = []
  for (let x = 0; x <= width; x += 4) {
    let level = surfaceLevel + Math.sin(x * Math.PI / 120) * .65
    for (const ripple of ripples) {
      const age = time - ripple.start
      const offset = Math.abs(x - ripple.origin) - age * .135
      const envelope = Math.exp(-Math.pow(offset / 18, 2))
      const decay = Math.pow(1 - age / rippleDuration, 2)
      level += Math.cos(offset * .24) * envelope * decay * ripple.strength
    }
    points.push(`${x} ${Math.max(16, Math.min(43, level)).toFixed(1)}`)
  }
  return 'M' + points.join(' L')
}

export default function RecruitmentQNavWater({ track, activeItem }: {
  track: RefObject<HTMLDivElement | null>
  activeItem: string
}) {
  const water = useRef<SVGSVGElement>(null)
  const fill = useRef<SVGPathElement>(null)
  const crest = useRef<SVGPathElement>(null)
  const gradient = useId()

  useEffect(() => {
    const active = track.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]')
    const surface = water.current
    const body = fill.current
    const edge = crest.current
    if (!active || !surface || !body || !edge) return

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let ripples: Ripple[] = []
    let frame = 0
    let previous: { x: number; y: number; time: number } | undefined

    function paint(path: string) {
      body!.setAttribute('d', path + closeFill)
      edge!.setAttribute('d', path)
    }

    function draw(time: number) {
      frame = 0
      ripples = ripples.filter(ripple => time - ripple.start < rippleDuration)
      if (!ripples.length) {
        paint(stillSurface)
        return
      }
      paint(rippledSurface(ripples, time))
      frame = window.requestAnimationFrame(draw)
    }

    function reset() {
      window.cancelAnimationFrame(frame)
      frame = 0
      ripples = []
      previous = undefined
      paint(stillSurface)
    }

    function disturb(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || motion.matches) return
      // The highlight can still be sliding into this button when the pointer moves.
      const bounds = surface!.getBoundingClientRect()
      if (!bounds.width || !bounds.height || event.clientX < bounds.left || event.clientX > bounds.right
        || event.clientY < bounds.top || event.clientY > bounds.bottom) return
      const time = performance.now()
      const distance = previous ? Math.hypot(event.clientX - previous.x, event.clientY - previous.y) : 0
      if (previous && (time - previous.time < 42 || distance < 3)) return

      const origin = (event.clientX - bounds.left) / bounds.width * width
      ripples = [...ripples.slice(-6), { origin, start: time, strength: -Math.min(12, 7 + distance * .16) }]
      previous = { x: event.clientX, y: event.clientY, time }
      if (!frame) frame = window.requestAnimationFrame(draw)
    }

    function leave() { previous = undefined }

    active.addEventListener('pointerenter', disturb, { passive: true })
    active.addEventListener('pointermove', disturb, { passive: true })
    active.addEventListener('pointerleave', leave)
    active.addEventListener('pointercancel', leave)
    motion.addEventListener('change', reset)
    return () => {
      active.removeEventListener('pointerenter', disturb)
      active.removeEventListener('pointermove', disturb)
      active.removeEventListener('pointerleave', leave)
      active.removeEventListener('pointercancel', leave)
      motion.removeEventListener('change', reset)
      reset()
    }
  }, [activeItem, track])

  return <svg ref={water} className="recruitment-q-nav-water" viewBox={`0 0 ${width} ${height}`}
    preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <defs><linearGradient id={gradient} x2="0" y2="1">
      <stop stopColor="#f6d6ff" stopOpacity=".85" offset=".29" />
      <stop stopColor="#b575f1" stopOpacity=".48" offset=".64" />
      <stop stopColor="#6218a1" stopOpacity=".58" offset="1" />
    </linearGradient></defs>
    <g>
      <path ref={fill} d={stillSurface + closeFill} fill={`url(#${gradient})`} />
      <path ref={crest} className="recruitment-q-nav-water-crest" d={stillSurface} vectorEffect="non-scaling-stroke" />
    </g>
  </svg>
}
