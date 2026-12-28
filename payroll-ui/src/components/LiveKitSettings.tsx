import { useEffect, useState } from 'react'
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined, VideoCameraOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Form, Input, Modal, Radio, Space, Tag } from 'antd'
import { deleteJson, getJsonResult, postJson, putJson } from '../services/apiClient'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { PageHeaderPortal } from './layout/AppPageHeader'
import './LiveKitSettings.css'
import './FrevMeet.css'

const relayName = 'devsetu-websocket'
const relayLabel = 'DevSetu WebSocket Relay'
type Transport = 'LiveKit' | typeof relayName
type Meeting = { scope: 'off' | 'test' | 'all'; webSocketUrl: string; controlUrl: string }
type Connection = {
  meeting?: Meeting
  hasConnectionOverride?: boolean
  transport: Transport; webSocketUrl: string; apiUrl: string; relayWebSocketUrl: string; ticketEndpoint: string
  version: string; credentialsReady: boolean; savedCredentials: boolean
}
type Fields = { webSocketUrl: string; apiUrl?: string; ticketEndpoint?: string; apiKey?: string; apiSecret?: string }
const path = '/api/integrations/livekit'
const options = { loader: false, toast: false }

export default function LiveKitSettings() {
  const [connection, setConnection] = useState<Connection | null>(null)
  const [dialog, setDialog] = useState<'edit' | 'remove' | null>(null)
  const [transport, setTransport] = useState<Transport>('LiveKit')
  const relay = transport === relayName
  const usingRelay = connection?.transport === relayName
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const saved = connection?.hasConnectionOverride ?? !!connection?.version
  const action = saved ? 'Edit connection' : 'Add connection'

  const [refreshId, setRefreshId] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void getJsonResult<Connection | null>(path, null, { ...options, signal }).then(result => {
      if (signal.aborted) return
      setConnection(result.data)
      setError(result.data ? '' : result.error || 'Could not load FrevMeet settings.')
      setBusy(false)
    })
    return () => controller.abort()
  }, [refreshId])

  async function change(fields?: Fields) {
    if (!connection || busy) return
    setBusy(true)
    setError('')
    const version = connection.version
    const save = version ? putJson : postJson
    const result = fields
      ? await save(path, { ...fields, version, transport }, null as Connection | null, options)
      : await deleteJson<Connection | null>(path + '?version=' + encodeURIComponent(version), null, options)
    setBusy(false)
    if (!result.ok || !result.data) {
      setError(result.error || 'Could not update FrevMeet settings. Refresh and try again.')
      return
    }
    setConnection(result.data)
    setDialog(null)
    setNotice(fields ? (relay ? relayLabel : 'Standard media') + ' connection saved.' : 'Server settings restored.')
  }

  async function changeMeet(meeting: Meeting) {
    if (!connection || busy) return
    setBusy(true); setError(''); setNotice('')
    const save = connection.version ? putJson : postJson
    const result = await save(path, { transport: 'frevmeet', webSocketUrl: '', version: connection.version, meeting },
      null as Connection | null, options)
    setBusy(false)
    if (!result.ok || !result.data?.meeting) return setError(result.error || 'FrevMeet could not be saved. Check the API version.')
    setConnection(result.data)
    setNotice('FrevMeet settings saved. Active rooms keep their connection.')
  }

  function open(next: typeof dialog) {
    setTransport(connection?.transport ?? 'LiveKit')
    setError('')
    setNotice('')
    setDialog(next)
  }

  return <section className="livekit-settings" aria-label="Calling connection">
    <PageHeaderPortal slot="livekit-page-controls">
      <Space wrap>
        <Button icon={<ReloadOutlined />} loading={busy && !dialog} onClick={() => {
          setBusy(true)
          setNotice('')
          setRefreshId(id => id + 1)
        }}>Refresh</Button>
        <Button type="primary" icon={saved ? <EditOutlined /> : <PlusOutlined />} disabled={!connection || busy} onClick={() => open('edit')}>{action}</Button>
      </Space>
    </PageHeaderPortal>
    {!dialog && error && <Alert type="error" showIcon message={error} />}
    {notice && <Alert type="success" showIcon message={notice} />}
    {connection?.meeting && <MeetSettings key={connection.version} value={connection.meeting} busy={busy} save={changeMeet}/>}
    {(connection || busy) && <Card loading={!connection}>
      {connection && <>
        <div className="livekit-summary">
          <span className="livekit-symbol"><WorkspaceIcon icon="support"><VideoCameraOutlined /></WorkspaceIcon></span>
          <div>
            <h2>FrevDesk calling</h2>
            <p>{usingRelay ? 'FrevDesk voice, camera and screen sharing use the DevSetu relay.' : 'FrevDesk calls use the standard media server.'}</p>
          </div>
          <Tag color={saved ? 'blue' : 'default'}>{saved ? 'Portal override' : 'Server configuration'}</Tag>
        </div>
        <dl className="livekit-details">
          <div><dt>Transport</dt><dd>{usingRelay ? relayLabel : 'Standard media'}</dd></div>
          <div><dt>WebSocket URL</dt><dd>{(usingRelay ? connection.relayWebSocketUrl : connection.webSocketUrl) || 'Not configured'}</dd></div>
          <div><dt>{usingRelay ? 'Ticket Endpoint' : 'Room API URL'}</dt><dd>{(usingRelay ? connection.ticketEndpoint : connection.apiUrl) || 'Not configured'}</dd></div>
          {!usingRelay && <div><dt>API key and secret</dt><dd><Tag color={connection.credentialsReady ? 'green' : 'orange'}>
            {connection.credentialsReady ? 'Configured' : 'Missing or invalid'}
          </Tag>{connection.savedCredentials ? 'Encrypted in portal' : 'From server settings'}</dd></div>}
        </dl>
        <div className="livekit-footer">
          <p>{saved ? 'Remove this override to use the server settings again.' : 'Add a connection to override the server URLs without restarting the app.'}</p>
          {saved && <Button danger icon={<DeleteOutlined />} onClick={() => open('remove')} disabled={busy}>Remove override</Button>}
        </div>
      </>}
    </Card>}
    {connection && dialog && <Modal open title={dialog === 'remove' ? 'Remove calling override?' : action}
      maskClosable={false} closable={!busy} keyboard={!busy} cancelButtonProps={{ disabled: busy }}
      onCancel={() => open(null)} confirmLoading={busy}
      okText={dialog === 'remove' ? 'Remove override' : 'Save connection'}
      okButtonProps={dialog === 'remove' ? { danger: true } : { htmlType: 'submit', form: 'livekit-connection' }}
      onOk={dialog === 'remove' ? () => void change() : undefined}>
      {dialog === 'remove' ? <p>This removes all saved FrevDesk and FrevMeet overrides, including saved signing credentials. Calls may fail if server settings are incomplete. Only proceed between meetings.</p>
        : <>
          <Space direction="vertical" size={6}>
            <strong>Transport</strong>
            <Radio.Group aria-label="Transport" disabled={busy} value={transport} onChange={event => { setError(''); setTransport(event.target.value) }}>
              <Radio value="LiveKit">Standard media</Radio>
              <Radio value={relayName}>{relayLabel}</Radio>
            </Radio.Group>
          </Space>
          <Form<Fields> key={transport} id="livekit-connection" layout="vertical" autoComplete="off"
          initialValues={relay ? { webSocketUrl: connection.relayWebSocketUrl, ticketEndpoint: connection.ticketEndpoint }
            : { webSocketUrl: connection.webSocketUrl, apiUrl: connection.apiUrl }} onFinish={change}>
          <p>{relay ? 'Both FrevDesk portals require HTTPS. The server uses your existing signing secret to request room tickets.' : 'Applies to all clients. Change servers between calls and interviews.'}</p>
          <Form.Item name="webSocketUrl" label="WebSocket URL" rules={[{ required: true, whitespace: true, message: 'Enter the WebSocket URL.' }]}>
            <Input placeholder="wss://…" maxLength={2048} />
          </Form.Item>
          {relay ? <Form.Item name="ticketEndpoint" label="Ticket Endpoint" extra="Each participant gets a new single-use ticket when connecting."
            rules={[{ required: true, whitespace: true, message: 'Enter the ticket endpoint.' }]}>
            <Input placeholder="https://…" maxLength={2048} />
          </Form.Item> : <>
          <Form.Item name="apiUrl" label="Room API URL" extra="Include the deployment path. The app adds /twirp automatically."
            rules={[{ required: true, whitespace: true, message: 'Enter the Room API URL.' }]}>
            <Input placeholder="https://…" maxLength={2048} />
          </Form.Item>
          <p>{connection.credentialsReady ? 'Leave both fields blank to keep the current key and secret.' : 'Enter the API key and secret for this server.'}</p>
          <Form.Item name="apiKey" label="API key" rules={[{ required: !connection.credentialsReady, message: 'Enter the API key.' }]}>
            <Input.Password autoComplete="new-password" maxLength={256} />
          </Form.Item>
          <Form.Item name="apiSecret" label="API secret" rules={[{ required: !connection.credentialsReady, message: 'Enter the API secret.' }, { min: 32, message: 'Use at least 32 characters.' }]}>
            <Input.Password autoComplete="new-password" maxLength={4096} />
          </Form.Item>
          </>}
        </Form></>}
      {error && <Alert type="error" showIcon message={error} />}
    </Modal>}
  </section>
}

