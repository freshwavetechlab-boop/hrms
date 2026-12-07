import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { usePeopleHub } from './PeopleHubLanguage'
import './BubbleBounce.css'

const height = 260
const paddleTop = height - 24
const radius = 9
const bestScoreKey = 'ess.peoplehub.bubble-bounce.best'
const labels = {
  en: ['🌴 Leave', '🛠️ Fix', '✈️ Travel', '🙋 Help', '💰 Pay', '💬 Chat', '📅 Calendar', '⏰ Punch'],
  hi: ['🌴 अवकाश', '🛠️ सुधार', '✈️ यात्रा', '🙋 मदद', '💰 वेतन', '💬 चैट', '📅 कैलेंडर', '⏰ पंच'],
}
const colors = ['#FF6B6B', '#3DDC97', '#FFD166', '#8B5CF6', '#60A5FA', '#FF8FB1']

type Status = 'ready' | 'playing' | 'paused' | 'finished'
type Brick = { x: number; y: number; width: number; height: number; labelIndex: number; color: string }
type Particle = { x: number; y: number; vx: number; vy: number; color: string; life: number }
type Round = {
  ball: { x: number; y: number; vx: number; vy: number }
  paddle: number
  broken: Set<number>
  particles: Particle[]
  score: number
}

export function BubbleBounce({ soundEnabled }: { soundEnabled: boolean }) {
  const { language, t } = usePeopleHub()
  const board = useRef<HTMLCanvasElement>(null)
  const width = useRef(0)
  const bricks = useRef<Brick[]>([])
  const round = useRef<Round | null>(null)
  const audio = useRef<AudioContext | null>(null)
  const [status, setStatus] = useState<Status>('ready')
  const [score, setScore] = useState(0)
  const [best, setBest] = useState(readBestScore)
  const bestScore = useRef(best)
  const [newBest, setNewBest] = useState(false)
  const title = useId()
  const instructions = useId()

  useEffect(() => {
    const canvas = board.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const resize = () => {
      const next = canvas.getBoundingClientRect().width
      if (next < 60) return
      const resolution = Math.min(window.devicePixelRatio || 1, 2)
      const pixelWidth = Math.round(next * resolution)
      const pixelHeight = Math.round(height * resolution)
      if (width.current === next && canvas.width === pixelWidth && canvas.height === pixelHeight) {
        draw(context, next, bricks.current, round.current, labels[language])
        return
      }

      const game = round.current
      if (game && width.current) {
        const ratio = next / width.current
        game.paddle = clampPaddle(game.paddle * ratio, next)
        game.ball.x = Math.max(radius, Math.min(next - radius, game.ball.x * ratio))
        game.particles = []
      }
      width.current = next
      bricks.current = layoutBricks(next)
      canvas.width = pixelWidth
      canvas.height = pixelHeight
      context.setTransform(pixelWidth / next, 0, 0, pixelHeight / height, 0, 0)
      draw(context, width.current, bricks.current, game, labels[language])
    }

    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()
    return () => observer.disconnect()
  }, [language])

  useEffect(() => () => {
    if (audio.current) void audio.current.close().catch(() => undefined)
    audio.current = null
  }, [])

  useEffect(() => {
    if (status !== 'playing') return
    const context = board.current?.getContext('2d')
    if (!context) return

    let frame = 0
    let previousTime = 0
    const tick = (time: number) => {
      const game = round.current
      if (!game) return
      const elapsed = previousTime ? Math.min((time - previousTime) / (1000 / 60), 2) : 1
      previousTime = time
      const hit = advanceRound(game, width.current, bricks.current, elapsed)
      if (hit === 'brick' || hit === 'level') {
        setScore(game.score)
        if (game.score > bestScore.current) {
          bestScore.current = game.score
          setBest(game.score)
          setNewBest(true)
          saveBestScore(game.score)
        }
      }
      draw(context, width.current, bricks.current, game, labels[language])
      if (soundEnabled && hit) playSound(audio.current, hit)
      if (hit === 'lost') {
        setStatus('finished')
        return
      }
      frame = requestAnimationFrame(tick)
    }

    const pauseWhenHidden = () => {
      if (document.hidden) setStatus('paused')
    }
    document.addEventListener('visibilitychange', pauseWhenHidden)
    frame = requestAnimationFrame(tick)
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden)
      cancelAnimationFrame(frame)
    }
  }, [language, soundEnabled, status])

  function togglePlay() {
    if (status === 'playing') {
      setStatus('paused')
      return
    }
    const canvas = board.current
    if (!canvas || !width.current) return
    if (status !== 'paused') {
      const center = width.current / 2
      round.current = { ball: { x: center, y: 200, vx: 3.5, vy: -5 }, paddle: center, broken: new Set(), particles: [], score: 0 }
      setScore(0)
      setNewBest(false)
    }
    if (soundEnabled && typeof AudioContext !== 'undefined') {
      try {
        const context = audio.current ?? new AudioContext()
        audio.current = context
        void context.resume().then(() => playSound(context, 'level')).catch(() => undefined)
      } catch { /* The game can run without an audio device. */ }
    }
    setStatus('playing')
    canvas.focus({ preventScroll: true })
  }

  function movePointer(event: PointerEvent<HTMLCanvasElement>) {
    const game = round.current
    if (status !== 'playing' || !game) return
    game.paddle = clampPaddle(event.clientX - event.currentTarget.getBoundingClientRect().left, width.current)
  }

  function pressKey(event: KeyboardEvent<HTMLCanvasElement>) {
    if (event.code === 'Space') {
      event.preventDefault()
      if (!event.repeat) togglePlay()
      return
    }
    if (status !== 'playing' || !round.current || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const step = event.key === 'ArrowLeft' ? -22 : 22
    round.current.paddle = clampPaddle(round.current.paddle + step, width.current)
  }

  const action = { ready: t('▶ Play', '▶ खेलें'), playing: t('⏸ Pause', '⏸ रोकें'), paused: t('▶ Resume', '▶ जारी रखें'), finished: t('🔄 Play again', '🔄 फिर खेलें') }[status]
  return <section className="ph-bubble-bounce" aria-labelledby={title}>
    <header className="ph-bubble-bounce__header">
      <div>
        <h3 id={title}>🎮 {t('Break time', 'ब्रेक टाइम')} · Bubble Bounce</h3>
        <p id={instructions}>{t('Move the paddle with your mouse, touch, or the ← and → keys.', 'पैडल चलाने के लिए माउस, टच या ← और → बटन का उपयोग करें।')}</p>
      </div>
      <div className="ph-bubble-bounce__actions">
        <span>{t('Score', 'स्कोर')} <b>{score}</b> · {t('Best', 'सर्वश्रेष्ठ')} <b>{best}</b></span>
        <button className="ph-bubble-bounce__play" type="button" onClick={togglePlay}>{action}</button>
      </div>
    </header>
    <div className={`ph-bubble-bounce__board${status === 'playing' ? ' ph-bubble-bounce__board--playing' : ''}`}>
      <canvas ref={board} tabIndex={0} aria-label="Bubble Bounce" aria-describedby={instructions} onKeyDown={pressKey}
        onPointerDown={event => {
          if (status === 'playing' && event.pointerType === 'touch') event.currentTarget.setPointerCapture(event.pointerId)
          movePointer(event)
        }} onPointerMove={movePointer} />
      <div className="ph-bubble-bounce__notice" role="status">
        {status === 'ready' && <><span>{t('▶ Ready to play?', '▶ खेलने के लिए तैयार?')}</span><span className="ph-bubble-bounce__bubbles" aria-hidden="true">🫧</span></>}
        {status === 'paused' && <span>{t('Game paused', 'गेम रुका है')}</span>}
        {status === 'finished' && <span>{newBest ? t('🏆 New high score', '🏆 नया हाई स्कोर') : t('Game over! 😅', 'गेम ओवर! 😅')} · {score}</span>}
      </div>
    </div>
  </section>
}

