import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { DownloadOutlined, FileSearchOutlined, UploadOutlined } from '@ant-design/icons'
import { apiRequest, postForm } from '../services/apiClient'
import RecruitmentResumeFilePreview, { downloadRecruitmentResumeFile, isOriginalWordResume, readRecruitmentResumeFile, resumeDownloadLabel, type RecruitmentResumeFile } from './RecruitmentResumeFilePreview'
import { toast } from './ToastProvider'

type Props = {
  candidateId: number
  clientId?: number
  resumeAttachmentPublicId?: string | null
  canUpload: boolean
  onUploaded?: () => void
}
export function RecruitmentOfferResumeActions({ candidateId, clientId, resumeAttachmentPublicId, canUpload, onUploaded }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const previewRequest = useRef<AbortController | null>(null)
  const [uploaded, setUploaded] = useState(false)
  const [activity, setActivity] = useState<'upload' | 'download' | 'view' | null>(null)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<RecruitmentResumeFile | null>(null)
  const [readError, setReadError] = useState('')
  const hasResume = Boolean(resumeAttachmentPublicId || uploaded)
  const endpoint = `/api/recruitment/candidates/${candidateId}/offer-resume`
  const headers = clientId ? { 'X-Client-Id': String(clientId) } : undefined

  useEffect(() => () => previewRequest.current?.abort(), [])

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || activity) return
    setActivity('upload')
    const body = new FormData()
    body.append('file', file)
    try {
      const result = await postForm<{ publicId: string } | null>(endpoint, body, null, {
        toast: false, loader: false, timeoutMs: 120000, headers,
      })
      if (!result.ok || !result.data?.publicId) throw new Error(result.error || 'Unable to upload the resume.')
      setUploaded(true)
      toast.success('Current resume uploaded.')
      onUploaded?.()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to upload the resume.')
    } finally {
      setActivity(null)
    }
  }

  const read = async (mode: 'view' | 'download') => {
    if (activity) return
    setActivity(mode)
    const controller = mode === 'view' ? new AbortController() : null
    if (controller) {
      previewRequest.current = controller
      setReadError('')
      setPreview(null)
      setOpen(true)
    }
    try {
      const response = await apiRequest(`${endpoint}/content?download=${mode === 'download'}`, {
        loader: false, toast: false, headers, signal: controller?.signal,
      })
      const file = await readRecruitmentResumeFile(response)
      if (controller?.signal.aborted) return
      if (mode === 'download') {
        downloadRecruitmentResumeFile(file)
        if (file.recovered) toast.warning('Original file unavailable. Downloaded extracted resume text.')
      } else if (isOriginalWordResume(file)) {
        downloadRecruitmentResumeFile(file)
        setOpen(false)
      } else setPreview(file)
    } catch (error) {
      if (controller?.signal.aborted) return
      const message = error instanceof Error ? error.message : 'Could not open the current resume.'
      if (mode === 'download') toast.error(message)
      else setReadError(message)
    } finally {
      if (previewRequest.current === controller) previewRequest.current = null
      setActivity(null)
    }
  }

  if (!candidateId) return null
  return <>
    {canUpload && <input ref={input} type="file" accept=".pdf,.doc,.docx,.odt,.rtf,.txt" hidden onChange={event => void upload(event)} />}
    <Space size={[4, 4]} wrap>
      {hasResume && <Button size="small" icon={<FileSearchOutlined />} disabled={!!activity} onClick={() => void read('view')}>View Resume</Button>}
      {hasResume && <Button size="small" icon={<DownloadOutlined />} loading={activity === 'download'} disabled={!!activity} onClick={() => void read('download')}>Download Resume</Button>}
      {canUpload && <Button size="small" icon={<UploadOutlined />} loading={activity === 'upload'} disabled={!!activity} onClick={() => input.current?.click()}>
        {hasResume ? 'Re-upload Resume' : 'Upload Resume'}
      </Button>}
      {!hasResume && !canUpload && <span>No resume on file</span>}
    </Space>
    {open && <Drawer title={preview?.name || 'Current resume'} open width="min(900px, 100vw)" onClose={() => { previewRequest.current?.abort(); setOpen(false); setPreview(null) }}
      extra={<Button icon={<DownloadOutlined />} disabled={!preview || !!activity} onClick={() => preview && downloadRecruitmentResumeFile(preview)}>{resumeDownloadLabel(preview)}</Button>}>
      {activity === 'view' && <Space role="status"><Spin size="small" />Opening current resume…</Space>}
      {readError && <Alert type="error" showIcon message={readError} action={<Button size="small" onClick={() => void read('view')}>Retry</Button>} />}
      {preview && <RecruitmentResumeFilePreview file={preview} />}
    </Drawer>}
  </>
}
