import { Alert, Card, Descriptions, Space, Typography } from 'antd'
import EmployeeAttachmentPanel from '../components/EmployeeAttachmentPanel'
import { AccountProfilePhoto } from '../components/EmployeeProfilePhoto'
import type { AuthUser } from '../types/payroll'
import { isUnrestrictedClientAdmin } from '../utils/clientAccess'

export default function MyProfilePage({ user }: { user: AuthUser }) {
  const standaloneAdmin = !user.employeeId && isUnrestrictedClientAdmin(user)

  return <section style={{ display: 'grid', gap: 16 }}>
    <Card>
      <Space align="start" size={16} wrap>
        <AccountProfilePhoto user={user} size={64} />
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>{user.displayName}</Typography.Title>
          <Typography.Text type="secondary">{user.email}</Typography.Text>
        </div>
      </Space>
      <Descriptions bordered column={{ xs: 1, sm: 2 }} size="small" style={{ marginTop: 20 }}>
        <Descriptions.Item label="Role">{user.roles.join(', ') || 'Employee'}</Descriptions.Item>
        <Descriptions.Item label="Mobile">{user.mobile || '-'}</Descriptions.Item>
        <Descriptions.Item label="Client ID">{user.clientId || '-'}</Descriptions.Item>
        <Descriptions.Item label="Employee ID">{user.employeeId || '-'}</Descriptions.Item>
      </Descriptions>
    </Card>

    {user.clientId && user.employeeId
      ? <EmployeeAttachmentPanel clientId={user.clientId} employeeId={user.employeeId} selfService />
      : !standaloneAdmin && <Alert
          type="warning"
          showIcon
          message="Employee profile is not linked"
          description="Ask HR to link this login with an active employee and client before using employee documents."
        />}
  </section>
}
