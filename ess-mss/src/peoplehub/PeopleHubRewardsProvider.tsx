import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePeopleHub } from './PeopleHubLanguage'
import { PeopleHubRewardAction, PeopleHubXp, peopleHubRewards } from './PeopleHubRewards'
import type { AwardPeopleHubXp } from './PeopleHubRewards'
import './PeopleHubRewards.css'

const bubbleColors = ['#ff6b6b', '#3ddc97', '#ffd166', '#8b5cf6', '#60a5fa', '#ff8fb1']
const xpLevel = 500
const burstLifetime = 1650

type Reward = { id: number; points: number; x: number; y: number; newLevel?: number; bubbles: CSSProperties[] }

function loadXp(key: string) {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isSafeInteger(value) && value >= 0 ? value : 0
  } catch {
    return 0
  }
}

function bubbleBurst(count: number, distance: number) {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2 + (Math.random() - .5) * .45
    const radius = (Math.random() * .65 + .35) * distance
    return {
      '--ph-bubble-color': bubbleColors[index % bubbleColors.length],
      '--ph-bubble-size': `${Math.round(7 + Math.random() * 16)}px`,
      '--ph-bubble-x': `${Math.round(Math.cos(angle) * radius)}px`,
      '--ph-bubble-y': `${Math.round(Math.sin(angle) * radius - 32)}px`,
      '--ph-bubble-duration': `${Math.round(1030 + Math.random() * 390)}ms`,
      '--ph-bubble-delay': `${Math.round(Math.random() * 130)}ms`,
    } as CSSProperties
  })
}

function RewardBurst({ reward, onFinish }: { reward: Reward; onFinish: (id: number) => void }) {
  const { t } = usePeopleHub()
  useEffect(() => {
    const timer = window.setTimeout(() => onFinish(reward.id), burstLifetime)
    return () => window.clearTimeout(timer)
  }, [onFinish, reward.id])

  return <div className="ph-reward-burst" style={{ left: reward.x, top: reward.y }}>
    <div className="ph-reward-particles" aria-hidden="true">
      {reward.bubbles.map((style, index) => <i key={index} style={style} />)}
    </div>
    <div className="ph-reward-float" aria-hidden="true">
      {reward.newLevel && <small>🏆 {t(`Level ${reward.newLevel}`, `स्तर ${reward.newLevel}`)}</small>}
      <strong>+{reward.points} XP</strong>
    </div>
  </div>
}

export function PeopleHubRewardsProvider({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const { enabled, t } = usePeopleHub()
  const [xp, setXp] = useState(() => loadXp(storageKey))
  const xpRef = useRef(xp)
  const sequence = useRef(0)
  const [active, setActive] = useState<Reward[]>([])
  const [announcement, setAnnouncement] = useState<Reward | null>(null)
  const finish = useCallback((id: number) => setActive(current => current.filter(reward => reward.id !== id)), [])

  const award = useCallback<AwardPeopleHubXp>((kind, source) => {
    if (!enabled) return
    const points = peopleHubRewards[kind]
    const previous = xpRef.current
    const next = Math.max(previous, loadXp(storageKey)) + points
    xpRef.current = next
    setXp(next)
    try { localStorage.setItem(storageKey, String(next)) } catch { /* XP still works for this session. */ }

    const origin = source?.isConnected ? source.getBoundingClientRect() : undefined
    const width = document.documentElement.clientWidth
    const height = document.documentElement.clientHeight
    const rectVisible = origin && origin.width > 0 && origin.height > 0
    const x = rectVisible ? origin.left + origin.width / 2 : width / 2
    const y = rectVisible ? origin.top : height * .57
    const levelBefore = Math.floor((next - points) / xpLevel)
    const levelAfter = Math.floor(next / xpLevel)
    const reward: Reward = {
      id: ++sequence.current,
      points,
      x: Math.max(72, Math.min(width - 72, x)),
      y: Math.max(96, Math.min(height - 40, y)),
      newLevel: levelAfter > levelBefore ? levelAfter + 1 : undefined,
      bubbles: bubbleBurst(levelAfter > levelBefore ? 34 : 26, Math.min(238, width * .46)),
    }
    setActive(current => [...current.slice(-2), reward])
    setAnnouncement(reward)
  }, [enabled, storageKey])

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== storageKey) return
      const next = loadXp(storageKey)
      xpRef.current = next
      setXp(next)
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [storageKey])

  return <PeopleHubRewardAction.Provider value={award}>
    <PeopleHubXp.Provider value={xp}>{children}</PeopleHubXp.Provider>
    {enabled && createPortal(<div className="ph-reward-layer">
      <div className="ph-reward-live" role="status" aria-atomic="true">
        {announcement && <span key={announcement.id}>{t(`+${announcement.points} XP earned.`, `+${announcement.points} XP मिले।`)}{announcement.newLevel ? ` ${t(`Level ${announcement.newLevel} reached.`, `आप स्तर ${announcement.newLevel} पर पहुँच गए।`)}` : ''}</span>}
      </div>
      {active.map(reward => <RewardBurst key={reward.id} reward={reward} onFinish={finish} />)}
    </div>, document.body)}
  </PeopleHubRewardAction.Provider>
}
