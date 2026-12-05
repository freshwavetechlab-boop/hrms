import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Drawer, Space, Spin, Tabs, Tag } from 'antd'
import { EnvironmentOutlined, HomeOutlined, MailFilled, MailOutlined, MessageOutlined, PhoneOutlined, SendOutlined, WhatsAppOutlined } from '@ant-design/icons'
import type { Employee } from '../types/payroll'
import { createMailWorkspaceAdapter, createReportingManagerMailboxAdapter } from '../services/mailWorkspaceService'
import { getJsonResult } from '../services/apiClient'
import { getEmployeeEssLinkDelivery, sendEmployeeCompletion, type EssLinkDelivery } from '../services/employeeProfileCompletionService'
import MailWorkspace from './MailWorkspace'
import { useAuthSession } from './AuthGate'
import { EmployeeMasterPhoto, ReportingManagerPhoto } from './EmployeeProfilePhoto'
import './EmployeeMailConversation.css'

const statusLabel = {
  'Not sent': 'ESS link not sent', Queued: 'ESS link queued', Sent: 'ESS link sent', Failed: 'ESS link failed',
}
const mailboxPhotoSize = 84

type MailContact = { displayName: string; email: string; mobile: string; address: string; workLocation: string }
type ReportingManagerContact = MailContact & {
  managerKey: string; userId?: number | null; employeeId?: number | null; hasPhoto: boolean; canUploadPhoto: boolean
}

function MailContactHeader({ contact, context, photo, reportingManager }: {
  contact: MailContact; context: string; photo?: ReactNode; reportingManager: boolean
}) {
  const details = [
    { label: 'Email', value: contact.email, icon: <MailOutlined /> },
    { label: 'Mobile', value: contact.mobile, icon: <PhoneOutlined /> },
    { label: 'Work location', value: contact.workLocation, icon: <EnvironmentOutlined /> },
    { label: 'Address', value: contact.address, icon: <HomeOutlined /> },
  ]
  return <div className={`employee-mail-contact${reportingManager ? ' employee-mail-contact--manager' : ''}`}>
    <div className="employee-mail-contact-copy">
      <div className="employee-mail-contact-title"><strong>{contact.displayName}</strong><span>{context}</span></div>
      <dl className="employee-mail-contact-details">
        {details.map(({ label, value, icon }) => <div key={label}>
          <dt>{icon}<span>{label}</span></dt><dd title={value || undefined}>{value || '—'}</dd>
        </div>)}
      </dl>
    </div>
    {photo && <div className="employee-mail-contact-photo">{photo}</div>}
  </div>
}

