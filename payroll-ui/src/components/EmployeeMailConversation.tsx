import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Drawer, Space, Spin, Tabs, Tag } from 'antd'
import { EnvironmentOutlined, HomeOutlined, MailFilled, MailOutlined, MessageOutlined, PhoneOutlined, WhatsAppOutlined } from '@ant-design/icons'
import type { Employee } from '../types/payroll'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { useWindowsMode } from '../theme/workspaceMode'
import { createMailWorkspaceAdapter, createReportingManagerMailboxAdapter } from '../services/mailWorkspaceService'
import { getJsonResult } from '../services/apiClient'
import { getEmployeeEssLinkDelivery, type EssLinkDelivery } from '../services/employeeProfileCompletionService'
import MailWorkspace from './MailWorkspace'
import { useAuthSession } from './AuthGate'
import { SupportCallButton } from '../shared/SupportCall'
import { canUseGlobalMailbox } from '../utils/mailboxAccess'
import { EmployeeMasterPhoto, ReportingManagerPhoto } from './EmployeeProfilePhoto'
import EmployeeMailboxTemplates from './EmployeeMailboxTemplates'
import './EmployeeMailConversation.css'

const statusLabel = {
  'Not sent': 'ESS link not sent', Queued: 'ESS link queued', Sent: 'ESS link sent', Failed: 'ESS link failed',
}
const mailboxPhotoSize = 84

const EmployeeWhatsApp = lazy(() => import('./whatsapp/EmployeeWhatsApp'))
type MailContact = { displayName: string; email: string; mobile: string; address: string; workLocation: string }
type ReportingManagerContact = MailContact & {
  managerKey: string; userId?: number | null; employeeId?: number | null; hasPhoto: boolean; canUploadPhoto: boolean
}

