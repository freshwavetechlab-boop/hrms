import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Select, Space } from 'antd'
import { MailOutlined } from '@ant-design/icons'
import DOMPurify from 'dompurify'
import { getEmployeeCommunicationTemplates, previewEmployeeCommunication, sendEmployeeCommunication } from '../services/employeeCommunicationService'
import { previewEmployeeCompletion, sendEmployeeCompletion } from '../services/employeeProfileCompletionService'
import type { CommunicationTemplate, EmployeeCommunicationPreview, EmployeeCommunicationSelection } from '../types/employeeCommunication'
import { useToast } from './ToastProvider'

const reminderCode = 'EMPLOYEE_MISSING_INFORMATION'
const reminderName = 'Complete missing employee information'
type TemplateChoice = number | typeof reminderCode
type Reviewed = { result: EmployeeCommunicationPreview; request: EmployeeCommunicationSelection; key: string; reminder: boolean }

export default function EmployeeMailboxTemplates({ clientId, employeeId, canSend, reminderUnavailable, busy, onBusyChange, onQueued }: {
  clientId: number; employeeId: number; canSend: boolean; reminderUnavailable: string; busy: boolean
  onBusyChange: (value: boolean) => void; onQueued: (reminder: boolean) => void
}) {
  const toast = useToast()
  const [templates, setTemplates] = useState<CommunicationTemplate[]>()
  const [revision, retry] = useState(0), [loadError, setLoadError] = useState('')
  const [choice, setChoice] = useState<TemplateChoice>(), [review, setReview] = useState<Reviewed>()
  const [phase, setPhase] = useState<'preview' | 'send'>(), [error, setError] = useState('')
  const inFlight = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    setLoadError('')
    void getEmployeeCommunicationTemplates(clientId, 'Email', controller.signal).then(reply => {
      if (controller.signal.aborted) return
      if (reply.ok) setTemplates(reply.data.filter(t => t.channel === 'Email' && (!t.clientId || t.clientId === clientId)))
      else setLoadError(reply.error || 'Email templates could not be loaded.')
    })
    return () => controller.abort()
  }, [clientId, revision])
  const reminder = templates?.find(t => t.clientId === clientId && t.code.toUpperCase() === reminderCode)
  const choices = [
    { value: reminderCode, label: reminder?.name || reminderName, disabled: reminder?.isActive === false },
    ...(templates ?? []).filter(t => t.isActive && t.code.toUpperCase() !== reminderCode).map(t => ({ value: t.id, label: t.name })),
  ]
  const reason = !canSend ? 'Email sending permission is required.' : choice === reminderCode ? reminderUnavailable : ''
  const preview = async () => {
    if (!choice || !templates || busy || reason || inFlight.current) return
    inFlight.current = true; setPhase('preview'); onBusyChange(true); setError('')
    const isReminder = choice === reminderCode
    const request: EmployeeCommunicationSelection = {
      channel: 'Email', clientId, employeeIds: [employeeId], selectionMode: 'SelectedEmployees', templateId: isReminder ? undefined : choice,
      subject: '', body: '', toEmployeeIds: [employeeId], ccEmployeeIds: [], bccEmployeeIds: [], excludedEmployeeIds: [],
      search: '', workLocationIds: [], departments: [], designations: [],
    }
    try {
      const key = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
      const reply = isReminder ? await previewEmployeeCompletion({ clientId, employeeIds: [employeeId], idempotencyKey: key })
        : await previewEmployeeCommunication(request)
      if (!reply.ok || !reply.data) { setError(reply.error || 'Unable to preview the email.'); return }
      if (reply.data.recipients.some(row => row.employeeId !== employeeId)) { setError('The preview does not match this employee. Reopen the mailbox.'); return }
      setReview({ result: reply.data, request, key, reminder: isReminder })
    } finally { inFlight.current = false; setPhase(undefined); onBusyChange(false) }
  }
  const recipient = review?.result.recipients[0]
  const ready = !!review?.result.canSend && review.result.recipients.length === 1 && recipient?.isEligible
  const send = async () => {
    if (!review || !ready || reason || busy || inFlight.current) return
    inFlight.current = true; setPhase('send'); onBusyChange(true); setError('')
    try {
      const reply = review.reminder ? await sendEmployeeCompletion({ clientId, employeeIds: [employeeId], idempotencyKey: review.key })
        : await sendEmployeeCommunication({ ...review.request, idempotencyKey: review.key })
      if (!reply.ok || !reply.data) { setError(reply.error || 'The email could not be queued.'); return }
      setReview(undefined); onQueued(review.reminder); toast('Email queued.', 'success')
    } finally { inFlight.current = false; setPhase(undefined); onBusyChange(false) }
  }
  return <div className="employee-mail-templates">
    <label htmlFor="employee-mail-template"><WorkspaceIcon icon="template" />Email template</label>
    <Select id="employee-mail-template" aria-label="Email template" showSearch optionFilterProp="label"
      placeholder="Select a template" value={choice} options={choices} loading={!templates && !loadError}
      disabled={!templates || busy} onChange={(value: TemplateChoice) => { setChoice(value); setError('') }} />
    <Button icon={<WorkspaceIcon icon="mailPreview"><MailOutlined /></WorkspaceIcon>} loading={phase === 'preview'} disabled={!choice || !!reason || busy} onClick={() => void preview()}>Preview email</Button>
    {reason && <small>{reason}</small>}
    {loadError && <Alert type="error" showIcon message={loadError} action={<Button size="small" onClick={() => retry(value => value + 1)}>Retry</Button>} />}
    {!review && error && <Alert type="error" showIcon message={error} />}
    <Modal title="Review employee email" open={!!review} width="min(720px, 96vw)" okText="Send email"
      confirmLoading={phase === 'send'} okButtonProps={{ disabled: !ready || !!reason || busy }} onOk={() => void send()}
      cancelButtonProps={{ disabled: !!phase }} closable={!phase} maskClosable={!phase} keyboard={!phase}
      onCancel={() => { if (!phase) { setReview(undefined); setError('') } }}>
      {review && <Space direction="vertical" className="employee-mail-template-preview">
        {recipient && <p><strong>To</strong> {recipient.employeeName} · {recipient.employeeCode} · {recipient.destination || 'No work email'}</p>}
        {review.result.warnings.map(warning => <Alert key={warning} type="warning" showIcon message={warning} />)}
        {recipient?.exclusionReason && <Alert type="warning" showIcon message={recipient.exclusionReason} />}
        {error && <Alert type="error" showIcon message={error} />}
        <strong>{review.result.sampleSubject}</strong>
        <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(review.result.sampleBody) }} />
      </Space>}
    </Modal>
  </div>
}
