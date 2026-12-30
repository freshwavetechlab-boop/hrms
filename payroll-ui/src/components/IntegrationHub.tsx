import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Button, Popconfirm } from 'antd'
import { ApiOutlined, AudioOutlined, CloudServerOutlined, CustomerServiceOutlined, FileTextOutlined, ReloadOutlined, VideoCameraOutlined } from '@ant-design/icons'
import { deleteJson, getJsonResult, postJson, putJson } from '../services/apiClient'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { DeskSettings, MeetSettings, type Channel, type Connection, type SaveSettings } from './FrevMeetSettings'
import { CheckRow, Environment, Status } from './IntegrationHealth'
import { combined, variable, type Check, type Report } from '../services/integrationHealth'
import './IntegrationHub.css'

const path = '/api/integrations/frevmeet'
const options = { loader: false, toast: false }
const tabs = [
  ['models', 'AI model pool', 'pilot', ApiOutlined],
  ['calling', 'FrevDesk calling', 'support', CustomerServiceOutlined],
  ['meet', 'FrevMeet', 'calendarCheck', VideoCameraOutlined],
  ['capture', 'Recording & transcripts', 'document', FileTextOutlined],
  ['speech', 'FrevSpeech', 'handset', AudioOutlined],
  ['server', 'Environment & migration', 'server', CloudServerOutlined],
] as const
type Tab = typeof tabs[number][0]
const off = (detail: string): Check => ({ state: 'off', detail })

