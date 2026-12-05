import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Collapse } from 'antd'
import DataTable from './DataTable'
import { useAuthSession } from './AuthGate'
import { getAttendanceGaps, type AttendanceConfigurationGap } from '../services/attendanceIntegrationService'

export default function AttendanceConfigurationGaps({ clientId }: { clientId: number }) {
  const [rows, setRows] = useState<AttendanceConfigurationGap[]>([])
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const session = useAuthSession()
  const permissionKey = session?.user.permissions.join('|') ?? ''
  useEffect(() => {
    let active = true
    let attempt = 0
    const permissions = new Set(permissionKey.split('|'))
    const load = async () => {
      const current = ++attempt
      const result = await getAttendanceGaps(clientId)
      if (active && current === attempt) {
        setRows(result.data.filter(row => row.requiredPermissions?.some(permission => permissions.has(permission))))
        setError(result.error)
      }
    }
    void load()
    window.addEventListener('hrms:actions-changed', load)
    return () => { active = false; window.removeEventListener('hrms:actions-changed', load) }
  }, [clientId, permissionKey])
  if (error) return <Alert type="warning" showIcon message="Unable to check related setup" description={error} />
  if (!rows.length) return null
  return <Collapse size="small"><Collapse.Panel key="related-setup" header={`Additional attendance setup (${rows.length})`}>
    <DataTable rows={rows} getRowId={row => row.key}
      columns={[{ key: 'title', label: 'Setting' }, { key: 'detail', label: 'When it’s needed' }]}
      actions={row => <Button size="small" onClick={() => navigate(row.route)}>Configure</Button>}
      exportFileName="attendance-setup-checks" />
  </Collapse.Panel></Collapse>
}
