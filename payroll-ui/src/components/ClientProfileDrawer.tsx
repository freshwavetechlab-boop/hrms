import { useEffect, useState } from 'react'
import { EditOutlined, EnvironmentOutlined, IdcardOutlined, MailOutlined, PhoneOutlined, UserOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Drawer, Spin, Tag } from 'antd'
import { getJsonResult } from '../services/apiClient'
import type { SettingsEmployeeReference } from '../services/payrollService'
import type { Client, WorkLocation } from '../types/payroll'
import ClientMasterLogo from './ClientMasterLogo'
import DataTable, { type Column } from './DataTable'
import './ClientProfileDrawer.css'

type Props = {
  client: Client
  onClose: () => void
  onEditClient?: () => void
  onEditLogo?: () => void
  logoBusy?: boolean
}

type LocationRow = { id: number; name: string; area: string; isActive?: boolean; employeeCount?: number }
type Workforce = {
  locations?: WorkLocation[]
  employees?: SettingsEmployeeReference[]
  error: string
  retryable: boolean
}

const counts = new Intl.NumberFormat('en-IN')
const displayCount = (value?: number) => value === undefined ? '—' : counts.format(value)
const locationColumns: Column<LocationRow>[] = [
  { key: 'name', label: 'Work location', width: 270, wrap: true, render: row => <span className="client-profile-location-name">{row.name}{row.isActive === false && <Tag>Inactive</Tag>}</span> },
  { key: 'area', label: 'City / State', width: 205, wrap: true },
  { key: 'employeeCount', label: 'Employees', width: 120, render: row => displayCount(row.employeeCount) },
]

export default function ClientProfileDrawer({ client, onClose, onEditClient, onEditLogo, logoBusy }: Props) {
  const [workforce, setWorkforce] = useState<Workforce>()
  const [attempt, setAttempt] = useState(0)
  const { id: clientId } = client

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, headers: { 'X-Client-Id': String(clientId) }, loader: false, toast: false }
    void Promise.all([
      getJsonResult<SettingsEmployeeReference[] | null>('/api/employees?lookup=true', null, options),
      getJsonResult<WorkLocation[] | null>('/api/work-locations', null, options),
    ]).then(([employeeResult, locationResult]) => {
      if (controller.signal.aborted) return
      const employees = employeeResult.ok && Array.isArray(employeeResult.data)
        ? employeeResult.data.filter(row => row.clientId === clientId) : undefined
      const locations = locationResult.ok && Array.isArray(locationResult.data)
        ? locationResult.data.filter(row => row.clientId === clientId) : undefined
      const error = [
        !employees && (employeeResult.status === 403 ? 'Employee counts are unavailable for your access level.' : 'Unable to load employee counts.'),
        !locations && (locationResult.status === 403 ? 'Work locations are unavailable for your access level.' : 'Unable to load work locations.'),
      ].filter(Boolean).join(' ')
      const retryable = (!employees && employeeResult.status !== 403) || (!locations && locationResult.status !== 403)
      setWorkforce({ employees, locations, error, retryable })
    })
    return () => controller.abort()
  }, [clientId, attempt])

  const employees = workforce?.employees
  const locations = workforce?.locations
  const employeeCounts = new Map<number, number>()
  const locationIds = new Set(locations?.map(row => row.id))
  let activeEmployees = 0
  let withoutLocation = 0
  for (const employee of employees ?? []) {
    if (employee.isActive) activeEmployees++
    if (locationIds.has(employee.workLocationId)) {
      employeeCounts.set(employee.workLocationId, (employeeCounts.get(employee.workLocationId) ?? 0) + 1)
    } else {
      withoutLocation++
    }
  }
  const locationRows: LocationRow[] = (locations ?? []).map(location => ({
    id: location.id,
    name: location.name,
    area: [location.city, location.state].filter(Boolean).join(', '),
    isActive: location.isActive,
    employeeCount: employees ? employeeCounts.get(location.id) ?? 0 : undefined,
  }))
  if (locations && withoutLocation > 0) locationRows.push({ id: 0, name: 'Without a listed work location', area: '', employeeCount: withoutLocation })

  const email = client.email?.trim()
  const phone = client.phone?.trim()
  const phoneDigits = phone?.replace(/\D/g, '')
  const emailHref = email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? `mailto:${encodeURIComponent(email).replace('%40', '@')}` : undefined
  const phoneHref = phoneDigits ? `tel:${phone?.startsWith('+') ? '+' : ''}${phoneDigits}` : undefined

  return <Drawer open className="client-profile-drawer" title="Client profile" width="min(960px, 100vw)" onClose={onClose}
    footer={<Button onClick={onClose}>Close</Button>}>
    <Card className="client-profile-summary" aria-label="Client overview">
      <div className="client-profile-identity">
        <div><h2>{client.name}</h2><div className="client-profile-meta">
          {client.code && <span>{client.code}</span>}
          <Tag color={client.isActive ? 'green' : 'default'}>{client.isActive ? 'Active' : 'Inactive'}</Tag>
        </div></div>
        <ClientMasterLogo client={client} size={88} onEditLogo={onEditLogo} busy={logoBusy} />
      </div>
      <dl className="client-profile-metrics">
        <div><dt>Total employees</dt><dd>{displayCount(employees?.length)}</dd></div>
        <div><dt>Active employees</dt><dd>{displayCount(employees ? activeEmployees : undefined)}</dd></div>
        <div><dt>Total work locations</dt><dd>{displayCount(locations?.length)}</dd></div>
      </dl>
    </Card>

    <Card size="small" title={<h3><IdcardOutlined aria-hidden /> Contact details</h3>}
      extra={onEditClient && <Button icon={<EditOutlined />} size="small" onClick={onEditClient}>Edit details</Button>}>
      <dl className="client-profile-contacts">
        <div><dt><UserOutlined aria-hidden /> Contact person</dt><dd>{client.contactPerson?.trim() || '—'}</dd></div>
        <div><dt><MailOutlined aria-hidden /> Email</dt><dd>{emailHref ? <a href={emailHref}>{email}</a> : email || '—'}</dd></div>
        <div><dt><PhoneOutlined aria-hidden /> Phone</dt><dd>{phoneHref ? <a href={phoneHref}>{phone}</a> : phone || '—'}</dd></div>
        <div><dt><EnvironmentOutlined aria-hidden /> Address</dt><dd>{client.address?.trim() || '—'}</dd></div>
      </dl>
    </Card>

    <Card size="small" title={<h3><EnvironmentOutlined aria-hidden /> Employees by work location</h3>}>
      {!workforce && <Spin aria-label="Loading client workforce" />}
      {workforce?.error && <Alert showIcon type="warning" message={workforce.error}
        action={workforce.retryable && <Button size="small" onClick={() => { setWorkforce(undefined); setAttempt(value => value + 1) }}>Retry</Button>} />}
      {locations && <DataTable rows={locationRows} columns={locationColumns} pageSizeOptions={[10, 25, 50]} hideExport
        emptyText="No work locations are configured for this client." rowLabel="location rows" />}
    </Card>
  </Drawer>
}
