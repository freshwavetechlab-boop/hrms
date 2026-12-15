import { useEffect, useState } from 'react'
import { Alert, Button, Table, Tag } from 'antd'
import { FileSearchOutlined } from '@ant-design/icons'
import { getRecruitmentJoiningCandidates, type RecruitmentJoiningCandidate } from '../../services/recruitmentJoiningService'
import EntityAttachmentPanel from '../EntityAttachmentPanel'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'

const joiningForms = ['CANDIDATE_APPLICATION', 'PRE_ONBOARDING']

export default function RecruitmentQDocumentTasks({ clientId, refreshKey }: { clientId: number; refreshKey: number }) {
  const [rows, setRows] = useState<RecruitmentJoiningCandidate[]>([])
  const [review, setReview] = useState<RecruitmentJoiningCandidate>()
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void getRecruitmentJoiningCandidates(clientId, false, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setRows(result.data.filter(row => row.clientId === clientId && row.usesQuickDocuments && !row.employeeId))
      else setError(result.error || 'Could not load document verification requests.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [clientId, refreshKey, reload])

  return <section className="recruitment-q-glass recruitment-q-editor-section" aria-label="Document verification">
    <header><h3>Document verification</h3></header>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setReload(value => value + 1)}>Retry</Button>} />}
    <Table size="small" rowKey="rowKey" dataSource={rows} loading={loading} pagination={{ pageSize: 10, hideOnSinglePage: true }}
      columns={[
        { title: 'Candidate', render: (_, row) => <><strong>{row.candidateName}</strong><div>{row.positionTitle}</div></> },
        { title: 'Documents', render: (_, row) => <Tag color={row.documentVerificationStatus === 'Verified' ? 'success' : 'warning'}>
          {row.documentVerificationStatus || 'Awaiting documents'}</Tag> },
        { title: 'Offer', render: (_, row) => row.acceptanceRecorded ? 'Accepted' : 'Awaiting acceptance' },
        { title: 'Action', render: (_, row) => <Button size="small" icon={<FileSearchOutlined />} onClick={() => setReview(row)}>Review documents</Button> },
      ]} />
    {review && <RecruitmentQEditorDrawer open title="Review documents" description={review.candidateName} onClose={() => setReview(undefined)}>
      <EntityAttachmentPanel entityType="CANDIDATE" entityId={review.candidateId} clientId={clientId} moduleCode="RECRUITMENT"
        formCodes={joiningForms} showMaskedDocumentNumber onChanged={() => setReload(value => value + 1)} />
    </RecruitmentQEditorDrawer>}
  </section>
}
