import { useEffect, useRef, type CSSProperties, type RefObject } from 'react'
import './RecruitmentQProgressWater.css'

function WaterHoverBubbles({ words, status }: { words: RefObject<HTMLSpanElement | null>; status?: string }) {
  const layerRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const layer = layerRef.current
    const water = layer?.parentElement
    const card = water?.closest('.recruitment-q-water-card')
    if (!layer || !water || !card) return

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const labels = words.current
    let nextWord = 0
    let color = 0
    let pointer: { x: number; y: number } | undefined
    let dwell: number | undefined
    let stream: number | undefined
    let nextTrail = 0

    function stop() {
      window.clearTimeout(dwell)
      window.clearInterval(stream)
      pointer = undefined
    }

    function emitWord() {
      if (!status || !labels || !pointer || performance.now() < nextWord || labels.childElementCount >= 4) return
      nextWord = performance.now() + 400
      const word = document.createElement('span')
      word.textContent = status
      word.dataset.color = String(color % 4)
      labels.append(word)
      const bounds = labels.getBoundingClientRect()
      const width = word.offsetWidth
      // All labels rise at the same speed. Space their starting points even
      // when the mouse moves back across an earlier stream.
      const x = Math.max(5, Math.min(bounds.width - width - 5, pointer.x - bounds.left - width / 2 + (color % 2 ? 16 : -16)))
      const y = Math.min(bounds.height - 16, Math.max(40, pointer.y - bounds.top))
      const crowded = Array.from(labels.children).some(other => {
        if (other === word) return false
        const rect = other.getBoundingClientRect()
        return Math.abs(rect.top - bounds.top - y) < 17 && rect.left < bounds.left + x + width && rect.right > bounds.left + x
      })
      if (crowded || width > bounds.width - 10) { word.remove(); return }
      color++
      word.style.left = `${x}px`
      word.style.top = `${y}px`
      word.addEventListener('animationend', () => word.remove(), { once: true })
    }

    function wetPoint(point: NonNullable<typeof pointer>) {
      const bounds = water!.getBoundingClientRect()
      const x = point.x - bounds.left
      const y = point.y - bounds.top
      if (bounds.width < 12 || bounds.height < 9 || x < -15 || x > bounds.width + 15 || y < -21 || y > bounds.height + 7) return null
      return { x, y, width: bounds.width, height: bounds.height }
    }

    function emit(point: NonNullable<ReturnType<typeof wetPoint>>, count: number) {
      emitWord()
      const dense = count > 1
      for (let index = 0; index < count && layer!.childElementCount < 16; index++) {
        const bubble = document.createElement('i')
        const size = 4 + Math.random() * (dense ? 5 : 2)
        const x = Math.max(2, Math.min(point.width - size - 4, point.x - size / 2 + (Math.random() - .5) * (dense ? 34 : 9)))
        const y = Math.max(5, Math.min(point.height - size, point.y - size / 2 + (Math.random() - .5) * (dense ? 18 : 6)))
        const rise = Math.min(y + 6, 24 + Math.random() * (dense ? 74 : 31))
        bubble.style.left = `${x}px`
        bubble.style.top = `${y}px`
        bubble.style.animationDuration = `${dense ? 850 + Math.random() * 380 : 420 + Math.random() * 90}ms`
        bubble.style.animationDelay = `${index * 38}ms`
        bubble.style.setProperty('--q-bubble-size', `${size}px`)
        bubble.style.setProperty('--q-bubble-rise', `${-rise}px`)
        bubble.style.setProperty('--q-bubble-drift', `${(Math.random() - .5) * 24}px`)
        bubble.addEventListener('animationend', () => bubble.remove(), { once: true })
        layer!.append(bubble)
      }
    }

    function emitAtRest() {
      const point = pointer && wetPoint(pointer)
      if (!point || motion.matches) { stop(); return }
      emit(point, 3)
    }

    function onPointer(event: Event) {
      const { pointerType, clientX, clientY } = event as PointerEvent
      if (pointerType !== 'mouse' || motion.matches) return
      if (pointer && Math.hypot(pointer.x - clientX, pointer.y - clientY) < 2) return
      stop()
      const position = { x: clientX, y: clientY }
      const point = wetPoint(position)
      if (!point) return
      pointer = position
      if (performance.now() >= nextTrail) {
        emit(point, 1)
        nextTrail = performance.now() + 260
      }
      dwell = window.setTimeout(() => {
        emitAtRest()
        if (pointer) stream = window.setInterval(emitAtRest, 225)
      }, 360)
    }

    function onMotionChange() { stop(); layer!.replaceChildren(); labels?.replaceChildren() }

    card.addEventListener('pointerenter', onPointer, { passive: true })
    card.addEventListener('pointermove', onPointer, { passive: true })
    card.addEventListener('pointerleave', stop)
    card.addEventListener('pointercancel', stop)
    motion.addEventListener('change', onMotionChange)
    return () => {
      card.removeEventListener('pointerenter', onPointer)
      card.removeEventListener('pointermove', onPointer)
      card.removeEventListener('pointerleave', stop)
      card.removeEventListener('pointercancel', stop)
      motion.removeEventListener('change', onMotionChange)
      onMotionChange()
    }
  }, [status, words])

  return <span className="recruitment-q-water-hover-bubbles" ref={layerRef} />
}

