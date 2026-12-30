import { Button, Popconfirm } from 'antd'
import { DownloadOutlined, SwapOutlined } from '@ant-design/icons'
import type { Channel, Connection, SaveSettings } from './FrevMeetSettings'

import { variable, type Check, type Report } from '../services/integrationHealth'
const labels = { active: 'Active', off: 'Inactive', error: 'Unavailable', unknown: 'Unverified' }
export function Status({ check }: { check?: Check }) {
  const state = check?.state ?? 'unknown'
  return <span className={'ih-status ih-' + state} title={check?.detail}>{labels[state]}</span>
}

export function CheckRow({ title, check, info, channel, connection, busy, save }: {
  title: string; check?: Check; info?: string; channel?: Channel
  connection?: Connection; busy?: boolean; save?: SaveSettings
}) {
  const paused = channel && connection?.paused[channel]
  const verb = paused ? 'Resume' : 'Pause'
  const displayed: Check | undefined = paused ? { state: 'off', detail: 'Paused in AI Integration.' } : check
  return <div className="ih-row">
    <div><strong>{title}</strong>
      <p>{paused || displayed?.state !== 'active' ? displayed?.detail ?? 'Waiting for a health check.' : info ?? displayed.detail}</p></div>
    <Status check={displayed}/>
    {channel && connection && save && <Popconfirm title={verb + ' ' + title + '?'}
      description={paused ? 'Server settings still apply to all clients.' : 'Applies to all clients. ' + (info ?? 'Voice questions and answer transcription will stop.')}
      okText={verb} cancelText="Cancel" disabled={busy} onConfirm={() => save({
        transport: 'pauses', paused: { ...connection.paused, [channel]: !paused },
      }, title + (paused ? ' resumed.' : ' paused.'))}>
      <Button disabled={busy} size="small" aria-label={verb + ' ' + title}>{verb}</Button>
    </Popconfirm>}
  </div>
}

function template(report: Report, connection: Connection) {
  const lines = ['# Payroll.API migration checklist. Review endpoints and restore secrets privately.',
    '# Server values only. Portal overrides and provider settings travel with the database.',
    '# FrevMeet scope: ' + connection.meeting.scope,
    '# Paused: ' + (Object.keys(connection.paused).filter(k => connection.paused[k as Channel]).join(', ') || 'none')]
  for (const row of report.variables) {
    if (row.secret || !row.value || row.value === 'Check configuration' || /[\r\n$#\s"'\x60\\]/.test(row.value)) {
      lines.push('# ' + row.name + '=' + (row.secret ? '<supply privately>' : '<review>'))
    } else lines.push(row.name + '=' + row.value)
  }
  const link = document.createElement('a')
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain' })
  link.href = URL.createObjectURL(blob)
  link.download = 'frevone-api.env.example'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function Environment({ report, connection, save, busy }: {
  report: Report; connection: Connection; save: SaveSettings; busy: boolean
}) {
  const gateway = variable(report, 'DevSetuTicketOrigin')
  const canMove = (connection.hasConnectionOverride || connection.hasMeetingOverride) && gateway?.startsWith('https://')
  return <>
    <section className="ih-panel ih-move">
      <div className="ih-heading"><h3>Move services to a new server</h3>
        <Button icon={<DownloadOutlined/>} onClick={() => template(report, connection)}>Download ENV template</Button></div>
      <ol>
        <li>Install the relay and speech services. Preserve the database, encryption key and private recording volume.</li>
        <li>After calls and rooms finish, update the trusted gateway, speech URL and keys in Coolify. Redeploy Payroll.API and any workers.</li>
        <li>For room transcripts, set <code style={{display: 'inline'}}>FREVMEET_SPEECH_BASE_URL</code> on the new FrevMeet service from the migration kit. The API speech setting only controls interview voice.</li>
        <li>Verify service health. Update custom routes in their tabs or align both portal overrides to the standard paths below. Check local LLM endpoints in AI model pool.</li>
      </ol>
      <div className="ih-heading"><div><strong>Trusted gateway</strong><p>{gateway || 'Not set'}</p></div>
        <Popconfirm title="Replace saved relay paths?" description="Both overrides will use the standard routes on the current trusted gateway. Custom paths will be replaced. Scope, pauses and keys stay unchanged."
          onConfirm={() => save({ transport: 'gateway-defaults' }, 'Relay paths aligned to the trusted gateway.')} okText="Apply paths">
          <Button icon={<SwapOutlined/>} disabled={busy || !canMove}>Align saved routes</Button>
        </Popconfirm></div>
      <code>/devsetu/v1/frevmeet/ws · /devsetu/v1/frevmeet/control</code>
      <code>/devsetu/v1/voice-relay/ws · /devsetu/v1/voice-relay/ticket</code>
    </section>
    <section className="ih-panel">
      <h3>Payroll.API runtime variables</h3>
      <p>Read-only values loaded by this API instance. Portal settings can override these defaults. Secret values are never displayed or included in the template.</p>
      <p>Optional RelayHealthUrl checks a separate HTTPS origin directly. Without it, an outage behind the public gateway can’t be isolated.</p>
      <div className="ih-vars">
        {report.variables.map(row => <div key={row.name}>
          <code>{row.name}</code><span>{row.secret ? '••••  ' + row.value : row.value || 'Not set'}</span>
          <small>{row.source}</small>
        </div>)}
      </div>
    </section>
  </>
}