function MailContactHeader({ contact, context, photo, reportingManager }: {
  contact: MailContact; context: string; photo?: ReactNode; reportingManager: boolean
}) {
  const details = [
    { label: 'Email', value: contact.email, icon: <WorkspaceIcon icon="emailAt"><MailOutlined /></WorkspaceIcon> },
    { label: 'Mobile', value: contact.mobile, icon: <WorkspaceIcon icon="mobile"><PhoneOutlined /></WorkspaceIcon> },
    { label: 'Work location', value: contact.workLocation, icon: <WorkspaceIcon icon="location"><EnvironmentOutlined /></WorkspaceIcon> },
    { label: 'Address', value: contact.address, icon: <WorkspaceIcon icon="address"><HomeOutlined /></WorkspaceIcon> },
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
  const windows = useWindowsMode()
  const { id, clientId } = employee
  const [channel, setChannel] = useState('email')
  const [manager, setManager] = useState<ReportingManagerContact | null>(null)
  const [managerError, setManagerError] = useState('')
  const [managerRevision, retryManager] = useState(0)
  const managerKey = manager?.managerKey
  const adapter = useMemo(() => reportingManager
    ? managerKey ? createReportingManagerMailboxAdapter(id, clientId, managerKey) : null
    : createMailWorkspaceAdapter({ basePath: `/api/employees/${id}/mailbox`, clientId }), [id, clientId, reportingManager, managerKey])
  const [delivery, setDelivery] = useState<EssLinkDelivery | null>(null)
  const [statusError, setStatusError] = useState('')
  const [templateBusy, setTemplateBusy] = useState(false), [mailBusy, setMailBusy] = useState(false)
  const [statusRevision, retryStatus] = useState(0), [mailRevision, refreshMail] = useState(0)
  const lastStatus = useRef<EssLinkDelivery['status'] | undefined>(undefined)
  const busy = templateBusy || mailBusy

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

  const onEmailQueued = (reminder: boolean) => {
    refreshMail(value => value + 1)
    if (reminder) {
      lastStatus.current = 'Queued'
      setDelivery({ status: 'Queued', sentAtUtc: null })
      retryStatus(value => value + 1)
    }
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
  const reminderUnavailable = !eligible ? reason || 'The employee is not eligible for a reminder.'
    : statusError || (!status ? 'Checking ESS link status…' : status === 'Queued' ? 'The ESS link is already queued.' : '')
  return <Drawer open title={<MailContactHeader contact={contact} context={reportingManager ? 'Reporting manager mailbox' : `${employee.employeeCode} · Employee mailbox`}
    reportingManager={reportingManager} photo={photo} />} className={`mail-workspace-drawer employee-mail-workspace-drawer${windows ? ' employee-mail-windows' : ''}`} width="min(1480px, 98vw)"
    onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={channel === 'whatsapp' ? null : <div className="employee-mail-footer">{statusError && <Alert type="error" showIcon message={statusError}
      action={<Button size="small" onClick={() => retryStatus(value => value + 1)}>Retry status</Button>} />}
      <div className="employee-mail-footer-actions"><Space wrap>
        {status && <Tag color={status === 'Sent' ? 'green' : status === 'Queued' ? 'processing' : status === 'Failed' ? 'red' : undefined}
          title={delivery?.sentAtUtc ? new Date(delivery.sentAtUtc).toLocaleString() : undefined}>{statusLabel[status]}</Tag>}
      </Space><Button disabled={busy} onClick={onClose}>Close</Button></div>
    </div>}>
    {!reportingManager && channel === 'email' && <EmployeeMailboxTemplates clientId={clientId} employeeId={id} canSend={canSend}
      reminderUnavailable={reminderUnavailable} busy={busy} onBusyChange={setTemplateBusy} onQueued={onEmailQueued} />}
    <Tabs className="employee-mail-channels" activeKey={channel} onChange={setChannel} animated={false} aria-label="Communication channels" items={[
      {
        key: 'email', label: <span className="employee-mail-channel-label"><WorkspaceIcon icon="mail"><MailFilled aria-hidden /></WorkspaceIcon> Email</span>,
        children: adapter ? <MailWorkspace adapter={adapter} scopeKey={`employee-mail:${session?.user.id}:${clientId}:${managerKey ?? id}`} title="Mailbox"
          contactMailbox refreshKey={mailRevision} onBusyChange={setMailBusy} /> : <div className="employee-mail-contact-state">
          {managerError ? <Alert type="error" showIcon message={managerError} action={<Button size="small" onClick={() => retryManager(value => value + 1)}>Retry</Button>} />
            : <Spin aria-label="Loading reporting manager" />}
        </div>,
      },
      ...(!reportingManager && canUseGlobalMailbox(session?.user) ? [{
        key: 'call', disabled: busy, label: <span className="employee-mail-channel-label"><WorkspaceIcon icon="support"><PhoneOutlined aria-hidden /></WorkspaceIcon> FrevDesk Support Call</span>,
        children: <div className="employee-support-call">
          <WorkspaceIcon icon="handset"><PhoneOutlined aria-hidden /></WorkspaceIcon>
          <strong>{name}</strong>
          <span>Ring this employee in the ESS portal. You can share your screen after they answer.</span>
          <SupportCallButton employeeId={id} clientId={clientId} employee={name} onMinimize={onClose} />
        </div>,
      }] : []),
      { key: 'whatsapp', disabled: busy || reportingManager, label: <span className="employee-mail-channel-label"><WorkspaceIcon icon="chatPhone"><WhatsAppOutlined aria-hidden /></WorkspaceIcon> WhatsApp</span>,
        children: !reportingManager && <Suspense fallback={<Spin />}>
          <EmployeeWhatsApp clientId={clientId} employeeId={id} name={name} active={channel === 'whatsapp'} windows={windows} />
        </Suspense> },
      { key: 'sms', disabled: true, label: <span className="employee-mail-channel-label"><WorkspaceIcon icon="smsChat"><MessageOutlined aria-hidden /></WorkspaceIcon> SMS</span> },
    ]} />
  </Drawer>
}
