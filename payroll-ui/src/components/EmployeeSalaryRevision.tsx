import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Select, Space, Spin } from 'antd'
import { getJsonResult } from '../services/apiClient'
import { getSalaryTemplateDraft, updateClientSalaryTemplate, type SalaryTemplateRevisionApproval } from '../services/settingsService'
import type { Structure, WorkLocation } from '../types/payroll'
import SalaryTemplateApplyEmployees from './SalaryTemplateApplyEmployees'
import { useToast } from './ToastProvider'

type RevisionChoice = { id: number; name: string }
type SelectedRevision = { template: Structure; expected: Structure; version: string; saved?: boolean }

export default function EmployeeSalaryRevision({ clientId, clientName, locations, onClose, onApplied }: {
  clientId: number; clientName: string; locations: WorkLocation[]; onClose: () => void; onApplied: () => void
}) {
  const notify = useToast()
  const requestScope = useRef<AbortController | null>(null)
  const [choices, setChoices] = useState<RevisionChoice[]>([])
  const [selected, setSelected] = useState<number>()
  const [revision, setRevision] = useState<SelectedRevision>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  const openRevision = useCallback(async (id: number, signal: AbortSignal) => {
    setBusy(true)
    setError('')
    const result = await getSalaryTemplateDraft(clientId, id, signal)
    if (signal.aborted) return
    setBusy(false)
    if (!result.ok || !result.data) { setError(result.error || 'Unable to open this saved salary revision.'); return }
    const { template, expected, version, saved } = result.data
    if (!template || !expected || !version || template.id !== id || expected.id !== id) {
      setError('This salary revision is no longer available. Refresh the list.')
      return
    }
    setRevision({ template, expected, version, saved })
  }, [clientId])

  useEffect(() => {
    const controller = new AbortController()
    requestScope.current = controller
    setBusy(true)
    setError('')
    setSelected(undefined)
    setChoices([])
    void getJsonResult<RevisionChoice[]>(`/api/clients/${clientId}/salary-templates/drafts`, [], {
      signal: controller.signal, loader: false, toast: false, cache: 'no-store',
    }).then(result => {
      if (controller.signal.aborted) return
      if (!result.ok || !Array.isArray(result.data)) {
        setError(result.error || 'Unable to load saved salary revisions.')
        setBusy(false)
        return
      }
      setChoices(result.data)
      if (result.data.length === 1) {
        setSelected(result.data[0].id)
        void openRevision(result.data[0].id, controller.signal)
      } else setBusy(false)
    })
    return () => controller.abort()
  }, [clientId, reload, openRevision])

  const apply = async (approval: SalaryTemplateRevisionApproval) => {
    if (!revision || requestScope.current?.signal.aborted) return
    const result = await updateClientSalaryTemplate(clientId, revision.template, revision.expected, { toast: false }, {
      ...approval, draftVersion: revision.version,
    })
    if (!result.ok) throw new Error(result.error || 'Unable to apply this salary revision.')
    if (requestScope.current?.signal.aborted) return
    onApplied()
    notify('Salary revision applied.', 'success')
    onClose()
  }

  if (revision) return <SalaryTemplateApplyEmployees clientId={clientId} clientName={clientName} template={revision.template}
    locations={locations} onClose={onClose} revision={{ expected: revision.expected, draftVersion: revision.saved ? revision.version : undefined, onApply: apply }} />

  return <Modal open title={`Apply salary revision · ${clientName}`} onCancel={onClose}
    footer={<Space><Button onClick={onClose}>Close</Button>
      {choices.length > 0 && <Button type="primary" loading={busy} disabled={!selected} onClick={() => {
        if (selected && requestScope.current) void openRevision(selected, requestScope.current.signal)
      }}>Review revision</Button>}</Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setReload(value => value + 1)}>Refresh</Button>} />}
      {busy && !choices.length ? <Spin /> : choices.length ? <Select
        aria-label="Saved salary revision" placeholder="Choose a salary template" showSearch optionFilterProp="label"
        style={{ width: '100%' }} disabled={busy} value={selected} onChange={setSelected}
        options={choices.map(row => ({ value: row.id, label: row.name }))} />
        : !error && <Alert type="info" showIcon message="No saved salary revisions for this client." />}
    </Space>
  </Modal>
}