export default function IntegrationHub({ children, openMeet, model }: { children: ReactNode; openMeet?: boolean; model: string }) {
  const [tab, select] = useState<Tab>(openMeet ? 'meet' : 'models')
  const [connection, setConnection] = useState<Connection | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [reload, refresh] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [healthError, setHealthError] = useState('')
  const [stale, setStale] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let pending = false
    const check = async () => {
      if (pending || document.hidden || signal.aborted) return
      pending = true
      setChecking(true)
      let current = connection
      if (!current) {
        const result = await getJsonResult<Connection | null>(path, null, { ...options, signal })
        if (signal.aborted) return
        if (!result.data?.paused) {
          setHealthError(result.error || 'Service settings unavailable. Check the Payroll.API version.')
          setChecking(false)
          pending = false
          return
        }
        current = result.data
        setHealthError('')
        setConnection(current)
        return // The effect restarts with the new settings version.
      }
      const result = await getJsonResult<Report | null>(path + '/health', null, { ...options, signal, timeoutMs: 15000 })
      if (signal.aborted) return
      const changed = !!result.data && current.version !== result.data.version
      setStale(changed)
      setReport(changed ? null : result.data)
      setHealthError(changed ? 'Settings changed in another session. Reload before editing.' :
        result.data ? '' : result.error || 'Health checks unavailable. Check the API connection.')
      setChecking(false)
      pending = false
    }
    void check()
    const interval = window.setInterval(check, 45000)
    document.addEventListener('visibilitychange', check)
    return () => {
      controller.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
    }
  }, [connection, reload])

  const busy = saving || stale
  const save: SaveSettings = async (body, message) => {
    if (!connection || busy) return false
    setSaving(true)
    setError('')
    setNotice('')
    const version = connection.version
    const write = version ? putJson : postJson
    const result = body
      ? await write(path, { webSocketUrl: '', ...body, version }, null as Connection | null, options)
      : await deleteJson<Connection | null>(path + '?version=' + encodeURIComponent(version), null, options)
    setSaving(false)
    if (!result.ok || !result.data) {
      setError(result.error || 'Update failed. Reload settings and try again.')
      if (result.status === 409) setStale(true)
      return false
    }
    setReport(null)
    setConnection(result.data)
    setNotice(message)
    return true
  }

  const checks = report?.checks ?? {}
  const desk = combined(checks.desk, checks.deskWs)
  const room = combined(checks.meet, checks.meetWs)
  const interviews = connection && connection.meeting.scope !== 'all' ? off('Select Test meetings and interviews to enable this feature.') : room
  const channel = (name: Channel) => ({ channel: name, connection: connection ?? undefined, busy, save })
  const capture = [checks.recording, checks.transcript].find(item => item?.state === 'error') ??
    (checks.recording?.state === checks.transcript?.state ? checks.recording : undefined)
  const services: Partial<Record<Tab, Check | undefined>> = {
    calling: desk, meet: room, speech: checks.speech,
    capture: interviews?.state === 'active' ? capture : interviews,
    server: checks.gateway,
  }
  const retry = () => {
    if (stale) { setConnection(null); setReport(null); setStale(false); setError('') }
    refresh(v => v + 1)
  }
  return <section className="integration-hub" aria-label="AI Integration">
    <div className="ih-toolbar">
      <nav aria-label="Integration sections">
        {tabs.map(([key, title, icon, Classic]) => <button key={key} type="button" aria-pressed={tab === key}
          onClick={() => { select(key); setNotice('') }}>
          <WorkspaceIcon icon={icon}><Classic/></WorkspaceIcon>{title}
          {services[key] && <i className={'ih-' + services[key]?.state} aria-label={services[key]?.state} />}
        </button>)}
      </nav>
      <div className="ih-monitor">
        <span>Selected LLM <strong className="ih-model" title={model}>{model}</strong></span>
        <span>Gateway <Status check={checks.gateway}/></span>
        <span>Direct host <Status check={checks.origin}/></span>
        <span className="ih-time" aria-live="polite">{report
          ? 'Checked ' + new Date(report.checkedAt).toLocaleTimeString() + ' · Every 45s'
          : checking ? 'Checking services…' : 'No current checks'}</span>
        <Button size="small" icon={<ReloadOutlined spin={checking}/>} onClick={retry} disabled={saving || checking}>
          {stale ? 'Reload settings' : 'Refresh'}
        </Button>
      </div>
    </div>
    {healthError && <Alert showIcon type="warning" message={healthError}/>}
    {error && <Alert showIcon type="error" message={error} closable onClose={() => setError('')}/>}
    {notice && <Alert showIcon type="success" message={notice} closable onClose={() => setNotice('')}/>}
    <div hidden={tab !== 'models'}>{children}</div>
    {connection && <>
      {tab === 'calling' && <>
        <DeskSettings connection={connection} busy={busy} save={save}/>
        <section className="ih-panel">
          <h3>FrevDesk relay</h3>
          <CheckRow check={checks.desk} title="Ticket endpoint"/>
          {checks.deskWs && <CheckRow check={checks.deskWs} title="WebSocket"/>}
          <CheckRow check={desk} title="Admin to ESS" info="Controls new ticket and employee calls." {...channel('ess')}/>
          <CheckRow check={desk} title="Admin to admin" info="Controls new direct calls between administrators." {...channel('admin')}/>
          <CheckRow check={desk} title="FrevDesk screen sharing" info="Uses the calling connection. Browser permission is required."/>
        </section>
      </>}
      <div hidden={tab !== 'meet'} className="ih-meet">
        <MeetSettings key={JSON.stringify(connection.meeting)} value={connection.meeting} busy={busy}
          save={async meeting => { await save({ transport: 'frevmeet', meeting }, 'FrevMeet settings saved. Existing rooms keep their routes.') }}/>
        <div className="ih-heading">
          <small>{connection.hasMeetingOverride ? 'Portal override' : 'Server settings'} · Signing secret {connection.credentialsReady ? 'set' : 'missing or invalid'}</small>
          {connection.hasMeetingOverride && <Popconfirm title="Restore server scope and routes?" okText="Restore" onConfirm={() =>
            save({ transport: 'meeting-defaults' }, 'Server defaults restored for FrevMeet.')}>
            <Button size="small" disabled={busy}>Restore server defaults</Button></Popconfirm>}
        </div>
      </div>
      {tab === 'meet' && <section className="ih-panel">
        <h3>Room connectivity</h3>
        <CheckRow check={checks.meet} title="Control API"/>
        {checks.meetWs && <CheckRow check={checks.meetWs} title="WebSocket"/>}
        <CheckRow check={room} title="Test meetings" info="Available for new standalone rooms."/>
        <CheckRow check={interviews} title="Human interviews" info="FrevMeet room connection ready."/>
        <CheckRow check={interviews} title="AI & hybrid interview rooms" info="Controls new rooms. Check the selected LLM and FrevSpeech separately." {...channel('assisted')}/>
        <CheckRow check={interviews} title="Interview guest joining" info="Controls guest requests and join tickets. Hosts still admit guests." {...channel('guests')}/>
        <CheckRow check={room} title="FrevMeet screen sharing" info="Uses the room connection. Browser permission is required."/>
      </section>}
      {tab === 'capture' && <section className="ih-panel">
        <h3>Recording &amp; room transcripts</h3>
        <p>Applies to new interview configurations. Each room still requires opt-in and candidate consent. Existing recordings are preserved.</p>
        <CheckRow title="Room recording" check={interviews?.state === 'active' ? checks.recording : interviews}
          info="Relay capability and writable recording volume checked." {...channel('recording')}/>
        <CheckRow title="Room transcripts" check={interviews?.state === 'active' ? checks.transcript : interviews}
          info="Checked by the relay. Its speech connection is independent of the API voice switch." {...channel('transcript')}/>
        <dl className="fm-connection-details">
          <div><dt>Private storage</dt><dd>{variable(report, 'RecordingDirectory') || 'Not configured'}</dd></div>
          <div><dt>Retention setting</dt><dd>{variable(report, 'RetentionDays') || '—'} days</dd></div>
          <div><dt>Recording limit</dt><dd>{variable(report, 'MaxRecordingBytes') || '—'} bytes</dd></div>
        </dl>
      </section>}
      {tab === 'speech' && <section className="ih-panel">
        <h3>FrevSpeech</h3>
        <p>Voice questions and answer transcription for FrevoPilot. Typed answers remain available when voice is paused.</p>
        <CheckRow title="Interview voice" check={checks.speech} {...channel('speech')}/>
        <dl className="fm-connection-details">
          <div><dt>Service URL</dt><dd>{variable(report, 'SpeechBaseUrl') || 'Not configured'}</dd></div>
          <div><dt>API key</dt><dd>{variable(report, 'SpeechApiKey') || '—'}</dd></div>
          <div><dt>API switch</dt><dd>{variable(report, 'SpeechEnabled') ?? '—'}</dd></div>
        </dl>
        <p>Health checks verify readiness without sending audio. Manage the URL and key in Payroll.API runtime settings.</p>
      </section>}
      {tab === 'server' && report && <>
        <section className="ih-panel">
          <h3>Network paths</h3>
          {checks.gateway?.state === 'error' && checks.origin?.state === 'active' &&
            <Alert type="warning" showIcon message="Direct host responded. Check the public gateway, DNS and reverse proxy."/>}
          <CheckRow check={checks.gateway} title="Public HTTPS gateway"/>
          <CheckRow check={checks.origin} title="Direct relay host"/>
          <CheckRow check={desk} title="FrevDesk via gateway"/>
          <CheckRow check={room} title="FrevMeet via gateway"/>
          <CheckRow check={checks.speech} title="FrevSpeech"/>
        </section>
        <Environment report={report} connection={connection} busy={busy} save={save}/>
      </>}
    </>}
  </section>
}
