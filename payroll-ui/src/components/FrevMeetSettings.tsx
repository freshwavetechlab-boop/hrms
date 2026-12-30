import { useState } from 'react'
import { DeleteOutlined, EditOutlined, PlusOutlined, VideoCameraOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Form, Input, Modal, Tag } from 'antd'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import './FrevMeetSettings.css'
import './FrevMeet.css'

const relayName = 'devsetu-websocket'
const relayLabel = 'DevSetu WebSocket Relay'
export type Channel = 'ess' | 'admin' | 'guests' | 'speech' | 'recording' | 'transcript' | 'assisted'
export type Meeting = { scope: 'off' | 'test' | 'all'; webSocketUrl: string; controlUrl: string }
export type Connection = {
  meeting: Meeting
  hasConnectionOverride: boolean
  hasMeetingOverride: boolean
  callingConfigured: boolean
  paused: Record<Channel, boolean>
  relayWebSocketUrl: string; ticketEndpoint: string
  version: string; credentialsReady: boolean; savedCredentials: boolean
}
export type SaveSettings = (body: Record<string, unknown> | null, message: string) => Promise<boolean>
type Fields = { webSocketUrl: string; ticketEndpoint: string }

export function DeskSettings({ connection, busy, save }: { connection: Connection; busy: boolean; save: SaveSettings }) {
  const [dialog, open] = useState<'edit' | 'remove' | null>(null)
  const [error, setError] = useState('')
  const saved = connection.hasConnectionOverride
  const action = saved ? 'Edit connection' : 'Add connection'
  async function change(fields?: Fields) {
    const ok = await save(fields ? { ...fields, transport: relayName } : null,
      fields ? 'FrevDesk connection saved.' : 'FrevDesk override removed.')
    if (ok) open(null)
    else setError('Could not save. Verify the trusted gateway and check for changes by another administrator.')
  }
  return <section className="fm-connection-settings" aria-label="Calling connection">
    <Card>
        <div className="fm-connection-summary">
          <span className="fm-connection-symbol"><WorkspaceIcon icon="support"><VideoCameraOutlined /></WorkspaceIcon></span>
          <div>
            <h2>FrevDesk calling</h2>
            <p>These settings apply to all clients. Change endpoints between calls.</p>
          </div>
          <Tag>{saved ? 'Portal override' : 'Server settings'}</Tag>
          <Button type="primary" icon={saved ? <EditOutlined /> : <PlusOutlined />} disabled={busy} onClick={() => { setError(''); open('edit') }}>{action}</Button>
        </div>
        <dl className="fm-connection-details">
          <div><dt>Transport</dt><dd>{relayLabel}</dd></div>
          <div><dt>WebSocket URL</dt><dd>{connection.relayWebSocketUrl}</dd></div>
          <div><dt>Ticket endpoint</dt><dd>{connection.ticketEndpoint}</dd></div>
          <div><dt>Shared signing secret</dt><dd><Tag color={connection.credentialsReady ? 'green' : 'orange'}>
            {connection.credentialsReady ? 'Configured' : 'Missing or invalid'}
          </Tag>{connection.savedCredentials ? 'Encrypted in portal' : 'From server settings'}</dd></div>
        </dl>
        <div className="fm-connection-footer">
          <p>{saved ? 'Remove this override to use the server settings again.' : 'Add a connection to override the server URLs without restarting the app.'}</p>
          {saved && <Button danger icon={<DeleteOutlined />} onClick={() => { setError(''); open('remove') }} disabled={busy}>Remove override</Button>}
        </div>
    </Card>
    {dialog && <Modal open title={dialog === 'remove' ? 'Remove calling override?' : action}
      maskClosable={false} closable={!busy} keyboard={!busy} cancelButtonProps={{ disabled: busy }}
      onCancel={() => open(null)} confirmLoading={busy}
      okText={dialog === 'remove' ? 'Remove override' : 'Save connection'}
      okButtonProps={dialog === 'remove' ? { danger: true } : { htmlType: 'submit', form: 'fm-desk-endpoints' }}
      onOk={dialog === 'remove' ? () => void change() : undefined}>
      {dialog === 'remove' ? <p>This removes the FrevDesk endpoints. New calls require a server configuration. FrevMeet settings and the signing secret are preserved.</p>
        : <>
          <Form<Fields> id="fm-desk-endpoints" layout="vertical" autoComplete="off"
            initialValues={{ webSocketUrl: connection.relayWebSocketUrl, ticketEndpoint: connection.ticketEndpoint }} onFinish={change}>
          <p>Both FrevDesk portals require HTTPS. The API signs single-use tickets.</p>
          <Form.Item name="webSocketUrl" label="WebSocket URL" rules={[{ required: true, whitespace: true, message: 'Enter the WebSocket URL.' }]}>
            <Input placeholder="wss://…" maxLength={2048} />
          </Form.Item>
          <Form.Item name="ticketEndpoint" label="Ticket Endpoint" extra="Each participant gets a new single-use ticket when connecting."
            rules={[{ required: true, whitespace: true, message: 'Enter the ticket endpoint.' }]}>
            <Input placeholder="https://…" maxLength={2048} />
          </Form.Item>
        </Form></>}
      {error && <Alert type="error" showIcon message={error} />}
    </Modal>}
  </section>
}

export function MeetSettings({ value, busy, save }: { value: Meeting; busy: boolean; save: (next: Meeting) => Promise<void> }) {
  const [next, setNext] = useState(value)
  return <form className="fm-settings" onSubmit={e => { e.preventDefault(); void save(next) }}>
    <div className="fm-setting-head"><div><h2><WorkspaceIcon icon="calendar"/> FrevMeet</h2>
      <p>Choose the relay for new rooms. Existing rooms keep their saved routes.</p></div>
      <button className="fm-primary" disabled={busy || JSON.stringify(next) === JSON.stringify(value)}>Save FrevMeet</button></div>
    <div className="fm-fields">
      <label>Use FrevMeet relay for<select value={next.scope} disabled={busy} onChange={e => setNext({ ...next, scope: e.target.value as Meeting['scope'] })}>
        <option value="off">Off · new rooms disabled</option><option value="test">Test meetings only</option>
        <option value="all">Test meetings and all interviews</option>
      </select></label>
      <label>WebSocket URL<input type="url" required={next.scope !== 'off'} maxLength={2048} value={next.webSocketUrl} disabled={busy} onChange={e => setNext({ ...next, webSocketUrl: e.target.value })}/></label>
      <label>Control API URL<input type="url" required={next.scope !== 'off'} maxLength={2048} value={next.controlUrl} disabled={busy} onChange={e => setNext({ ...next, controlUrl: e.target.value })}/></label>
    </div>
    <small>Recording and room transcripts are optional. FrevMeet checks relay support before saving a room with either option enabled.</small>
  </form>
}
