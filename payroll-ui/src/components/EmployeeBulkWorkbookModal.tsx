import { useState } from 'react'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Modal, Space, Upload } from 'antd'

type WorkbookActions = {
  onClose: () => void
  onDownload: (includeExisting: boolean) => Promise<void>
  onUpload: (file: File) => Promise<void>
}

export default function EmployeeBulkWorkbookModal({ clientName, ...actions }: WorkbookActions & { clientName: string; onMap: () => void; onDeactivate: (file: File) => Promise<void> }) {
  return <BulkWorkbookModal {...actions} title={`Bulk employee Excel · ${clientName}`} defaultIncludeExisting={false}
    hint="Keep the Employee ID and code for updates. Leave them blank for a new employee to generate a code automatically. Manage document files in the employee’s Documents tab." />
}

export function AttendanceBulkWorkbookModal({ clientName, month, ...actions }: WorkbookActions & { clientName: string; month: string }) {
  return <BulkWorkbookModal {...actions} title={`Bulk attendance upload · ${clientName} · ${month}`} defaultIncludeExisting
    hint="Enter Present or Payable days. Leave both blank to skip a row. Extra payable days count directly when the employee’s policy allows them. Otherwise they convert to OT hours." />
}

export function BulkWorkbookModal({ title, defaultIncludeExisting, hint, accept = '.xlsx,.csv', onClose, onDownload, onUpload, onMap, updatesOnly, onDeactivate }: WorkbookActions & {
  onDeactivate?: (file: File) => Promise<void>
  updatesOnly?: boolean
  title: string
  defaultIncludeExisting: boolean
  hint: string
  accept?: string
  onMap?: () => void
}) {
  const [includeExisting, setIncludeExisting] = useState(defaultIncludeExisting)
  const [deactivate, setDeactivate] = useState(false)
  const [busy, setBusy] = useState<'download' | 'upload'>()
  const [error, setError] = useState('')
  const run = async (action: 'download' | 'upload', work: () => Promise<void>) => {
    if (busy) return
    setBusy(action)
    setError('')
    try { await work() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not process the workbook.') }
    finally { setBusy(undefined) }
  }
  const download = <Button icon={<DownloadOutlined />} disabled={!!busy} loading={busy === 'download'}
    onClick={() => void run('download', () => onDownload(includeExisting))}>Download template</Button>
  const include = <Checkbox checked={includeExisting} disabled={!!busy} onChange={event => setIncludeExisting(event.target.checked)}>Include existing data</Checkbox>
  const upload = <Upload accept={deactivate ? '.xlsx' : accept} showUploadList={false} disabled={!!busy}
    beforeUpload={file => { void run('upload', () => deactivate && onDeactivate ? onDeactivate(file) : onUpload(file)); return false }}>
    <Button icon={<UploadOutlined />} loading={busy === 'upload'} disabled={!!busy}>{deactivate ? 'Review deactivations' : 'Upload & review'}</Button>
  </Upload>
  return <Modal open title={title} footer={null} width={560}
    onCancel={onClose} closable={!busy} maskClosable={!busy} keyboard={!busy}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {onMap ? <Space wrap>{download}{include}</Space> : !updatesOnly && include}
      {onDeactivate && <Checkbox checked={deactivate} disabled={!!busy} onChange={event => setDeactivate(event.target.checked)}>
        Only deactivate employees marked Active = FALSE
      </Checkbox>}
      <Space wrap>{!onMap && download}{upload}
        {onMap && !deactivate && <Button type="link" disabled={!!busy} onClick={onMap}>Map a different spreadsheet</Button>}
      </Space>
      <small>{deactivate ? 'Use the existing-data Excel file. Only matching employee IDs and codes marked FALSE will be reviewed. Other fields and TRUE rows are ignored.' : hint}</small>
      {error && <Alert type="error" showIcon message={error} />}
    </Space>
  </Modal>
}