export default function RecruitmentQProgressWater({ percent, tone = 'aqua', direction = 'horizontal', status }: {
  percent: number | null
  status?: string
  tone?: 'aqua' | 'green' | 'red' | 'amber' | 'violet'
  direction?: 'horizontal' | 'vertical'
}) {
  const words = useRef<HTMLSpanElement>(null)
  if (percent != null && (!Number.isFinite(percent) || percent < 0)) return null
  const fill = Math.min(percent ?? 0, 100)
  const vertical = direction === 'vertical'
  if (!vertical && fill === 0) return null
  return <><div className="recruitment-q-water-fill" data-tone={tone} data-direction={direction} data-empty={fill === 0 || undefined} data-full={fill === 100 || undefined}
    style={{ '--q-water-level': `${fill}%` } as CSSProperties} aria-hidden="true">
    {vertical
      ? <svg className="recruitment-q-water-edge" viewBox="0 0 800 40" preserveAspectRatio="none">
        <path d="M0 15Q50 0 100 15T200 15 300 15 400 15 500 15 600 15 700 15 800 15V40H0Z" />
        <path d="M0 20Q50 5 100 20T200 20 300 20 400 20 500 20 600 20 700 20 800 20" vectorEffect="non-scaling-stroke" />
        <path className="recruitment-q-waterline" d="M0 15Q50 0 100 15T200 15 300 15 400 15 500 15 600 15 700 15 800 15" vectorEffect="non-scaling-stroke" />
      </svg>
      : <svg className="recruitment-q-water-edge" viewBox="0 0 42 120" preserveAspectRatio="none">
        <path d="M0 0H27C42 20 22 35 28 54S39 74 27 91 21 107 34 120H0Z" />
        <path d="M17 0C33 30 16 44 21 60S35 79 19 98L27 120" vectorEffect="non-scaling-stroke" />
        <path className="recruitment-q-waterline" d="M27 0C42 20 22 35 28 54S39 74 27 91 21 107 34 120" vectorEffect="non-scaling-stroke" />
      </svg>}
    {fill > 0 && <>
      <svg className="recruitment-q-water-current" viewBox="0 0 480 120" preserveAspectRatio="none">
        <path d="M0 60Q60 16 120 60T240 60 360 60 480 60V120H0Z" />
        <path d="M0 77Q60 111 120 77T240 77 360 77 480 77" vectorEffect={vertical ? 'non-scaling-stroke' : undefined} />
      </svg>
      <span className="recruitment-q-water-bubbles"><i /><i /><i /><i /></span>
    </>}
    <WaterHoverBubbles words={words} status={status} />
  </div>
    {status && <span className="recruitment-q-water-words" aria-hidden="true" ref={words} />}
  </>
}