function readBestScore() {
  try {
    const value = Number(localStorage.getItem(bestScoreKey))
    return Number.isSafeInteger(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

function saveBestScore(score: number) {
  try { localStorage.setItem(bestScoreKey, String(score)) } catch { /* Keep the score in memory. */ }
}

function layoutBricks(width: number): Brick[] {
  const columns = width >= 520 ? 8 : 4
  const margin = width >= 520 ? 20 : 12
  const gap = width >= 520 ? 8 : 5
  const brickWidth = (width - 2 * margin - (columns - 1) * gap) / columns
  const brickHeight = columns === 8 ? 30 : 22
  return Array.from({ length: 24 }, (_, index) => {
    const row = Math.floor(index / columns), column = index % columns
    return {
      x: margin + column * (brickWidth + gap), y: margin + row * (brickHeight + gap),
      width: brickWidth, height: brickHeight,
      labelIndex: (column + row) % labels.en.length, color: colors[(column + row * 2) % colors.length],
    }
  })
}

function paddleHalfWidth(width: number) {
  return Math.min(55, width * 0.16)
}

function clampPaddle(x: number, width: number) {
  const half = paddleHalfWidth(width)
  return Math.max(half, Math.min(width - half, x))
}

type Hit = 'bounce' | 'brick' | 'level' | 'lost'

function advanceRound(game: Round, width: number, bricks: Brick[], elapsed: number): Hit | undefined {
  const ball = game.ball
  const oldX = ball.x, oldY = ball.y
  ball.x += ball.vx * elapsed
  ball.y += ball.vy * elapsed
  game.particles = game.particles.filter(particle => particle.life > 0)
  for (const particle of game.particles) {
    particle.x += particle.vx * elapsed
    particle.y += particle.vy * elapsed
    particle.life -= elapsed
  }

  let hit: Hit | undefined
  if (ball.x < radius || ball.x > width - radius) {
    ball.x = Math.max(radius, Math.min(width - radius, ball.x))
    ball.vx = -ball.vx
    hit = 'bounce'
  }
  if (ball.y < radius) {
    ball.y = radius
    ball.vy = Math.abs(ball.vy)
    hit = 'bounce'
  }

  const paddleHalf = paddleHalfWidth(width)
  const offset = ball.x - game.paddle
  if (ball.vy > 0 && oldY + radius <= paddleTop && ball.y + radius >= paddleTop && Math.abs(offset) <= paddleHalf + radius) {
    ball.y = paddleTop - radius
    ball.vy = -Math.min(8, Math.abs(ball.vy) * 1.02)
    ball.vx = offset / paddleHalf * 6
    hit = 'bounce'
  }
  if (ball.y > height + 20) return 'lost'

  const index = bricks.findIndex((brick, i) => !game.broken.has(i) && ball.x + radius >= brick.x && ball.x - radius <= brick.x + brick.width && ball.y + radius >= brick.y && ball.y - radius <= brick.y + brick.height)
  if (index === -1) return hit

  const brick = bricks[index]
  if (oldX + radius <= brick.x || oldX - radius >= brick.x + brick.width) ball.vx = -ball.vx
  else ball.vy = -ball.vy
  game.broken.add(index)
  game.score += 1
  for (let i = 0; i < 10; i += 1) {
    game.particles.push({ x: ball.x, y: ball.y, vx: (Math.random() - 0.5) * 6, vy: (Math.random() - 0.5) * 6, color: brick.color, life: 30 })
  }
  if (game.broken.size === bricks.length) {
    game.broken.clear()
    ball.vy = Math.sign(ball.vy) * Math.min(8, Math.abs(ball.vy) * 1.1)
    return 'level'
  }
  return 'brick'
}

function draw(context: CanvasRenderingContext2D, width: number, bricks: Brick[], game: Round | null, labels: string[]) {
  context.clearRect(0, 0, width, height)
  if (!game) return

  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.font = '700 13px Fredoka, Nunito, sans-serif'
  bricks.forEach((brick, index) => {
    if (game.broken.has(index)) return
    drawRounded(context, brick.x, brick.y + 4, brick.width, brick.height, '#2B234024')
    drawRounded(context, brick.x, brick.y, brick.width, brick.height, brick.color)
    context.fillStyle = '#2B2340'
    context.fillText(labels[brick.labelIndex], brick.x + brick.width / 2, brick.y + brick.height / 2, brick.width - 8)
  })

  for (const particle of game.particles) {
    context.globalAlpha = Math.max(0, particle.life / 30)
    context.fillStyle = particle.color
    context.beginPath()
    context.arc(particle.x, particle.y, 4, 0, 2 * Math.PI)
    context.fill()
  }
  context.globalAlpha = 1

  const half = paddleHalfWidth(width)
  drawRounded(context, game.paddle - half, paddleTop + 4, 2 * half, 14, '#E04F4F')
  drawRounded(context, game.paddle - half, paddleTop, 2 * half, 14, '#FF6B6B')
  const { x, y } = game.ball
  const gradient = context.createRadialGradient(x - 3, y - 3, 1, x, y, radius)
  gradient.addColorStop(0, '#FFFFFF')
  gradient.addColorStop(1, '#8B5CF6')
  context.fillStyle = gradient
  context.beginPath()
  context.arc(x, y, radius, 0, 2 * Math.PI)
  context.fill()
}

function drawRounded(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, color: string) {
  context.fillStyle = color
  context.beginPath()
  context.roundRect(x, y, width, height, 8)
  context.fill()
}

function playSound(context: AudioContext | null, hit: Hit) {
  if (context?.state !== 'running') return
  const oscillator = context.createOscillator(), volume = context.createGain()
  oscillator.frequency.value = { lost: 294, brick: 740, bounce: 520, level: 988 }[hit]
  const time = context.currentTime
  volume.gain.setValueAtTime(0.035, time)
  volume.gain.exponentialRampToValueAtTime(0.001, time + 0.12)
  oscillator.connect(volume)
  volume.connect(context.destination)
  oscillator.addEventListener('ended', () => {
    oscillator.disconnect()
    volume.disconnect()
  }, { once: true })
  oscillator.start(time)
  oscillator.stop(time + 0.12)
}
