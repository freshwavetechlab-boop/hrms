import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DownOutlined, LogoutOutlined, PlusOutlined, UserOutlined } from '@ant-design/icons'
import { Alert, Button, ConfigProvider, Dropdown, Select, Spin, type ThemeConfig } from 'antd'
import { useAuthSession } from '../AuthGate'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import { clientChoice, ClientOptionLabel, clientSelectProps } from '../ClientOption'
import { notifyRecruitmentChanged, useRecruitmentRefresh } from '../../hooks/useRecruitmentRefresh'
import { getJsonResult } from '../../services/apiClient'
import { getRosterClientSummary } from '../../services/recruitmentDocumentService'
import { currentRecruitmentJobPostings } from '../../services/recruitmentJobVersions'
import { getApplicationsPage, type RecruitmentApplicationsPage } from '../../services/recruitmentTalentService'
import type { Client, RecruitmentInterview } from '../../types/payroll'
import type { RecruitmentJobPosting } from '../../types/recruitmentOrchestration'
import { apiUtcDate } from '../../utils/apiDateTime'
import { hasRecruitmentPermission } from '../../utils/requisitionAccess'
import { recruitmentQLane, recruitmentQLanes, recruitmentQSections, type RecruitmentQNavigation, type RecruitmentQPanel, type RecruitmentQSection } from '../../utils/recruitmentQMode'
import RecruitmentQModeSwitch from './RecruitmentQModeSwitch'
import RecruitmentQFilterLabel, { RecruitmentQMenuIcon } from './RecruitmentQFilterLabel'
import RecruitmentQNavWater from './RecruitmentQNavWater'
import './RecruitmentQWorkspace.css'
import './RecruitmentQLiquidGlass.css'

const RecruitmentQHiring = lazy(() => import('./RecruitmentQHiring'))
const RecruitmentQPeople = lazy(() => import('./RecruitmentQPeople'))
const RecruitmentQOffers = lazy(() => import('./RecruitmentQOffer').then(module => ({ default: module.RecruitmentQOffersPage })))
const RecruitmentQAccount = lazy(() => import('./RecruitmentQAccount'))
const WorkflowTasks = lazy(() => import('../WorkflowTasks'))
const RecruitmentQDocumentTasks = lazy(() => import('./RecruitmentQDocumentTasks'))

type Props = {
  embedded: boolean
  returnToWindows?: boolean
  clientId: number
  clients: readonly Client[]
  clientLoad: 'loading' | 'ready' | 'error'
  canChooseClient: boolean
  onClientChange: (id: number) => void
  onClientRetry: () => void
  section: RecruitmentQSection
  panel?: RecruitmentQPanel
  canViewTasks: boolean
  availableSections: readonly RecruitmentQSection[]
  positionId: number
  initialApplicationId: number
  createRequested: number
  onCreateOpened: () => void
  onNavigate: RecruitmentQNavigation
  onShellNavigate: (section: RecruitmentQSection) => void
  onClassic: () => void
  onOpenPanel: (panel: RecruitmentQPanel) => void
  onSignOut: () => void
  onPendingChange: (pending: { dirty: boolean; busy: boolean }) => void
}

const font = '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif'
const theme: ThemeConfig = {
  token: { fontFamily: font, colorText: '#231d39', colorTextSecondary: '#625a79', colorPrimary: '#6343d7', colorLink: '#6343d7', colorBorder: '#c9c0dc', borderRadius: 13, controlHeight: 40 },
  components: {
    Select: { colorBgContainer: 'rgba(255,255,255,.58)', colorBgElevated: '#f2edfc', controlItemBgHover: '#eee4fa', controlItemBgActive: '#e4d5fb' },
    Dropdown: { colorBgElevated: '#f2edfc', controlItemBgHover: '#eee4fa', controlItemBgActive: '#e4d5fb' },
    Input: { colorBgContainer: 'rgba(255,255,255,.58)' },
    InputNumber: { colorBgContainer: 'rgba(255,255,255,.58)' },
    Modal: { titleFontSize: 20, headerBg: 'transparent' },
  },
}

