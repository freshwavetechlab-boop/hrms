import { useState } from 'react'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Modal, Space, Upload } from 'antd'

export default function EmployeeBulkWorkbookModal({ clientName, onClose, onDownload, onUpload, onMap }: {
  clientName: string
  onClose: () => void
  onDownload: (includeExisting: boolean) => Promise<void>
  onUpload: (file: File) => Promise<void>
  onMap: () => void
}) {
  const [includeExisting, setIncludeExisting] = useState(false)
  const [busy, setBusy] = useState<'download' | 'upload'>()
  const [error, setError] = useState('')
  const run = async (action: 'download' | 'upload', work: () => Promise<void>) => {
    if (busy) return
    setBusy(action)
    setError('')
    try { await work() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not process the employee workbook.') }
    finally { setBusy(undefined) }
  }
  return <Modal open title={`Bulk employee Excel · ${clientName}`} footer={null} width={560}
    onCancel={onClose} closable={!busy} maskClosable={!busy} keyboard={!busy}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Button icon={<DownloadOutlined />} disabled={!!busy} loading={busy === 'download'}
          onClick={() => void run('download', () => onDownload(includeExisting))}>Download template</Button>
        <Checkbox checked={includeExisting} disabled={!!busy} onChange={event => setIncludeExisting(event.target.checked)}>Include existing data</Checkbox>
      </Space>
      <Space wrap>
        <Upload accept=".xlsx,.csv" showUploadList={false} disabled={!!busy}
          beforeUpload={file => { void run('upload', () => onUpload(file)); return false }}>
          <Button icon={<UploadOutlined />} loading={busy === 'upload'} disabled={!!busy}>Upload & review</Button>
        </Upload>
        <Button type="link" disabled={!!busy} onClick={onMap}>Map a different spreadsheet</Button>
      </Space>
      <small>Keep the Employee ID and code for updates. Leave the ID blank for a new employee. Manage document files in the employee’s Documents tab.</small>
      {error && <Alert type="error" showIcon message={error} />}
    </Space>
  </Modal>
}
