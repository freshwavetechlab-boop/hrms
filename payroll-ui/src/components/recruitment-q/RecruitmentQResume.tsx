import { useEffect, useState } from 'react'
import { DownloadOutlined } from '@ant-design/icons'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { apiRequest, getJsonResult } from '../../services/apiClient'
import type { RecruitmentApplicationListRow, RecruitmentCandidateDetail } from '../../types/payroll'
import PdfCanvasPreview from '../PdfCanvasPreview'

type ResumeFile = { blob: Blob; name: string; pdf: boolean; previewUrl?: string }
type Props = { row: RecruitmentApplicationListRow; publicId?: string; onClose: () => void }

function resumeFileName(disposition: string, candidate: string, pdf: boolean) {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  if (encoded) {
    try { return decodeURIComponent(encoded) } catch { /* Use the plain filename. */ }
  }
  const plain = /filename=(?:"([^"]+)"|([^;]+))/i.exec(disposition)
  return plain?.[1] || plain?.[2]?.trim() || `${candidate.trim() || 'Candidate'} resume${pdf ? '.pdf' : ''}`
}

export default function RecruitmentQResume({ row, publicId, onClose }: Props) {
  const [retry, setRetry] = useState(0)
  const [file, setFile] = useState<ResumeFile | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    setFile(null); setError('')
    const options = { signal: controller.signal, loader: false, toast: false as const, headers: { 'X-Client-Id': String(row.clientId) } }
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
      if (!response.ok) throw Error('The resume could not be opened. Check your access or ask the recruiter to replace the file.')
      const blob = await response.blob()
      const pdf = await blob.slice(0, 5).text() === '%PDF-'
      if (controller.signal.aborted) return
      const name = resumeFileName(response.headers.get('content-disposition') || '', row.candidateName, pdf)
      if (!pdf && /^(image\/(jpeg|png|gif|webp)|text\/plain)(;|$)/i.test(blob.type)) objectUrl = URL.createObjectURL(blob)
      setFile({ blob, name, pdf, previewUrl: objectUrl })
    }
    void read().catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'The resume could not be opened.')
    })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [publicId, retry, row.candidateId, row.candidateName, row.clientId, row.resumeAttachmentPublicId, row.resumeId])

  function download() {
    if (!file) return
    const url = URL.createObjectURL(file.blob)
    const link = document.createElement('a')
    link.href = url
    link.download = file.name.replace(/[<>:"/\\|?*]/g, '-')
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <Drawer title={`Resume · ${row.candidateName}`} className="recruitment-q-resume-drawer" width="min(900px, 100vw)" open onClose={onClose}
    extra={<Button icon={<DownloadOutlined />} disabled={!file} onClick={download}>Download</Button>}>
    {!file && !error && <Space role="status"><Spin size="small" />Opening resume…</Space>}
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
    {file && (file.pdf ? <PdfCanvasPreview blob={file.blob} title={file.name} />
      : file.previewUrl ? <iframe title={file.name} src={file.previewUrl} sandbox="" className="recruitment-q-resume-frame" />
        : <Alert type="info" showIcon message="Download the resume to open this file format." />)}
  </Drawer>
}
