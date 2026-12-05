import { useEffect, useState } from 'react'
import { Alert, Button, Checkbox, Col, Drawer, Form, Input, InputNumber, Modal, Row, Select, Space, Tag, Tooltip } from 'antd'
import { useNavigate } from 'react-router-dom'
import DataTable from './DataTable'
import RecruitmentRecordList from './RecruitmentRecordList'
import { getWorkLocations } from '../services/settingsService'
import { attendanceActionsChanged, generateAttendanceToken, getAttendanceDevices, revokeAttendanceToken, saveAttendanceDevice, type AttendanceDevice } from '../services/attendanceIntegrationService'
import type { WorkLocation } from '../types/payroll'

const tokenActive = (device: AttendanceDevice) => device.isActive && device.hasToken && !!device.tokenExpiresAt && new Date(device.tokenExpiresAt + (device.tokenExpiresAt.endsWith('Z') ? '' : 'Z')) > new Date()

type Props = {
  clientId: number; open?: boolean; onClose?: () => void; mode?: 'settings' | 'keys'; createRequested?: boolean; onCreateClosed?: () => void; onSettingsSaved?: (message: string) => void
}

export default function AttendanceDevices(props: Props) {
  return <AttendanceDevicePanel key={`${props.clientId}:${props.mode || 'keys'}:${props.open ?? true}`} {...props} />
}