export default function EmployeeMailConversation({ employee, workLocation, reportingManager = false, canUploadPhoto,
  onPhotoUploaded, canSend, eligible, reason, onClose }: {
  employee: Employee; workLocation: string; reportingManager?: boolean; canUploadPhoto: boolean
  onPhotoUploaded: () => void; canSend: boolean; eligible: boolean; reason: string; onClose: () => void
}) {
  const session = useAuthSession()
  const { id, clientId } = employee
  const [manager, setManager] = useState<ReportingManagerContact | null>(null)
  const [managerError, setManagerError] = useState('')
  const [managerRevision, retryManager] = useState(0)
  const managerKey = manager?.managerKey
  const adapter = useMemo(() => reportingManager
    ? managerKey ? createReportingManagerMailboxAdapter(id, clientId, managerKey) : null
    : createMailWorkspaceAdapter({ basePath: `/api/employees/${id}/mailbox`, clientId }), [id, clientId, reportingManager, managerKey])
  const [delivery, setDelivery] = useState<EssLinkDelivery | null>(null)
  const [statusError, setStatusError] = useState(''), [sendError, setSendError] = useState('')
  const [sending, setSending] = useState(false), [mailBusy, setMailBusy] = useState(false)
  const [statusRevision, retryStatus] = useState(0), [mailRevision, refreshMail] = useState(0)
  const lastStatus = useRef<EssLinkDelivery['status'] | undefined>(undefined)
  const requestId = useRef('')
  const inFlight = useRef(false)
  const busy = sending || mailBusy

  useEffect(() => {
    if (!reportingManager) return
    const controller = new AbortController()
    setManagerError('')
    void getJsonResult<ReportingManagerContact | null>(`/api/employees/${id}/reporting-manager/mailbox/profile?clientId=${clientId}`, null,
      { signal: controller.signal, loader: false, toast: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data) setManager(result.data)
      else setManagerError(result.error || 'The reporting manager could not be loaded.')
    })
    return () => controller.abort()
  }, [clientId, id, reportingManager, managerRevision])

  useEffect(() => {
    if (reportingManager) return
    const controller = new AbortController()
    let timer: number | undefined
    setStatusError('')
    const poll = async () => {
      const result = await getEmployeeEssLinkDelivery(clientId, id, controller.signal)
      if (controller.signal.aborted) return
      if (!result.ok || !result.data) {
        setStatusError(result.error || 'ESS link status is unavailable.'); return
      }
      const next = result.data
      if (lastStatus.current && lastStatus.current !== next.status) refreshMail(value => value + 1)
      lastStatus.current = next.status
      setDelivery(next)
      if (next.status === 'Queued') timer = window.setTimeout(() => void poll(), 3000)
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [clientId, id, reportingManager, statusRevision])

  const send = async () => {
    if (!canSend || !eligible || !delivery || delivery.status === 'Queued' || statusError || inFlight.current) return
    inFlight.current = true; setSending(true); setSendError('')
    requestId.current ||= crypto.randomUUID()
    try {
      const result = await sendEmployeeCompletion({ clientId, employeeIds: [id], idempotencyKey: requestId.current })
      if (!result.ok || !result.data) { setSendError(result.error || 'The ESS link could not be queued.'); return }
      requestId.current = ''
      lastStatus.current = 'Queued'
      setDelivery({ status: 'Queued', sentAtUtc: null })
      refreshMail(value => value + 1)
      retryStatus(value => value + 1)
    } finally { inFlight.current = false; setSending(false) }
  }

  const name = `${employee.firstName} ${employee.lastName}`.trim() || employee.employeeCode
  const contact: MailContact = reportingManager ? manager ?? {
    displayName: employee.reportingManagerName || 'Reporting manager', email: '', mobile: '', address: '', workLocation: '',
  } : {
    displayName: name, email: employee.workEmail, mobile: employee.personalDetails.mobile, workLocation,
    address: employee.personalDetails.address || employee.personalDetails.correspondenceAddress || employee.personalDetails.permanentAddress,
  }
  const photo = reportingManager
    ? manager && <ReportingManagerPhoto employeeId={id} clientId={clientId} managerUserId={manager.userId}
      managerEmployeeId={manager.employeeId} personName={contact.displayName} hasPhoto={manager.hasPhoto}
      canUpload={manager.canUploadPhoto} canReplace={manager.canUploadPhoto} size={mailboxPhotoSize} onUploaded={() => {
        setManager(current => current ? { ...current, hasPhoto: true } : current)
        onPhotoUploaded()
      }} />
    : <EmployeeMasterPhoto employeeId={id} personName={name} hasPhoto={employee.hasPhoto}
      canUpload={canUploadPhoto} canReplace={canUploadPhoto} size={mailboxPhotoSize} onUploaded={onPhotoUploaded} />
  const status = delivery?.status
  const sendLabel = status === 'Sent' || status === 'Failed' ? 'Resend ESS link' : 'Send ESS link'
  return <Drawer open title={<MailContactHeader contact={contact} context={reportingManager ? 'Reporting manager mailbox' : `${employee.employeeCode} · Employee mailbox`}
    reportingManager={reportingManager} photo={photo} />} className="mail-workspace-drawer employee-mail-workspace-drawer" width="min(1480px, 98vw)"
    onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={<div className="employee-mail-footer">{(sendError || statusError) && <Alert type="error" showIcon message={sendError || statusError}
      action={statusError ? <Button size="small" onClick={() => retryStatus(value => value + 1)}>Retry status</Button> : undefined} />}
      <div className="employee-mail-footer-actions"><Space wrap>
        {status && <Tag color={status === 'Sent' ? 'green' : status === 'Queued' ? 'processing' : status === 'Failed' ? 'red' : undefined}
          title={delivery?.sentAtUtc ? new Date(delivery.sentAtUtc).toLocaleString() : undefined}>{statusLabel[status]}</Tag>}
        {!reportingManager && canSend && <Button icon={<SendOutlined aria-hidden />} aria-label={sendLabel} loading={sending} disabled={!eligible || !status || status === 'Queued' || !!statusError}
          title={!eligible ? reason : employee.workEmail} onClick={() => void send()}>{sendLabel}</Button>}
      </Space><Button disabled={busy} onClick={onClose}>Close</Button></div>
    </div>}>
    <Tabs className="employee-mail-channels" activeKey="email" animated={false} aria-label="Communication channels" items={[
      {
        key: 'email', label: <span className="employee-mail-channel-label"><MailFilled aria-hidden /> Email</span>,
        children: adapter ? <MailWorkspace adapter={adapter} scopeKey={`employee-mail:${session?.user.id}:${clientId}:${managerKey ?? id}`} title="Mailbox"
          contactMailbox refreshKey={mailRevision} onBusyChange={setMailBusy} /> : <div className="employee-mail-contact-state">
          {managerError ? <Alert type="error" showIcon message={managerError} action={<Button size="small" onClick={() => retryManager(value => value + 1)}>Retry</Button>} />
            : <Spin aria-label="Loading reporting manager" />}
        </div>,
      },
      { key: 'whatsapp', disabled: true, label: <span className="employee-mail-channel-label"><WhatsAppOutlined aria-hidden /> WhatsApp</span> },
      { key: 'sms', disabled: true, label: <span className="employee-mail-channel-label"><MessageOutlined aria-hidden /> SMS</span> },
    ]} />
  </Drawer>
}