const metricIconPaths = {
  jobs: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M4 6h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zm-2 7a21 21 0 0 0 20 0m-10 0h.01',
  candidates: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  interviews: 'M21 7V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M8 2v4m8-4v4M3 10h8m11 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0zm-5-2v2l1 1',
  offers: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h5m3-20 6 6v2m-6-8v6h6m-3 13 5-5a1.4 1.4 0 0 0-2-2l-5 5-1 3zM8 13h5m-5 4h2',
}

export default function RecruitmentQWorkspace({ embedded, returnToWindows, clientId, clients, clientLoad, canChooseClient, onClientChange, onClientRetry, section,
  availableSections, panel, canViewTasks, positionId, initialApplicationId, createRequested, onCreateOpened, onNavigate, onShellNavigate, onClassic,
  onOpenPanel, onSignOut, onPendingChange }: Props) {
  const session = useAuthSession()
  const user = session?.user
  const popups = useRef<HTMLDivElement>(null)
  const scrollRegion = useRef<HTMLDivElement>(null)
  const navTrack = useRef<HTMLDivElement>(null)
  const navIndicator = useRef<HTMLSpanElement>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  useRecruitmentRefresh(clientId, () => setRevision(value => value + 1), !busy)
  useEffect(() => { scrollRegion.current?.scrollTo(0, 0) }, [section, panel])
  useLayoutEffect(() => {
    const track = navTrack.current
    const indicator = navIndicator.current
    const scroller = track?.parentElement
    if (!track || !indicator || !scroller) return
    const active = track.querySelector<HTMLButtonElement>('button[aria-current="page"]')
    indicator.toggleAttribute('data-visible', Boolean(active))
    if (!active) return
    function place() {
      if (!active || !indicator || !scroller) return
      indicator.style.setProperty('--q-nav-indicator-x', active.offsetLeft + 'px')
      indicator.style.setProperty('--q-nav-indicator-y', active.offsetTop + 'px')
      indicator.style.width = active.offsetWidth + 'px'
      indicator.style.height = active.offsetHeight + 'px'
      const { left, top } = scroller.getBoundingClientRect()
      const item = active.getBoundingClientRect()
      scroller.scrollBy({
        left: item.left < left ? item.left - left : Math.max(0, item.right - left - scroller.clientWidth),
        top: item.top < top ? item.top - top : Math.max(0, item.bottom - top - scroller.clientHeight),
      })
    }
    place()
    const resizeObserver = new ResizeObserver(place)
    resizeObserver.observe(track)
    resizeObserver.observe(scroller)
    track.querySelectorAll<HTMLButtonElement>('button').forEach(item => resizeObserver.observe(item))
    return () => resizeObserver.disconnect()
  }, [availableSections, canViewTasks, section, panel])

  const onPending = useCallback((pending: { dirty: boolean; busy: boolean }) => {
    setBusy(pending.busy)
    onPendingChange(pending)
  }, [onPendingChange])
  const onTaskBusy = useCallback((busy: boolean) => onPending({ dirty: false, busy }), [onPending])

  const onChanged = (job?: RecruitmentJobPosting) => {
    notifyRecruitmentChanged({ clientId })
    if (job?.status === 'Published' && section === 'needs') onNavigate('jobs')
  }

  const name = user?.displayName || user?.email || 'My profile'
  const client = clients.find(row => row.id === clientId)
  const clientSelect = useMemo(() => clientSelectProps(clients.map(clientChoice)), [clients])
  const fallbackSection = availableSections.includes('home') ? 'home' : availableSections[0]
  const activeMenuItem = !panel && availableSections.includes(section) ? section : panel === 'tasks' && canViewTasks ? 'tasks' : null
  const canCreate = hasRecruitmentPermission(user, 'recruitment.rfr.create')
  const canPublish = hasRecruitmentPermission(user, 'recruitment.publish')
  const canOpenJobs = availableSections.includes('jobs')
  const canOpenPipeline = availableSections.includes('pipeline')
  const clientPrompt = clientLoad === 'loading' ? 'Loading clients…' : clientLoad === 'error' ? 'Clients unavailable'
    : clients.length ? 'Choose a client' : 'No accessible clients'

  let content
  if (panel === 'profile' && user) {
    content = <RecruitmentQAccount user={session?.originalUser ?? user} />
  } else if (panel === 'tasks' && canViewTasks) {
    content = <div className="recruitment-q-view recruitment-q-rise recruitment-q-tasks">
      <header className="recruitment-q-view-header"><h1>My Tasks</h1></header>
      <WorkflowTasks onBusyChange={onTaskBusy} onActionRecorded={receipt => {
        if (receipt.clientId) notifyRecruitmentChanged({ clientId: receipt.clientId })
      }} />
      {clientId > 0 && hasRecruitmentPermission(user, 'recruitment.offer.issue', 'recruitment.candidate.manage', 'employees.manage') &&
        <RecruitmentQDocumentTasks key={clientId} clientId={clientId} refreshKey={revision} />}
    </div>
  } else if (!clientId) {
    content = <div className="recruitment-q-view recruitment-q-rise">
      <header className="recruitment-q-view-header"><h1>{recruitmentQSections.find(item => item.key === section)?.label}</h1></header>
      <div className="recruitment-q-glass recruitment-q-empty"><span aria-hidden="true">✦</span><h2>{clientPrompt}</h2>
        {clientLoad === 'error' && <p>Use Reload clients to try again.</p>}
        {clientLoad === 'ready' && clients.length > 0 && <p>Select the company you want to hire for from the top right.</p>}
      </div>
    </div>
  } else if (section === 'home') {
    content = <RecruitmentQHome clientId={clientId} availableSections={availableSections} revision={revision}
      canCreate={canCreate && canPublish && canOpenJobs} onNavigate={onNavigate} />
  } else if (section === 'needs' || section === 'jobs') {
    content = <RecruitmentQHiring clientId={clientId} clientName={client?.name ?? ''} clients={clients} view={section}
      canCreate={canCreate} canPublish={canPublish} canViewJobs={canOpenJobs} canViewCandidates={canOpenPipeline || availableSections.includes('candidates')}
      createRequested={createRequested} onCreateOpened={onCreateOpened} refreshKey={revision} onChanged={onChanged} onPendingChange={onPending}
      onOpenCandidates={(id, postingId) => onNavigate(canOpenPipeline ? 'pipeline' : 'candidates', id, postingId)} />
  } else if (section === 'offers') {
    content = <RecruitmentQOffers clientId={clientId} clientName={client?.name} refreshKey={revision} onChanged={onChanged} onPendingChange={onPending}
      onOpenPipeline={canOpenPipeline ? () => onShellNavigate('pipeline') : undefined}
      onOpenTasks={canViewTasks ? () => onOpenPanel('tasks') : undefined} />
  } else {
    content = <RecruitmentQPeople clientId={clientId} clientName={client?.name} testMeetings={client?.code?.trim().toLowerCase() === 'test'} view={section} positionId={positionId} initialApplicationId={initialApplicationId}
      onSelectPosition={id => onNavigate(section, id)} refreshKey={revision} onChanged={onChanged} onPendingChange={onPending}
      permissions={{ canManageCandidates: hasRecruitmentPermission(user, 'recruitment.candidate.manage'),
        canScheduleInterview: hasRecruitmentPermission(user, 'recruitment.interview.schedule'),
        canManageOffers: hasRecruitmentPermission(user, 'recruitment.offer.manage', 'recruitment.proposal.manage'),
        canIssueOffers: hasRecruitmentPermission(user, 'recruitment.offer.issue') }} />
  }

  const ContentRegion = embedded ? 'section' : 'main'
  const workspace = <ContentRegion className="recruitment-q-main" aria-label="TalentFlow recruiting workspace" key={panel ?? section}>
    <Suspense fallback={<div className="recruitment-q-glass recruitment-q-home-panel" role="status"><Spin size="small" /> Loading workspace…</div>}>
      {content}
    </Suspense>
  </ContentRegion>

  // Ant's outer modal ignores pointer events. Mount dropdowns inside its interactive content.
  return <ConfigProvider theme={embedded ? undefined : theme} getPopupContainer={trigger => trigger?.closest<HTMLElement>('.ant-modal-content, .ant-drawer-content') ?? popups.current ?? document.body}>
    <div className={embedded ? 'recruitment-q recruitment-q-windows' : 'recruitment-q recruitment-q-standalone'} ref={scrollRegion}>
      {embedded ? workspace : <div className="recruitment-q-layout">
        <aside className="recruitment-q-sidebar recruitment-q-glass" aria-label="TalentFlow sidebar">
          <button className="recruitment-q-brand recruitment-q-press" type="button" onClick={() => onShellNavigate(fallbackSection)} aria-label="Frevo One HR home">
            <img src="/assets/FrevoOneLogo.png" alt="" />
          </button>
          <nav className="recruitment-q-nav" aria-label="TalentFlow navigation">
            <div className="recruitment-q-nav-track" ref={navTrack}>
            <span className="recruitment-q-nav-indicator" aria-hidden="true" ref={navIndicator}>
              {activeMenuItem && <RecruitmentQNavWater track={navTrack} activeItem={activeMenuItem} />}
            </span>
            {recruitmentQSections.filter(item => availableSections.includes(item.key)).map(item => <button type="button" key={item.key}
              className="recruitment-q-nav-item recruitment-q-press" aria-current={!panel && item.key === section ? 'page' : undefined} onClick={() => onShellNavigate(item.key)}>
              <RecruitmentQMenuIcon name={item.key} /><span className="recruitment-q-nav-label">{item.label}</span>
            </button>)}
            {canViewTasks && <button type="button" className="recruitment-q-nav-item recruitment-q-press" aria-current={panel === 'tasks' ? 'page' : undefined}
              onClick={() => onOpenPanel('tasks')}><RecruitmentQMenuIcon name="tasks" /><span className="recruitment-q-nav-label">My Tasks</span></button>}
            </div>
          </nav>
        </aside>
        <div className="recruitment-q-content">
          <div className="recruitment-q-topbar">
            <div className="recruitment-q-client-control">
              <div className="recruitment-q-client-row">
                <RecruitmentQModeSwitch active returnToWindows={returnToWindows} onClick={onClassic} />
                {canChooseClient ? <Select {...clientSelect} className="recruitment-q-client-select" value={clientId || undefined} aria-label="Hiring client" placement="bottomRight"
                  loading={clientLoad === 'loading'} disabled={busy} title={client?.name}
                  placeholder={clientLoad === 'ready' ? <RecruitmentQFilterLabel kind="client">{clientPrompt}</RecruitmentQFilterLabel> : clientPrompt} onChange={onClientChange} />
                  : <span className="recruitment-q-bound-client recruitment-q-glass" title={client?.name}>
                    {client ? <ClientOptionLabel choice={clientChoice(client)} selected /> : 'Assigned client'}
                  </span>}
                <Dropdown trigger={['click']} placement="bottomRight" autoFocus open={accountOpen} onOpenChange={setAccountOpen}
                  menu={{ items: [
                    { key: 'profile', label: 'My profile', icon: <UserOutlined /> },
                    { key: 'signout', label: 'Sign out', icon: <LogoutOutlined /> },
                  ], onClick: ({ key }) => {
                    setAccountOpen(false)
                    if (key === 'profile') onOpenPanel('profile')
                    if (key === 'signout') onSignOut()
                  } }}>
                  <button type="button" className="recruitment-q-account-trigger recruitment-q-press" aria-label={`Account menu for ${name}`}
                    title={name} aria-haspopup="menu" aria-expanded={accountOpen} aria-current={panel === 'profile' ? 'page' : undefined}>
                    <span className="recruitment-q-avatar" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
                    <DownOutlined aria-hidden="true" />
                  </button>
                </Dropdown>
                {clientLoad === 'error' && <Button type="link" size="small" onClick={onClientRetry}>Reload clients</Button>}
              </div>
            </div>
          </div>
          {workspace}
        </div>
      </div>}
      <div ref={popups} className="recruitment-q-popups" />
    </div>
  </ConfigProvider>
}

