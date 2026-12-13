import { DownloadOutlined, EyeOutlined, FileTextOutlined } from '@ant-design/icons'
import { Alert, Button, Spin, message } from 'antd'
import { useEffect, useState } from 'react'
import { getEntityAttachmentsResult, openAttachmentWithTicket } from '../../services/attachmentService'
import type { EntityAttachment } from '../../types/payroll'

export default function RecruitmentQSourceFiles({ requestId, sourceReference }: { requestId: number; sourceReference?: string }) {
  const [files, setFiles] = useState<EntityAttachment[]>([])
  const [loading, setLoading] = useState(Boolean(requestId))
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!requestId) return
    let active = true
    setLoading(true)
    setError('')
    void getEntityAttachmentsResult('RECRUITMENT_REQUISITION', requestId).then(result => {
      if (!active) return
      if (result.ok) setFiles(result.data.filter(file => !file.isDeleted && file.isCurrent !== false))
      else setError(result.error || 'Could not load source files.')
      setLoading(false)
    })
    return () => { active = false }
  }, [requestId, retry])

  async function open(file: EntityAttachment, purpose: 'Preview' | 'Download') {
    const result = await openAttachmentWithTicket(file.publicId, purpose)
    if (!result.ok) message.error(result.error || 'Could not open the file.')
  }

  return <section className="recruitment-q-editor-section recruitment-q-hiring-files">
    <h3>Saved source files</h3>
    {sourceReference && !files.some(file => file.originalFileName === sourceReference) && <p>Source reference · {sourceReference}</p>}
    {loading ? <Spin size="small" /> : error ? <Alert showIcon type="warning" message={error}
      action={<Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>} /> : files.length ? <ul>
      {files.map(file => <li key={file.publicId}>
        <FileTextOutlined aria-hidden="true" />
        <span>{file.originalFileName}</span>
        <div>
          <Button size="small" icon={<EyeOutlined />} aria-label={'Preview ' + file.originalFileName} onClick={() => void open(file, 'Preview')}>Preview</Button>
          <Button size="small" icon={<DownloadOutlined />} aria-label={'Download ' + file.originalFileName} onClick={() => void open(file, 'Download')}>Download</Button>
        </div>
      </li>)}
    </ul> : <p>No file is attached to this hiring need.</p>}
  </section>
}
