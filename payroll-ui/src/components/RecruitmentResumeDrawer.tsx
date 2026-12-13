import { useEffect, useEffectEvent, useState } from 'react'
import { DownloadOutlined } from '@ant-design/icons'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { apiRequest, getJsonResult } from '../services/apiClient'
import type { RecruitmentApplicationListRow, RecruitmentCandidateDetail } from '../types/payroll'
import RecruitmentResumeFilePreview, { downloadRecruitmentResumeFile, isOriginalWordResume, readRecruitmentResumeFile, resumeDownloadLabel, type RecruitmentResumeFile } from './RecruitmentResumeFilePreview'

export type RecruitmentResumeReference = Pick<RecruitmentApplicationListRow, 'candidateId' | 'candidateName' | 'clientId' | 'resumeId' | 'resumeAttachmentPublicId'>
type Props = { row: RecruitmentResumeReference; publicId?: string; onClose: () => void; className?: string }

export default function RecruitmentResumeDrawer({ row, publicId, onClose, className }: Props) {
  const [retry, setRetry] = useState(0)
  const [file, setFile] = useState<RecruitmentResumeFile | null>(null)
  const [error, setError] = useState('')
  const closeAfterDownload = useEffectEvent(onClose)
  useEffect(() => {
    const controller = new AbortController()
    setFile(null); setError('')
    const options = { signal: controller.signal, loader: false, toast: false as const, headers: row.clientId > 0 ? { 'X-Client-Id': String(row.clientId) } : undefined }
    async function read() {
      let id = row.resumeAttachmentPublicId || publicId
      if (!id && row.resumeId) {
        const result = await getJsonResult<RecruitmentCandidateDetail | null>(`/api/recruitment/candidates/${row.candidateId}`, null, options)
        if (!result.ok) throw Error(result.error || 'The application resume could not be located.')
        id = result.data?.resumes.find(resume => resume.id === row.resumeId && resume.attachmentAvailable)?.attachmentPublicId
        if (!id) throw Error('The resume linked to this application is unavailable.')
      }
      if (!id) throw Error('No resume is linked to this application.')
      const response = await apiRequest(`/api/attachments/${encodeURIComponent(id)}/content?download=false`, options)
      const original = await readRecruitmentResumeFile(response, (row.candidateName.trim() || 'Candidate') + ' resume')
      if (controller.signal.aborted) return
      if (isOriginalWordResume(original)) {
        downloadRecruitmentResumeFile(original)
        closeAfterDownload()
      } else setFile(original)
    }
    void read().catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'The resume could not be opened.')
    })
    return () => controller.abort()
  }, [publicId, retry, row.candidateId, row.candidateName, row.clientId, row.resumeAttachmentPublicId, row.resumeId])

  return <Drawer title={`Resume · ${row.candidateName}`} className={className} width="min(900px, 100vw)" open onClose={onClose}
    extra={<Button icon={<DownloadOutlined />} disabled={!file} onClick={() => file && downloadRecruitmentResumeFile(file)}>{resumeDownloadLabel(file)}</Button>}>
    {!file && !error && <Space role="status"><Spin size="small" />Opening resume…</Space>}
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
    {file && <RecruitmentResumeFilePreview file={file} />}
  </Drawer>
}
