import { EnvironmentOutlined, MobileOutlined, PlusOutlined, ReloadOutlined, SettingOutlined } from '@ant-design/icons'
import { Alert, Button, Segmented, Space, Tabs } from 'antd'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { type RecruitmentView, useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { getAttendanceAppDevices, type AttendanceAppDevice } from '../services/attendanceIntegrationService'
import { isUnrestrictedClientAdmin } from '../utils/clientAccess'
import AttendanceDevices from './AttendanceDevices'
import { useAuthSession } from './AuthGate'
import GeoFenceManager, { type GeoFenceManagerProps } from './GeoFenceManager'
import { PageHeaderPortal } from './layout/AppPageHeader'
import RecruitmentRecordList from './RecruitmentRecordList'
import './GeoFencePunchWorkspace.css'

type WorkspaceTab = 'geofencing' | 'punch'
type PunchTab = 'machines' | 'app'
type Props = Omit<GeoFenceManagerProps, 'onAddPunchMachine'> & {
  initialTab?: WorkspaceTab
  view?: RecruitmentView
  onViewChange?: (view: RecruitmentView) => void
}

export default function GeoFencePunchWorkspace({ initialTab = 'geofencing', view, onViewChange, ...scope }: Props) {
  const [params, setParams] = useSearchParams()
  const session = useAuthSession()
  const user = session?.originalUser
  const canManagePunch = !!session?.user.permissions.some(permission => permission === 'settings.manage' || permission === 'client.settings.manage')
  const tab = canManagePunch && params.get('section') !== 'geofencing' && (params.get('section') === 'punch' || initialTab === 'punch') ? 'punch' : 'geofencing'
  const [preferredPunchTab, setPreferredPunchTab] = useSessionPreference<PunchTab>(`attendance.punch.settings:${user?.id}:${scope.clientId}`, 'machines')
  const panel = params.get('panel')
  const punchTab = params.get('devices') === '1' || panel === 'machines' ? 'machines' : panel === 'app' ? 'app' : preferredPunchTab
  const [createRequested, setCreateRequested] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  const onCreateClosed = useCallback(() => setCreateRequested(false), [])
  const canConfigureAdapters = isUnrestrictedClientAdmin(user) && user?.permissions.includes('settings.manage')

  const changeTab = (next: WorkspaceTab, nextPunchTab?: PunchTab) => {
    const query = new URLSearchParams(params)
    query.set('section', next)
    query.delete('devices')
    if (query.has('clientId')) query.set('clientId', String(scope.clientId))
    if (nextPunchTab) {
      query.set('panel', nextPunchTab)
      setPreferredPunchTab(nextPunchTab)
    }
    setParams(query, { replace: true })
  }
  const addMachine = () => {
    setCreateRequested(true)
    if (tab !== 'punch' || punchTab !== 'machines') changeTab('punch', 'machines')
  }
  const punchSettings = <Tabs className="geo-punch-subtabs" size="small" activeKey={punchTab} onChange={key => changeTab('punch', key === 'app' ? 'app' : 'machines')} items={[
    { key: 'machines', label: 'Punch machines', children: punchTab === 'machines' && <>
      <PageHeaderPortal slot="attendance-settings-page-controls"><Space wrap>
        <Button icon={<PlusOutlined />} type="primary" onClick={addMachine}>Add punch machine</Button>
        <Button onClick={() => setKeysOpen(true)}>API keys</Button>
        {canConfigureAdapters && <Link className="ant-btn ant-btn-default" to={`/security/apps/attendance-api-integrator?clientId=${scope.clientId}`}>Configure adapter</Link>}
      </Space></PageHeaderPortal>
      <AttendanceDevices clientId={scope.clientId} mode="settings" createRequested={createRequested} onCreateClosed={onCreateClosed} onSettingsSaved={scope.onMessage} />
      {keysOpen && <AttendanceDevices clientId={scope.clientId} open={keysOpen} onClose={() => setKeysOpen(false)} />}
    </> },
    { key: 'app', label: <><MobileOutlined /> ESS App</>, children: punchTab === 'app' && <AppPunchDevices key={scope.clientId} clientId={scope.clientId} /> },
  ]} />

  return <section className="geo-punch-workspace">
    {!scope.linkedEmployeeId && view && onViewChange && <PageHeaderPortal slot="attendance-settings-view-controls">
      <Segmented aria-label="Record view" value={view} options={[{ label: 'Card view', value: 'Cards' }, { label: 'Table view', value: 'Table' }]}
        onChange={value => onViewChange(value === 'Cards' ? 'Cards' : 'Table')} />
    </PageHeaderPortal>}
    <Tabs className="geo-punch-tabs" activeKey={tab} onChange={key => changeTab(key === 'punch' ? 'punch' : 'geofencing')} items={[
      { key: 'geofencing', label: <><EnvironmentOutlined /> Geo-Fencing</>, children: tab === 'geofencing' && <GeoFenceManager {...scope} onAddPunchMachine={canManagePunch ? addMachine : undefined} /> },
      ...(canManagePunch ? [{ key: 'punch', label: <><SettingOutlined /> Punch Settings</>, children: tab === 'punch' && punchSettings }] : []),
    ]} />
  </section>
}

const ist = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: 'Asia/Kolkata' })
function dateLabel(value?: string | null) {
  if (!value) return '—'
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`)
  return Number.isNaN(date.getTime()) ? '—' : `${ist.format(date)} IST`
}

function coordinates(row: AttendanceAppDevice) {
  return row.latitude != null && row.longitude != null ? `${row.latitude.toFixed(6)}, ${row.longitude.toFixed(6)}` : '—'
}

function AppPunchDevices({ clientId }: { clientId: number }) {
  const [rows, setRows] = useState<AttendanceAppDevice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void getAttendanceAppDevices(clientId, controller.signal).then(response => {
      if (controller.signal.aborted) return
      if (response.ok) setRows(response.data)
      setError(response.ok ? '' : response.error || 'Unable to load saved ESS punches.')
      setLoading(false)
    })
    return () => controller.abort()
  }, [clientId, refresh])

  const refreshList = () => {
    setLoading(true)
    setError('')
    setRefresh(current => current + 1)
  }

  return <section className="app-punch-devices">
    <PageHeaderPortal slot="attendance-settings-page-controls"><Button icon={<ReloadOutlined />} loading={loading} onClick={refreshList}>Refresh</Button></PageHeaderPortal>
    <Alert showIcon type={error ? 'error' : 'info'} message={error || 'Location and time come from the latest saved ESS attendance punch on each device.'} />
    <RecruitmentRecordList rows={rows} title={row => row.deviceName} subtitle={row => row.employeeName} exportFileName="ess-attendance-devices"
      filters={[{ key: 'location', label: 'Work location', value: row => row.workLocation || '—' }]}
      hiddenCardColumns={['deviceName', 'employeeName']} cardSummaryColumns={['workLocation', 'coordinates', 'locationCapturedAt']}
      searchPlaceholder="Search device, employee or work location" emptyText="No saved ESS device punches for this client." loading={loading}
      columns={[
        { key: 'deviceName', label: 'Device' }, { key: 'employeeName', label: 'Employee' },
        { key: 'workLocation', label: 'Work location', value: row => row.workLocation || '—' },
        { key: 'coordinates', label: 'Last punch GPS', value: coordinates, render: row => <span className="app-punch-coordinate">
          {coordinates(row)}{row.accuracyMeters != null && <small>Accuracy ±{Math.round(row.accuracyMeters)} m</small>}
        </span> },
        { key: 'locationCapturedAt', label: 'Last punch', value: row => dateLabel(row.locationCapturedAt) },
      ]} />
  </section>
}
