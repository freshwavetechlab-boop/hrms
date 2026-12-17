import { useEffect, useState } from 'react'
import { Alert, Space, Spin } from 'antd'
import PdfCanvasPreview from './PdfCanvasPreview'
import { apiRequest } from '../services/apiClient'
import { isWordResumeFile, issueAttachmentTicket } from '../services/attachmentService'
import { readHttpErrorText } from '../utils/httpErrorMessage'
import './RecruitmentResumeFilePreview.css'

export type RecruitmentResumeFile = {
  blob: Blob
  name: string
  format: 'pdf' | 'image' | 'text' | 'download'
  recovered: boolean
}

const recoverMarker = 'RECOVERED RESUME TEXT - ORIGINAL FILE UNAVAILABLE'
const safeImages = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const fileExtensions: Record<string, string> = {
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/rtf': 'rtf',
  'text/plain': 'txt',
}

function contentFilename(disposition: string) {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  if (encoded) {
    try { return decodeURIComponent(encoded) } catch { /* Look for the plain filename below. */ }
  }
  const plain = /filename=(?:"([^"]+)"|([^;]+))/i.exec(disposition)
  return plain?.[1] || plain?.[2]?.trim()
}

export async function readRecruitmentResumeFile(response: Response, fallbackName = 'Resume'): Promise<RecruitmentResumeFile> {
  if (!response.ok) {
    const detail = await response.text()
    throw Error(readHttpErrorText(detail, response.status, detail.startsWith('This attachment is unavailable in the configured storage.'), 'The resume could not be opened. Check your access or ask HR to restore the original file.'))
  }
  const blob = await response.blob()
  if (!blob.size) throw Error('The stored resume file is empty.')
  const mime = blob.type.split(';', 1)[0].trim().toLowerCase()
  const prefix = await blob.slice(0, 1024).text()
  const recovered = response.headers.get('x-attachment-recovery') === 'extracted-resume-text' || prefix.startsWith(recoverMarker)
  const pdf = !recovered && (mime === 'application/pdf' || (mime === 'application/octet-stream' || !mime) && prefix.includes('%PDF-'))
  if (mime === 'text/html' || mime === 'application/json') throw Error('The server returned an unreadable response instead of the resume file.')
  const format = pdf ? 'pdf' : recovered || mime === 'text/plain' ? 'text' : safeImages.has(mime) ? 'image' : 'download'
  const extension = pdf ? 'pdf' : fileExtensions[mime]
  const name = contentFilename(response.headers.get('content-disposition') || '') || (extension && !/\.[a-z\d]+$/i.test(fallbackName) ? fallbackName + '.' + extension : fallbackName)
  return { blob, name: recovered && !name.endsWith('.recovered.txt') ? name.replace(/\.[^.]+$/, '') + '.recovered.txt' : name, format, recovered }
}

export async function loadRecruitmentResumeFile(publicId: string, fallbackName: string, signal?: AbortSignal, clientId?: number) {
  // The ticket route can read the shared server's original when this API has no local copy.
  const options = { signal, loader: false, toast: false, headers: clientId ? { 'X-Client-Id': String(clientId) } : undefined }
  const ticket = await issueAttachmentTicket(publicId, 'Preview', options)
  if (!ticket.ok || !ticket.data) throw Error(ticket.error || 'The original resume is unavailable.')
  const response = await apiRequest(ticket.data.url, options)
  return readRecruitmentResumeFile(response, fallbackName)
}

export function downloadRecruitmentResumeFile(file: RecruitmentResumeFile) {
  const url = URL.createObjectURL(file.blob)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name.replace(/[<>:"/\\|?*]/g, '-')
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export { isWordResumeFile }
export const isOriginalWordResume = (file: RecruitmentResumeFile) => file.format === 'download' && !file.recovered && isWordResumeFile(file.name)

export function resumeDownloadLabel(file?: RecruitmentResumeFile | null, originalName = '') {
  if (file?.recovered) return 'Download recovered text'
  if (file ? isOriginalWordResume(file) : isWordResumeFile(originalName)) return 'Download Word file'
  return 'Download original'
}

export default function RecruitmentResumeFilePreview({ file }: { file: RecruitmentResumeFile }) {
  const [preview, setPreview] = useState<{ file: RecruitmentResumeFile; url: string } | null>(null)
  const activeUrl = preview?.file === file ? preview.url : undefined
  useEffect(() => {
    if (file.format !== 'image' && file.format !== 'text') return
    const url = URL.createObjectURL(file.format === 'text' && !file.blob.type.startsWith('text/plain')
      ? new Blob([file.blob], { type: 'text/plain' }) : file.blob)
    setPreview({ file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])

  if (file.format === 'pdf') return <PdfCanvasPreview blob={file.blob} title={file.name} />
  if (file.format === 'download') return <Alert type="info" showIcon message={`Use ${resumeDownloadLabel(file)} to open this document.`} />
  return <div className="recruitment-resume-file-preview">
    {file.recovered && <Alert type="warning" showIcon message="Original file unavailable"
      description="This is extracted resume text. The formatting and images from the uploaded file are unavailable." />}
    {activeUrl
      ? file.format === 'image' ? <img src={activeUrl} alt={file.name} />
        : <iframe title={file.recovered ? 'Recovered resume text' : file.name} src={activeUrl} sandbox="" />
      : <Space role="status"><Spin size="small" />Opening resume…</Space>}
  </div>
}