function AttendanceDevicePanel({ clientId, open = true, onClose = () => {}, mode = 'keys', createRequested, onCreateClosed, onSettingsSaved }: Props) {
  const blank: AttendanceDevice = { deviceId: '', name: '', clientId, workLocationId: 0, isActive: true }
  const navigate = useNavigate()
  const [modal, contextHolder] = Modal.useModal()
  const [devices, setDevices] = useState<AttendanceDevice[]>([])
  const [locations, setLocations] = useState<WorkLocation[]>([])
  const [form, setForm] = useState(blank)
  const [editingDeviceId, setEditingDeviceId] = useState('')
  const [loading, setLoading] = useState(open && clientId > 0)
  const [devicesReady, setDevicesReady] = useState(false)
  const [days, setDays] = useState(90)
  const [selectedDevice, setSelectedDevice] = useState('')
  const [generateOpen, setGenerateOpen] = useState(false)
  const [generated, setGenerated] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = async () => {
    const response = await getAttendanceDevices(clientId)
    if (response.ok) setDevices(response.data)
    setDevicesReady(response.ok)
    setError(response.error)
  }
  useEffect(() => {
    let active = true
    if (open && clientId) {
      void getAttendanceDevices(clientId).then(response => { if (active) { setDevices(response.data); setDevicesReady(response.ok); setError(response.error); setLoading(false) } })
      if (mode === 'settings') void getWorkLocations().then(rows => { if (active) setLocations(rows) })
    }
    return () => { active = false }
  }, [open, clientId, mode])
  const editorOpen = !!editingDeviceId || !!createRequested
  const closeEditor = () => { setEditingDeviceId(''); setForm(blank); setError(''); onCreateClosed?.() }
  const save = async () => {
    if (busy || !devicesReady || !form.deviceId.trim() || !form.name.trim() || !form.workLocationId) return
    if (!editingDeviceId && devices.some(row => row.deviceId.toLowerCase() === form.deviceId.trim().toLowerCase())) {
      setError('A punch machine already uses this device ID. Open its row to edit it.')
      return
    }
    setError('')
    setBusy(true)
    const result = await saveAttendanceDevice({ ...form, clientId, deviceId: form.deviceId.trim(), name: form.name.trim() })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    closeEditor()
    await refresh()
    attendanceActionsChanged()
    onSettingsSaved?.('Punch machine saved.')
  }
  const generate = async (device: AttendanceDevice) => {
    setBusy(true); const result = await generateAttendanceToken(device, days); setBusy(false)
    if (result.ok) { setGenerated(current => ({ ...current, [device.deviceId]: result.data.token })); setGenerateOpen(false); await refresh(); attendanceActionsChanged() } else setError(result.error)
  }
  const requestKey = (device: AttendanceDevice) => device.hasToken ? modal.confirm({ zIndex: 1200, title: 'Replace this API key?', content: 'The previous key for this machine will stop working. Update the machine with the new key.', okText: 'Generate new key', onOk: () => generate(device) }) : void generate(device)
  const revoke = (device: AttendanceDevice) => modal.confirm({ zIndex: 1200, title: 'Revoke this API key?', content: 'This machine will stop sending attendance until a new key is configured.', okText: 'Revoke key', okButtonProps: { danger: true }, onOk: async () => { setBusy(true); const result = await revokeAttendanceToken(device); setBusy(false); if (result.ok) { setGenerated(current => { const next = { ...current }; delete next[device.deviceId]; return next }); await refresh(); attendanceActionsChanged() } else setError(result.error) } })
  const activeDevices = devices.filter(device => device.isActive)
  const locationName = (row: AttendanceDevice) => locations.find(location => location.id === row.workLocationId)?.name || String(row.workLocationId)
  if (mode === 'settings') return <section id="attendance-devices" className="attendance-device-settings">
    {error && !editorOpen && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => void refresh()}>Retry</Button>} />}
    <RecruitmentRecordList rows={devices.map(device => ({ ...device, id: device.deviceId }))}
      title={row => row.name} subtitle={row => row.deviceId} searchPlaceholder="Search machine or work location"
      filters={[{ key: 'location', label: 'Work location', value: locationName }, { key: 'status', label: 'Status', value: row => row.isActive ? 'Active' : 'Disabled' }]}
      hiddenCardColumns={['name', 'deviceId']} exportFileName="attendance-devices" loading={loading}
      emptyText="No punch machines are registered for this client." columns={[
        { key: 'deviceId', label: 'Device ID' }, { key: 'name', label: 'Machine' },
        { key: 'workLocationId', label: 'Work location', value: locationName },
        { key: 'isActive', label: 'Status', value: row => row.isActive ? 'Active' : 'Disabled', render: row => <Tag color={row.isActive ? 'green' : 'default'}>{row.isActive ? 'Active' : 'Disabled'}</Tag> },
      ]} actions={row => <Button size="small" onClick={() => { setForm(row); setError(''); setEditingDeviceId(row.deviceId) }}>Edit</Button>} />
    <Drawer className="settings-master-drawer attendance-device-drawer" title={editingDeviceId ? 'Edit punch machine' : 'Add punch machine'}
      open={editorOpen} width="min(560px, 96vw)" closable={!busy} maskClosable={!busy} onClose={closeEditor} destroyOnClose
      footer={<Space><Button disabled={busy} onClick={closeEditor}>Cancel</Button><Button type="primary" loading={busy} htmlType="submit" form="attendance-device-form" disabled={!devicesReady || !form.deviceId.trim() || !form.name.trim() || !form.workLocationId}>Save machine</Button></Space>}>
      <Form id="attendance-device-form" className="settings-quick-form" layout="vertical" disabled={busy} onFinish={() => void save()}>
        {error && <Alert type="error" showIcon message={error} action={!devicesReady && <Button size="small" onClick={() => void refresh()}>Retry</Button>} />}
        <Row gutter={12}>
          <Col xs={24} md={12}><Form.Item label="Machine / device ID" required><Input aria-label="Machine device ID" required maxLength={100} value={form.deviceId} readOnly={!!editingDeviceId} onChange={event => setForm({ ...form, deviceId: event.target.value })} /></Form.Item></Col>
          <Col xs={24} md={12}><Form.Item label="Device name" required><Input aria-label="Device name" required maxLength={120} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></Form.Item></Col>
        </Row>
        <Form.Item label="Work location" required><Select aria-label="Device work location" value={form.workLocationId || undefined} showSearch optionFilterProp="label" placeholder="Select work location" options={locations.filter(location => Number(location.clientId) === clientId && location.isActive).map(location => ({ value: location.id, label: location.name }))} onChange={value => setForm({ ...form, workLocationId: value })} /></Form.Item>
        <Checkbox checked={form.isActive} onChange={event => setForm({ ...form, isActive: event.target.checked })}>Device active</Checkbox>
      </Form>
    </Drawer>
  </section>
  const content = <>
    {contextHolder}
    {error && <Alert type="error" showIcon message={error} />}
    <p>Generate a key for your punch machine, then copy it from the table. The key authorizes attendance punches for that machine.</p>
    <Space wrap style={{ marginBottom: 12 }}><Button type="primary" loading={busy} disabled={!activeDevices.length} onClick={() => { setError(''); setSelectedDevice(activeDevices[0]?.deviceId || ''); setDays(90); setGenerateOpen(true) }}>Generate API key</Button><Button onClick={() => { onClose(); navigate('/settings/leave-attendance/geo-fencing?clientId=' + clientId + '&section=punch&panel=machines') }}>Manage punch machines</Button></Space>
    {!activeDevices.length && <Alert type="info" showIcon message="Add a punch machine in Geo-Fencing → Punch Settings, then generate its API key here." />}
    {Object.keys(generated).length > 0 && <Alert type="success" showIcon message="API key generated" description="The full key is visible in the table until you close this panel. Copy it for the machine; after closing, only the masked key is shown." />}
    <DataTable rows={devices} getRowId={row => row.deviceId} loading={loading} columns={[
      { key: 'name', label: 'Name' }, { key: 'deviceId', label: 'Machine' },
      { key: 'tokenHint', label: 'API key', value: row => row.tokenHint || (row.hasToken ? 'att_••••••' : 'Not generated'), render: row => <code className="attendance-api-key">{row.hasToken && generated[row.deviceId] || row.tokenHint || (row.hasToken ? 'att_••••••' : 'Not generated')}</code> },
      { key: 'tokenExpiresAt', label: 'Expires', value: row => row.tokenExpiresAt?.slice(0, 10) || '—' },
      { key: 'hasToken', label: 'Status', value: row => tokenActive(row) ? 'Active' : row.hasToken ? 'Expired / disabled' : 'No active key', render: row => <Tag color={tokenActive(row) ? 'green' : 'orange'}>{tokenActive(row) ? 'Active' : row.hasToken ? 'Expired / disabled' : 'No active key'}</Tag> },
    ]} actionsWidth={230} actions={row => <Space wrap>
      <Tooltip title={generated[row.deviceId] ? 'Copy full API key' : 'Full keys are shown once after generation'}><Button size="small" disabled={!generated[row.deviceId] || !row.hasToken} onClick={() => void navigator.clipboard.writeText(generated[row.deviceId]).catch(() => setError('Select and copy the displayed key manually.'))}>Copy</Button></Tooltip>
      <Button size="small" disabled={busy || !row.isActive} onClick={() => requestKey(row)}>{row.hasToken ? 'Replace' : 'Generate'}</Button><Button size="small" danger disabled={busy || !row.hasToken} onClick={() => revoke(row)}>Revoke</Button>
    </Space>} exportFileName="attendance-api-keys" />
    <Modal zIndex={1200} title="Generate attendance API key" open={generateOpen} onCancel={() => setGenerateOpen(false)} onOk={() => { const device = activeDevices.find(row => row.deviceId === selectedDevice); if (device) requestKey(device) }} confirmLoading={busy} okText="Generate key" okButtonProps={{ disabled: !selectedDevice }}>
      {error && <Alert type="error" showIcon message={error} />}
      <Form layout="vertical"><Form.Item label="Punch machine" required><Select aria-label="API key punch machine" value={selectedDevice} options={activeDevices.map(device => ({ value: device.deviceId, label: device.name + ' (' + device.deviceId + ')' }))} onChange={setSelectedDevice} /></Form.Item><Form.Item label="Valid for (days)"><InputNumber aria-label="API key validity" min={1} max={365} precision={0} value={days} onChange={value => setDays(value || 90)} /></Form.Item></Form>
    </Modal>
  </>
  return <Drawer className="attendance-api-keys" zIndex={1100} title="Attendance API keys" open={open} onClose={() => { setGenerated({}); onClose() }} width="min(1040px, 96vw)">{content}</Drawer>
}
