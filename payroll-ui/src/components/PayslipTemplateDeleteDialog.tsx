import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Modal, Spin } from 'antd'
import { deletePayslipDesign, previewPayslipDeletion, type PayslipDeletionPreview } from '../services/payslipService'

type Props = {
  id: number; clientId: number; clientName: string; name: string
  onClose: () => void; onDeleted: () => Promise<void>
}

export default function PayslipTemplateDeleteDialog({ id, clientId, clientName, name, onClose, onDeleted }: Props) {
  const [preview, setPreview] = useState<PayslipDeletionPreview | null>(null)
  const [error, setError] = useState('')
  const [removeMappings, setRemoveMappings] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [review, setReview] = useState(0)
  const mounted = useRef(false)
  const writeInFlight = useRef(false)
  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    void previewPayslipDeletion(id, clientId, controller.signal).then(result => {
      if (controller.signal.aborted) return
      const data = result.data
      if (!result.ok || !data || data.id !== id || data.clientId !== clientId)
        setError(result.error || 'Unable to verify this template. Recheck before deleting.')
      else setPreview(data)
    })
    return () => { mounted.current = false; controller.abort() }
  }, [id, clientId, review])

  const canDelete = !!preview?.canDelete && !preview.blockers.length && !!preview.previewToken && (!preview.hasMappings || removeMappings)
  function recheck() {
    setError('')
    setPreview(null)
    setRemoveMappings(false)
    setReview(current => current + 1)
  }
  async function confirmDelete() {
    if (writeInFlight.current || !preview || !canDelete) return
    writeInFlight.current = true
    setDeleting(true)
    try {
      const result = await deletePayslipDesign(id, clientId, preview.previewToken, preview.hasMappings && removeMappings)
      if (!mounted.current) return
      if (result.ok && result.data?.deleted === true) await onDeleted()
      else {
        setError(result.error || 'Deletion could not be confirmed. Recheck the template before retrying.')
        setPreview(null)
        setRemoveMappings(false)
      }
    } finally {
      writeInFlight.current = false
      if (mounted.current) setDeleting(false)
    }
  }
  return <Modal open title="Hard delete payslip template" onCancel={() => { if (!deleting) onClose() }}
    closable={!deleting} keyboard={!deleting} maskClosable={!deleting} footer={<>
      <Button disabled={deleting} onClick={onClose}>Cancel</Button>
      {(error || (preview && !preview.canDelete)) && <Button onClick={recheck}>Recheck</Button>}
      <Button type="primary" danger disabled={!canDelete} loading={deleting} onClick={() => void confirmDelete()}>Permanently delete</Button>
    </>}>
    <p><strong>{preview?.name || name}</strong> · #{id} · {clientName}</p>
    {error && <Alert type="error" showIcon message={error} />}
    {!preview && !error && <p role="status"><Spin size="small" /> Checking template usage and mappings…</p>}
    {preview && <>
      <ul>{preview.impact.map(message => <li key={message}>{message}</li>)}</ul>
      {preview.blockers.length > 0 && <Alert type="error" showIcon message="Deletion blocked"
        description={<ul>{preview.blockers.map(message => <li key={message}>{message}</li>)}</ul>} />}
      {preview.canDelete && !preview.blockers.length && <>
        <p>This permanently deletes the saved template.</p>
        {preview.hasMappings && <Checkbox checked={removeMappings} disabled={deleting} onChange={event => setRemoveMappings(event.target.checked)}>
          Also delete this template’s saved design and field mappings ({preview.mappingCount}).
        </Checkbox>}
      </>}
    </>}
  </Modal>
}
