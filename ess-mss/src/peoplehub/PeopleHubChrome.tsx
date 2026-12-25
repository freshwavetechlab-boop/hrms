import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { Task, View } from '../types'
import { essFetch } from '../services/essApi'
import { PwaInstallControl } from '../components/PwaInstallControl'
import { usePeopleHub } from './PeopleHubLanguage'
import { usePeopleHubXp } from './PeopleHubRewards'
import './PeopleHub.css'

export type PeopleHubProgress = { streak: number }

const links: { view: View; icon: string; label: string; hindi: string }[] = [
  { view: 'Dashboard', icon: '🏠', label: 'Dashboard', hindi: 'डैशबोर्ड' },
  { view: 'Attendance', icon: '📅', label: 'Attendance', hindi: 'उपस्थिति' },
  { view: 'Leave', icon: '🌴', label: 'Leave', hindi: 'छुट्टी' },
  { view: 'Travel', icon: '✈️', label: 'Travel', hindi: 'यात्रा' },
  { view: 'Expense', icon: '💳', label: 'Expenses', hindi: 'खर्चे' },
  { view: 'People', icon: '🫂', label: 'People', hindi: 'सहकर्मी' },
  { view: 'Messages', icon: '💬', label: 'Messages', hindi: 'संदेश' },
  { view: 'Team', icon: '👥', label: 'My team', hindi: 'मेरी टीम' },
  { view: 'My Tasks', icon: '🔔', label: 'Approvals', hindi: 'अनुमोदन' },
  { view: 'Attendance Review', icon: '🗓️', label: 'Attendance review', hindi: 'उपस्थिति समीक्षा' },
  { view: 'My Profile', icon: '👤', label: 'My profile', hindi: 'मेरी प्रोफ़ाइल' },
  { view: 'Pay', icon: '💰', label: 'Payslips', hindi: 'वेतन पर्चियाँ' },
  { view: 'Tax', icon: '🧾', label: 'Tax', hindi: 'कर' },
  { view: 'Recruitment', icon: '💼', label: 'Recruitment', hindi: 'भर्ती' },
  { view: 'Support', icon: '🎧', label: 'FrevDesk Support', hindi: 'FrevDesk सहायता' },
]