const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const calendarDate = new Intl.DateTimeFormat('en-CA', { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Asia/Kolkata' })
type UpcomingInterview = Pick<RecruitmentInterview, 'id' | 'candidateName' | 'roundCode' | 'scheduledStart'>
type InterviewSummary = { today: number; upcoming: UpcomingInterview[] }
type HomeData = { jobs?: number | null; candidates?: RecruitmentApplicationsPage | null; interviews?: InterviewSummary | null; offers?: number | null }

function RecruitmentQHome({ clientId, availableSections, revision, canCreate, onNavigate }: {
  clientId: number; availableSections: readonly RecruitmentQSection[]; revision: number; canCreate: boolean; onNavigate: RecruitmentQNavigation
}) {
  const canReadJobs = availableSections.includes('jobs')
  const canReadCandidates = availableSections.includes('candidates')
  const canReadInterviews = availableSections.includes('interviews')
  const canReadOffers = availableSections.includes('offers')
  const [data, setData] = useState<HomeData>({})

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, loader: false, toast: false as const }
    const update = (patch: HomeData) => {
      if (!controller.signal.aborted) setData(current => ({ ...current, ...patch }))
    }
    if (canReadJobs) void getJsonResult<RecruitmentJobPosting[]>(`/api/recruitment-orchestration/job-postings?clientId=${clientId}`, [], options).then(result => {
      const now = Date.now()
      const active = currentRecruitmentJobPostings(result.data).filter(job => job.clientId === clientId && job.status === 'Published'
        && (!job.opensAtUtc || apiUtcDate(job.opensAtUtc).getTime() <= now) && (!job.closesAtUtc || apiUtcDate(job.closesAtUtc).getTime() > now))
      update({ jobs: result.ok ? active.length : null })
    })
    if (canReadCandidates) void getApplicationsPage({ clientId, pageSize: 6, sort: 'newest', includeFacets: true }, options)
      .then(result => update({ candidates: result.ok ? result.data : null }))
    if (canReadInterviews) void getJsonResult<InterviewSummary | null>(`/api/recruitment/interviews/summary?clientId=${clientId}`, null, options)
      .then(async result => {
        if (result.ok || controller.signal.aborted || ![404, 405].includes(result.status)) {
          update({ interviews: result.ok ? result.data : null })
          return
        }
        const legacy = await getJsonResult<RecruitmentInterview[]>(`/api/recruitment/interviews?clientId=${clientId}`, [], options)
        if (!legacy.ok) { update({ interviews: null }); return }
        const today = calendarDate.format(new Date())
        const now = Date.now()
        const rows = legacy.data.filter(row => row.clientId === clientId)
          .map(row => ({ row, start: apiUtcDate(row.scheduledStart) })).filter(item => Number.isFinite(item.start.getTime()))
        update({ interviews: {
          today: rows.filter(({ row, start }) => calendarDate.format(start) === today && !['Cancelled', 'No Show'].includes(row.status)).length,
          upcoming: rows.filter(({ row, start }) => ['Scheduled', 'Rescheduled'].includes(row.status) && start.getTime() >= now - 3_600_000)
            .sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, 5).map(({ row }) => row),
        } })
      })
    if (canReadOffers) void getRosterClientSummary(controller.signal)
      .then(result => update({ offers: result.ok ? result.data.find(row => row.clientId === clientId)?.offerCount ?? 0 : null }))
    return () => controller.abort()
  }, [clientId, revision, canReadJobs, canReadCandidates, canReadInterviews, canReadOffers])

  const upcoming = data.interviews?.upcoming
  const stageTotals = new Map<string, number>()
  for (const [key, total] of Object.entries(data?.candidates?.counts ?? {})) {
    if (!key.startsWith('stage:') || total == null) continue
    const stage = recruitmentQLane(key.slice(6))
    stageTotals.set(stage, (stageTotals.get(stage) || 0) + total)
  }
  const stageMetricsReady = !!data?.candidates && (!data.candidates.total || stageTotals.size > 0)
  const biggest = Math.max(1, ...stageTotals.values())
  const tiles = [
    { key: 'jobs', label: 'Live jobs', count: data?.jobs },
    { key: 'candidates', label: 'Candidates', count: data.candidates === null ? null : data.candidates?.total },
    { key: 'interviews', label: 'Interviews today', count: data.interviews === null ? null : data.interviews?.today },
    { key: 'offers', label: 'Offers made', count: data?.offers },
  ] as const

  return <div className="recruitment-q-view recruitment-q-rise">
    <header className="recruitment-q-view-header"><div><h1>Hello 👋</h1><p>Here is what is happening in your hiring today.</p></div>
      {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={() => onNavigate('jobs', undefined, undefined, { newRole: true })}>New job</Button>}
    </header>
    {Object.values(data).some(value => value === null) && <Alert type="warning" showIcon message="Some hiring totals could not be loaded." />}
    <div className="recruitment-q-metrics">
      {tiles.filter(tile => availableSections.includes(tile.key)).map((tile, index) => <button type="button" key={tile.key}
        className="recruitment-q-glass recruitment-q-pop recruitment-q-rise recruitment-q-metric" style={{ animationDelay: `${index * 80}ms` }} onClick={() => onNavigate(tile.key)}>
        <span className="recruitment-q-metric-icon"><WorkspaceIcon icon={recruitmentQSections.find(item => item.key === tile.key)!.icon}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={metricIconPaths[tile.key]} /></svg>
        </WorkspaceIcon></span>
        <strong>{tile.count === undefined ? <Spin size="small" /> : tile.count ?? '—'}</strong><span>{tile.label}</span>
      </button>)}
    </div>

    {(canReadCandidates || canReadInterviews) && <div className="recruitment-q-home-grid">
      {canReadCandidates && <section className="recruitment-q-glass recruitment-q-rise recruitment-q-home-panel" style={{ animationDelay: '150ms' }}>
        <h2>Where candidates are</h2>
        <div className="recruitment-q-stage-summary">{recruitmentQLanes.map(lane => {
          const count = stageTotals.get(lane) ?? 0
          return <div key={lane}><span>{lane}</span><span className="recruitment-q-stage-track"><i style={{ width: `${count / biggest * 100}%` }} /></span><strong>{stageMetricsReady ? count : '—'}</strong></div>
        })}</div>
      </section>}
      {canReadInterviews && <section className="recruitment-q-glass recruitment-q-rise recruitment-q-home-panel" style={{ animationDelay: '220ms' }}>
        <h2>Coming interviews</h2>
        {data.interviews === undefined ? <Spin size="small" /> : upcoming?.length ? <ul className="recruitment-q-home-list">{upcoming.map(interview => {
          const start = apiUtcDate(interview.scheduledStart)
          return <li key={interview.id}><span><strong>{interview.candidateName}</strong> · <span>{interview.roundCode}</span></span>
            <time dateTime={start.toISOString()}>{date.format(start)}</time></li>
        })}</ul> : <p>{upcoming ? 'No interviews planned yet.' : 'Interviews are unavailable.'}</p>}
      </section>}
    </div>}

    {canReadCandidates && <section className="recruitment-q-glass recruitment-q-rise recruitment-q-home-panel" style={{ animationDelay: '300ms' }}>
      <h2>Newest candidates</h2>
      {data.candidates === undefined ? <Spin size="small" /> : data.candidates?.rows.length ? <ul className="recruitment-q-home-list recruitment-q-latest-candidates">{data.candidates.rows.map(row => {
        const stage = recruitmentQLane(row.currentStage, row.currentStatus)
        const score = row.atsScore
        return <li key={row.id}><button type="button" onClick={() => onNavigate('candidates', undefined, undefined, { applicationId: row.id })}>
          <span><strong>{row.candidateName}</strong><small>{row.positionTitle}</small></span>
          <span className="recruitment-q-score-badge" data-tone={score == null ? 'neutral' : score >= 70 ? 'green' : score >= 40 ? 'amber' : 'red'} title="ATS score">{score == null ? '–' : Math.round(score)}</span>
          <span className="recruitment-q-stage-badge" data-stage={stage}>{stage}</span>
        </button></li>
      })}</ul> : <p>{data.candidates ? 'Nobody has applied yet. Make a job live and share its link to start getting resumes.' : 'Candidates are unavailable.'}</p>}
    </section>}
  </div>
}

