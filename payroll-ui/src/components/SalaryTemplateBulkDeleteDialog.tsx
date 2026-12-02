import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Spin, Tag } from 'antd'
import { bulkDeleteClientSalaryTemplates, type SalaryTemplateBulkDeletion } from '../services/settingsService'

type Props = {
  clientId: number
  clientName: string
  templateIds: number[]
  onClose: () => void
  onDeleted: (result: SalaryTemplateBulkDeletion) => void | Promise<void>
}

function matchesReview(result: SalaryTemplateBulkDeletion | null, clientId: number, templateIds: number[]): result is SalaryTemplateBulkDeletion {
  if (!result || result.clientId !== clientId || !Array.isArray(result.templates)
    || result.templates.length !== templateIds.length || !Array.isArray(result.problems) || typeof result.version !== 'string') return false
  const ids = new Set(result.templates.map(template => template.id))
  return templateIds.every(id => ids.has(id))
}

export default function SalaryTemplateBulkDeleteDialog({ clientId, clientName, templateIds, onClose, onDeleted }: Props) {
  const [preview, setPreview] = useState<SalaryTemplateBulkDeletion | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [deleting, setDeleting] = useState(false)
  const active = useRef(false)
  const requestPending = useRef(false)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void bulkDeleteClientSalaryTemplates(clientId, templateIds, undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && matchesReview(result.data, clientId, templateIds) && result.data.deleted === false) setPreview(result.data)
      else setError(result.error || 'Unable to review this template selection.')
    })
    return () => controller.abort()
  }, [clientId, templateIds, revision])

  const retryPreview = () => {
    setPreview(null)
    setError('')
    setRevision(value => value + 1)
  }
  const canDelete = !!preview?.version && !preview.problems.length && !deleting && !error
  const confirm = async () => {
    if (!preview || !canDelete || requestPending.current) return
    requestPending.current = true
    setDeleting(true)
    try {
      const result = await bulkDeleteClientSalaryTemplates(clientId, templateIds, preview.version)
      if (!active.current) return
      if (result.ok && matchesReview(result.data, clientId, templateIds) && result.data.deleted === true) {
        await onDeleted(result.data)
      } else {
        setPreview(null)
        setError(result.error || 'Deletion could not be confirmed. Review the current selection before trying again.')
      }
    } finally {
      requestPending.current = false
      if (active.current) setDeleting(false)
    }
  }

  return <Modal open title={`Delete salary templates · ${clientName}`} width={640}
    className="salary-template-bulk-delete" okText="Delete selected" okButtonProps={{ danger: true, disabled: !canDelete }}
    onOk={() => void confirm()} onCancel={() => { if (!requestPending.current) onClose() }}
    confirmLoading={deleting} cancelButtonProps={{ disabled: deleting }} closable={!deleting} keyboard={!deleting} maskClosable={false}>
    {!preview && !error && <div className="salary-template-bulk-review-loading" role="status"><Spin size="small" /> Reviewing selected templates…</div>}
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={retryPreview}>Review again</Button>} />}
    {preview && <div className="salary-template-bulk-review">
      <Alert type="warning" showIcon message="Permanent deletion"
        description="This includes linked approved and paid payroll and payslips. Employee records stay in Employee Master and affected salary links are cleared. Other clients keep their shared template access." />
      <div className="salary-template-bulk-metrics">
        <Tag>{preview.templates.length} selected</Tag>
        <Tag>{preview.assignedEmployees} employee assignments</Tag>
        <Tag>{preview.payrollResults} payroll results</Tag>
        <Tag>{preview.excelBatches} Excel payslip batches</Tag>
      </div>
      <ul className="salary-template-bulk-names" aria-label="Selected salary templates">
        {preview.templates.map(template => <li key={template.id}>
          <span>{template.name}</span>
          {template.shared && <Tag>Remove client link</Tag>}
        </li>)}
      </ul>
      {!!preview.problems.length && <Alert type="error" showIcon message="Deletion is currently blocked"
        description={<ul>{preview.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>}
        action={<Button size="small" onClick={retryPreview}>Review again</Button>} />}
    </div>}
  </Modal>
}
