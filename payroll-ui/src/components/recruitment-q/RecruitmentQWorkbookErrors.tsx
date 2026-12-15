import { useState } from 'react'
import { Button, Modal, Table } from 'antd'
import { ExclamationCircleFilled } from '@ant-design/icons'
import type { QWorkbookIssue } from './recruitmentQBulkWorkbook'

const columns = [
  { title: 'Excel row', dataIndex: 'rowNumber', width: 90 },
  { title: 'Column', dataIndex: 'column', width: '27%' },
  { title: 'What to fix', dataIndex: 'message' },
]

type Props = { error: string; issues: QWorkbookIssue[] }

function WorkbookErrorPopup({ error, issues }: Props) {
  const [open, setOpen] = useState(true)
  const close = () => setOpen(false)
  return <Modal open={open} centered width="min(820px, calc(100vw - 32px))" zIndex={1800} className="recruitment-q-workbook-errors"
    onCancel={close} maskClosable={false}
    title={<strong style={{ color: '#991b1b' }}><ExclamationCircleFilled style={{ marginInlineEnd: 8 }} />
      {issues.length ? 'Some rows need fixing' : 'Could not complete this step'}</strong>}
    footer={<Button type="primary" danger onClick={close}>Close</Button>}>
      {error && <p>{error}</p>}
      {issues.length > 0 && <>
        <p>Fix the rows below in Excel, then upload the file again.</p>
        <Table size="small" columns={columns} dataSource={issues} scroll={{ x: 480, y: '40vh' }}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          rowKey={(issue, index) => `${issue.rowNumber}:${issue.column}:${index}`} />
      </>}
  </Modal>
}

export default function RecruitmentQWorkbookErrors({ error, issues }: Props) {
  if (!error && !issues.length) return null
  return <WorkbookErrorPopup key={`${error}:${issues.length}:${issues[0]?.rowNumber ?? ''}`} error={error} issues={issues} />
}
