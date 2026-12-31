import { useRef, useState } from 'react'
import { Alert, Modal, Space, Typography } from 'antd'
import { EyeInvisibleOutlined } from '@ant-design/icons'
import { closeRecruitmentJobPosting } from '../services/recruitmentOrchestrationService'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { RecruitmentJobPosting } from '../types/recruitmentOrchestration'
import { useToast } from './ToastProvider'

type Props = {
  posting: RecruitmentJobPosting
  className?: string
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
  onUnpublished: (posting: RecruitmentJobPosting) => void
}

export default function RecruitmentUnpublishDialog({ posting, className, busy, onBusyChange, onCancel, onUnpublished }: Props) {
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const notify = useToast()

  async function unpublish() {
    if (inFlight.current || busy || posting.status !== 'Published' || !(posting.id > 0)) return
    inFlight.current = true
    setError('')
    onBusyChange(true)
    try {
      const result = await closeRecruitmentJobPosting(posting.id)
      if (!result.ok) throw new Error(result.error || 'Could not unpublish this job.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not unpublish this job.')
      return
    } finally {
      inFlight.current = false
      onBusyChange(false)
    }
    notify(`${posting.publicTitle || posting.positionTitle} unpublished. Existing candidates are still available.`, 'success')
    onUnpublished({ ...posting, status: 'Closed' })
  }

  return <Modal open centered className={className}
    title={<Space align="center">
      <span style={{ display: 'grid', placeItems: 'center', width: 28, height: 26 }}>
        <WorkspaceIcon icon="jobBag"><EyeInvisibleOutlined /></WorkspaceIcon>
      </span>
      Unpublish this job?
    </Space>}
    okText="Unpublish" okButtonProps={{ danger: true, 'aria-label': 'Unpublish' }} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
    closable={!busy} keyboard={!busy} maskClosable={!busy} onCancel={() => { if (!inFlight.current) onCancel() }} onOk={unpublish}>
    <Space direction="vertical" size="middle" style={{ width: '100%', overflowWrap: 'anywhere' }}>
      <div><strong>{posting.publicTitle || posting.positionTitle}</strong><br />
        <Typography.Text type="secondary">{[posting.clientName, posting.positionCode, `Posting #${posting.id}`].filter(Boolean).join(' · ')}</Typography.Text>
      </div>
      <div>This job will disappear from the careers page. Its public link will stop accepting applications.
        Existing candidates and their progress will stay available. You can republish from Jobs.</div>
      {error && <Alert data-testid="job-posting-confirmation-error" showIcon type="error" message="Unpublish failed" description={error} />}
    </Space>
  </Modal>
}