function MeetSettings({ value, busy, save }: { value: Meeting; busy: boolean; save: (next: Meeting) => Promise<void> }) {
  const [next, setNext] = useState(value)
  return <form className="fm-settings" onSubmit={e => { e.preventDefault(); void save(next) }}>
    <div className="fm-setting-head"><div><h2><WorkspaceIcon icon="calendar"/> FrevMeet</h2>
      <p>Choose which new rooms use the Server20 relay. FrevDesk calls keep their own connection.</p></div>
      <button className="fm-primary" disabled={busy || JSON.stringify(next) === JSON.stringify(value)}>Save FrevMeet</button></div>
    <div className="fm-fields">
      <label>Use FrevMeet relay for<select value={next.scope} disabled={busy} onChange={e => setNext({ ...next, scope: e.target.value as Meeting['scope'] })}>
        <option value="off">Off · standard media</option><option value="test">Test meetings only</option>
        <option value="all">Test meetings and interviews (Human, AI, Hybrid)</option>
      </select></label>
      <label>WebSocket URL<input type="url" required maxLength={2048} value={next.webSocketUrl} disabled={busy} onChange={e => setNext({ ...next, webSocketUrl: e.target.value })}/></label>
      <label>Control API URL<input type="url" required maxLength={2048} value={next.controlUrl} disabled={busy} onChange={e => setNext({ ...next, controlUrl: e.target.value })}/></label>
    </div>
    <small>AI and Hybrid use FrevMeet with recording off. Private speech needs separate API configuration. Recorded sessions and Human interviews with transcription use standard media.</small>
  </form>
}
