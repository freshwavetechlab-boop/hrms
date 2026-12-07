import { useEffect, useRef } from 'react'
import { usePeopleHub } from './PeopleHubLanguage'
import './PeopleHubMascot.css'

export function PeopleHubMascot({ onClick }: { onClick: () => void }) {
  const { t } = usePeopleHub()
  const mascot = useRef<HTMLButtonElement>(null)
  const label = t('Open HR support', 'HR सहायता खोलें')

  useEffect(() => {
    const button = mascot.current
    if (!button) return

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame: number | undefined
    let pointerX = 0
    let pointerY = 0

    const resetGaze = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      frame = undefined
      button.style.removeProperty('--ph-mascot-look-x')
      button.style.removeProperty('--ph-mascot-look-y')
    }
    const updateGaze = () => {
      frame = undefined
      const { left, top, width, height } = button.getBoundingClientRect()
      const x = pointerX - (left + width / 2)
      const y = pointerY - (top + height / 2)
      const distance = Math.max(12, Math.hypot(x, y))
      button.style.setProperty('--ph-mascot-look-x', `${(x / distance * 3).toFixed(2)}px`)
      button.style.setProperty('--ph-mascot-look-y', `${(y / distance * 4).toFixed(2)}px`)
    }
    const followPointer = (event: PointerEvent) => {
      if (reducedMotion.matches || event.pointerType === 'touch') {
        if (event.pointerType === 'touch') resetGaze()
        return
      }
      pointerX = event.clientX
      pointerY = event.clientY
      if (frame === undefined) frame = window.requestAnimationFrame(updateGaze)
    }

    window.addEventListener('pointermove', followPointer, { passive: true })
    window.addEventListener('pointercancel', resetGaze)
    window.addEventListener('blur', resetGaze)
    document.documentElement.addEventListener('pointerleave', resetGaze)
    reducedMotion.addEventListener('change', resetGaze)
    return () => {
      window.removeEventListener('pointermove', followPointer)
      window.removeEventListener('pointercancel', resetGaze)
      window.removeEventListener('blur', resetGaze)
      document.documentElement.removeEventListener('pointerleave', resetGaze)
      reducedMotion.removeEventListener('change', resetGaze)
      resetGaze()
    }
  }, [])

  return <button ref={mascot} type="button" className="peoplehub-mascot" aria-label={label} title={label} onClick={onClick}>
    <span aria-hidden="true"><i className="peoplehub-mascot-eye" /><i className="peoplehub-mascot-eye" /></span>
  </button>
}
