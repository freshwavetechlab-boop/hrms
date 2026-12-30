import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Delivery } from '../services/interviewActor'
import './InterviewAvatar.css'

type Props = Delivery & { modelUrl?: string; portraitUrl?: string; expressionsUrl?: string; handUrl?: string; onReady?: (ready: boolean) => void }

export default function InterviewAvatar({ modelUrl = '/assets/frevopilot.glb',
  portraitUrl = '/assets/frevopilot-camera.webp', expressionsUrl, handUrl, onReady, ...delivery }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [wide, setWide] = useState(true)
  const [renderer, setRenderer] = useState<'loading' | '3d' | 'still'>('loading')
  const sample = useRef({ ...delivery, wide })
  const redraw = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => { sample.current = { ...delivery, wide } })
  useLayoutEffect(() => { redraw.current?.() }, [wide])
  useEffect(() => {
    if (renderer !== 'loading') onReady?.(true)
    return () => onReady?.(false)
  }, [renderer, onReady])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const fail = () => {
      if (signal.aborted) return
      controller.abort()
      setRenderer('still')
    }
    void import('../services/interviewActor').then(async ({ mountInterviewer }) => {
      if (signal.aborted || !canvas.current) return
      const invalidate = await mountInterviewer(canvas.current, modelUrl, () => sample.current, signal, fail, portraitUrl, expressionsUrl, handUrl)
      if (signal.aborted) return
      redraw.current = invalidate
      setRenderer('3d')
    }).catch(fail)
    return () => { redraw.current = undefined; controller.abort() }
  }, [modelUrl, portraitUrl, expressionsUrl, handUrl])

  const { phase } = delivery
  const status = phase === 'speaking' ? 'Speaking' : phase === 'listening' ? 'Listening'
    : phase === 'transcribing' ? 'Transcribing' : phase === 'clarifying' ? 'Simplifying' : phase === 'loading' ? 'Preparing' : 'Ready'
  return <div className={'pilot-scene ' + phase} data-renderer={renderer}>
    <canvas ref={canvas} className="pilot-actor" aria-hidden="true" />
    {renderer !== '3d' && <img className="pilot-standby" alt="" src={portraitUrl} />}
    <div className="pilot-caption"><b>FrevoPilot · AI</b>
      <span>{status}{renderer === 'still' ? ' · Still portrait' : renderer === 'loading' ? ' · Loading avatar' : ''}</span>
    </div>
    {renderer === '3d' && <button type="button" className="pilot-view" onClick={() => setWide(value => !value)}>
      {wide ? 'Close-up' : 'Wide view'}
    </button>}
  </div>
}