export function PeopleHubPower({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { t } = usePeopleHub()
  const label = active ? t('Switch to classic view', 'क्लासिक व्यू खोलें') : 'Switch to PeopleHub'
  return <button type="button" className="peoplehub-power" aria-label={label} aria-pressed={active} title={label} onClick={onClick}>
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 2.5v9m5.5-6.3a8.5 8.5 0 1 1-11 0" /></svg>
  </button>
}

export function PeopleHubNavigation({ permittedViews, view, onNavigate, soundEnabled, onToggleSound }: {
  permittedViews: ReadonlySet<View>; view: View; onNavigate: (view: View) => void; soundEnabled: boolean; onToggleSound: () => void
}) {
  const { t } = usePeopleHub()
  const [spark, setSpark] = useState<{ target: View | 'home' | 'sound'; count: number } | null>(null)
  const home = t('PeopleHub home', 'PeopleHub होम')
  const sound = t('Game sound', 'गेम की आवाज़')
  const activate = (target: View | 'home' | 'sound', action: () => void) => {
    setSpark(previous => ({ target, count: (previous?.count ?? 0) + 1 }))
    action()
  }
  const sparks = (target: View | 'home' | 'sound') => spark?.target === target
    ? <span className="peoplehub-nav-sparks" aria-hidden="true" key={spark.count}><i /><i /><i /><i /><i /><i /><i /><i /></span>
    : null
  return <nav className="peoplehub-nav" aria-label={t('PeopleHub navigation', 'PeopleHub मेनू')}>
    <button className="peoplehub-mark" type="button" aria-label={home} title={home} onClick={() => activate('home', () => onNavigate('Dashboard'))}>P{sparks('home')}</button>
    <div className="peoplehub-nav-items">
      {links.filter(link => permittedViews.has(link.view)).map(link => {
        const selected = view === link.view || (view === 'Approvals' && link.view === 'My Tasks')
        return <button key={link.view} type="button" aria-current={selected ? 'page' : undefined} onClick={() => activate(link.view, () => onNavigate(link.view))}>
          <span className="peoplehub-nav-icon" aria-hidden="true">{link.icon}</span>
          <strong className="peoplehub-nav-name">{t(link.label, link.hindi)}</strong>
          {sparks(link.view)}
        </button>
      })}
    </div>
    <button className="peoplehub-sound" type="button" aria-label={sound} aria-pressed={soundEnabled} title={sound} onClick={() => activate('sound', onToggleSound)}>{soundEnabled ? '🔊' : '🔇'}{sparks('sound')}</button>
  </nav>
}

const clockOptions: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' }
const clocks = { en: new Intl.DateTimeFormat('en-IN', clockOptions), hi: new Intl.DateTimeFormat('hi-IN', clockOptions) }
const levels = {
  en: ['Rookie', 'Starter', 'Regular', 'Punctual Pro', 'Time Ninja', 'Office Star', 'Attendance Hero', 'Legend', 'Time Lord'],
  hi: ['नए खिलाड़ी', 'शुरुआती', 'नियमित', 'समय के पाबंद', 'टाइम निंजा', 'ऑफ़िस स्टार', 'उपस्थिति हीरो', 'दिग्गज', 'समय के उस्ताद'],
}

function PeopleHubClock() {
  const { language, t } = usePeopleHub()
  const [time, setTime] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setTime(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <time className="peoplehub-clock" dateTime={time.toISOString()} title={t('India Standard Time', 'भारतीय मानक समय')}>{clocks[language].format(time)}</time>
}

export function PeopleHubHeader({ name, view, account, progress, power }: {
  name: string; view: View; account: ReactNode; progress: PeopleHubProgress | null; power: ReactNode
}) {
  const { language, setLanguage, t } = usePeopleHub()
  const page = links.find(link => link.view === (view === 'Approvals' ? 'My Tasks' : view))
  const totalXp = usePeopleHubXp()
  const level = Math.floor(totalXp / 500) + 1
  const xp = totalXp % 500
  const rank = levels[language][Math.min(Math.max(level - 1, 0), levels[language].length - 1)]
  return <header className="peoplehub-header peoplehub-card">
    {account}
    <div className="peoplehub-greeting">
      <strong>{t('Hello', 'नमस्ते')}, {name.split(' ')[0]}!</strong>
      <small>{page ? t(page.label, page.hindi) : view}</small>
    </div>
    <div className="peoplehub-xp" title={`${t('Level', 'स्तर')} ${level} · ${rank}`}>
      <div><b>{t('Level', 'स्तर')} {level}</b><span className="peoplehub-xp-count" key={totalXp}>{xp} / 500 XP</span></div>
      <div className="peoplehub-xp-track" role="progressbar" aria-valuenow={xp} aria-valuemin={0} aria-valuemax={500} aria-label={t('PeopleHub experience points', 'PeopleHub अनुभव अंक')}>
        <span style={{ width: `${xp / 5}%` }} />
      </div>
    </div>
    {progress &&
      <span className="peoplehub-streak" title={t('Present-day streak this month', 'इस महीने लगातार उपस्थिति')}><span aria-hidden="true">🔥</span> {t(`${progress.streak}-day streak`, `लगातार ${progress.streak} दिन`)}</span>
    }
    <div className="peoplehub-header-tools">
      <PeopleHubClock />
      <div className="peoplehub-language" role="group" aria-label={t('Display language', 'भाषा चुनें')}>
        <button type="button" lang="en" aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>English</button>
        <button type="button" lang="hi" aria-pressed={language === 'hi'} onClick={() => setLanguage('hi')}>हिंदी</button>
      </div>
      <PwaInstallControl peopleHub />{power}
    </div>
  </header>
}

function approvalKind(task: Task) {
  if (task.resourceType.includes('Attendance')) return { icon: '🛠️', label: 'Attendance', hindi: 'उपस्थिति', tone: 'sun' }
  if (task.resourceType.includes('Leave')) return { icon: '🌴', label: 'Leave', hindi: 'छुट्टी', tone: 'grape' }
  if (task.resourceType.includes('Travel')) return { icon: '✈️', label: 'Travel', hindi: 'यात्रा', tone: 'mint' }
  const label = task.resourceType.replace(/([a-z])([A-Z])/g, '$1 $2')
  return { icon: '📋', label, hindi: label, tone: 'coral' }
}

function approvalEmployee(task: Task) {
  try {
    const fields = JSON.parse(task.payloadJson) as Record<string, unknown> | null
    const name = fields?.employeeName ?? fields?.EmployeeName
    return typeof name === 'string' ? name : ''
  } catch { return '' }
}

export function PeopleHubApprovalRail({ userId, clientId, refresh, onOpenTask }: {
  userId: number; clientId?: number; refresh?: number; onOpenTask: (id: number) => void
}) {
  const { t } = usePeopleHub()
  const [tasks, setTasks] = useState<Task[]>([])
  const [state, setState] = useState<'loading' | 'error' | 'ready'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void essFetch('/api/workflows/tasks/pending', { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Unable to load approvals.')
      const items: Task[] = await response.json()
      if (!controller.signal.aborted) { setTasks(items); setState('ready') }
    }).catch(() => { if (!controller.signal.aborted) setState('error') })
    return () => controller.abort()
  }, [userId, clientId, refresh, attempt])
  const pendingCount = state === 'ready' ? tasks.length : '–'
  const heading = t('Pending approvals', 'लंबित अनुमोदन')
  return <aside className={`peoplehub-approval-rail${open ? ' is-open' : ''}`} aria-label={heading}>
    <h2 className="peoplehub-approval-head peoplehub-approval-heading"><span>🔔 {heading}</span><b>{pendingCount}</b></h2>
    <button className="peoplehub-approval-head peoplehub-approval-toggle" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span>🔔 {heading}</span><b>{pendingCount}</b>
    </button>
    <div className="peoplehub-approval-list" aria-live="polite">
      {state === 'loading' && <p className="peoplehub-approval-empty">{t('Loading approvals…', 'अनुमोदन लोड हो रहे हैं…')}</p>}
      {state === 'error' && <div className="peoplehub-approval-empty"><p>{t('Approvals could not be loaded.', 'अनुमोदन लोड नहीं हो पाए।')}</p><button type="button" className="peoplehub-button" onClick={() => { setState('loading'); setAttempt(value => value + 1) }}>{t('Retry', 'फिर कोशिश करें')}</button></div>}
      {state === 'ready' && tasks.length === 0 && <div className="peoplehub-approval-empty"><span aria-hidden="true">🎉</span><strong>{t('No pending approvals', 'कोई अनुमोदन बाकी नहीं')}</strong></div>}
      {state === 'ready' && tasks.map(task => {
        const kind = approvalKind(task)
        const employee = approvalEmployee(task)
        const label = t(kind.label, kind.hindi)
        return <article className="peoplehub-approval-card" key={task.id}>
          <div><span data-tone={kind.tone} aria-hidden="true">{kind.icon}</span><div><strong>{employee || label}</strong><small>{employee ? `${label} · ` : ''}{task.stageName} · #{task.id}</small></div></div>
          <button className="peoplehub-button" type="button" onClick={() => { onOpenTask(task.id); setOpen(false) }}>{t('Review', 'समीक्षा करें')} →</button>
        </article>
      })}
    </div>
  </aside>
}
