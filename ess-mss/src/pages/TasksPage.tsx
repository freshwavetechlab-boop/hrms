import { useEffect, useMemo, useState } from 'react'
import type { Task, User } from '../types'
import { essApi, essFetch } from '../services/essApi'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { PeopleHubRequestStatus } from '../peoplehub/PeopleHubRequest'
import { PeopleHubBubble } from '../peoplehub/PeopleHubBubble'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import { ClassicPageActions } from '../components/ClassicPageActions'
import { ClassicRecordViewSwitch, RecordCollection } from '../components/ClassicRecordCollection'
import { useClassicRecordView } from '../hooks/useClassicRecordView'

type TaskAction = 'Approved' | 'Sent Back' | 'Rejected'
type TaskView = 'pending' | 'actioned'

export function TasksPage({ user, openTaskId, onTaskOpened, onTaskActioned }: {
  user: User; openTaskId?: number | null; onTaskOpened?: () => void; onTaskActioned?: () => void
}) {
  const { enabled, t } = usePeopleHub()
  const reward = usePeopleHubRewards()
  const recordView = useClassicRecordView(user, 'approvals')
  const [rows, setRows] = useState<Task[]>([])
  const [view, setView] = useState<TaskView>('pending')
  const [selected, setSelected] = useState<Task | null>(null)
  const [remark, setRemark] = useState('')
  const [projectRollVerified, setProjectRollVerified] = useState(false)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [completedAction, setCompletedAction] = useState<TaskAction | null>(null)

  const load = (nextView = view) => essApi.tasks(nextView).then(items => {
    setRows(items)
    setSelected(current => current ? items.find(item => item.id === current.id) ?? null : null)
  })

  useEffect(() => {
    const controller = new AbortController()
    const queue = openTaskId ? 'pending' : view
    void essFetch(`/api/workflows/tasks/${queue}`, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Unable to load approval tasks.')
      const items: Task[] = await response.json()
      if (controller.signal.aborted) return
      setRows(items)
      if (openTaskId) {
        const task = items.find(item => item.id === openTaskId)
        setView('pending'); setSelected(task ?? null); setRemark(''); setProjectRollVerified(false); setCompletedAction(null)
        setMessage(task ? '' : 'This task is no longer pending in your queue.')
        onTaskOpened?.()
      } else setSelected(current => current ? items.find(item => item.id === current.id) ?? null : null)
    }).catch(() => {
      if (controller.signal.aborted) return
      setRows([]); setSelected(null); setCompletedAction(null); setMessage('Unable to load approval tasks.')
      if (openTaskId) onTaskOpened?.()
    })
    return () => controller.abort()
  // Reload only when the signed-in queue or explicit rail selection changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTaskId, user.id, user.clientId, view])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ess:page-title', { detail: { section: t('Approvals', 'स्वीकृतियाँ'), title: view === 'pending' ? t('Pending approval tasks', 'स्वीकृति के लिए लंबित कार्य') : t('Actioned tasks', 'पूरे किए गए कार्य') } }))
  }, [t, view])

  const detailRows = useMemo(() => selected ? taskDetails(selected) : [], [selected])

  const takeAction = async (action: TaskAction, source?: HTMLElement) => {
    if (!selected) return
    setBusy(action)
    setMessage('')
    setCompletedAction(null)
    try {
      await essApi.taskAction(selected.id, action, remark.trim(), projectRollVerified)
      if (action === 'Approved') reward('approval', source)
      onTaskActioned?.()
      setCompletedAction(action)
      setMessage(`Task ${action.toLowerCase()}.`)
      setRemark('')
      setSelected(null)
      await load()
    } catch (error) {
      setCompletedAction(null)
      setMessage(error instanceof Error ? error.message : 'Unable to update task.')
    } finally {
      setBusy('')
    }
  }

  const resource = t('Resource', 'आवेदन का प्रकार')
  const reference = t('Reference', 'संदर्भ')
  const stage = t('Stage', 'चरण')
  const received = t('Received', 'मिला')
  const actionedOn = t('Actioned on', 'कार्रवाई की तारीख')
  const status = t('Status', 'स्थिति')
  const actionLabel = t('Action', 'कार्रवाई')
  const selectView = (nextView: TaskView) => {
    setView(nextView)
    setSelected(null)
    setCompletedAction(null)
    setMessage('')
  }
  const review = (task: Task) => {
    setSelected(task)
    setRemark('')
    setProjectRollVerified(false)
    setCompletedAction(null)
    setMessage('')
  }
  const close = () => setSelected(null)
  const approvalActions = <>
    <button type="button" className={enabled ? 'ph-bubble-primary' : undefined} disabled={!!busy} onClick={event => void takeAction('Approved', event.currentTarget)}>{busy === 'Approved' ? t('Approving...', 'स्वीकृति दी जा रही है…') : t('Approve', 'स्वीकृत करें')}</button>
    <button type="button" className="secondary" disabled={!!busy} onClick={() => void takeAction('Sent Back')}>{busy === 'Sent Back' ? t('Sending...', 'वापस भेजा जा रहा है…') : t('Send back', 'वापस भेजें')}</button>
    <button type="button" className="danger" disabled={!!busy} onClick={() => void takeAction('Rejected')}>{busy === 'Rejected' ? t('Rejecting...', 'अस्वीकृत किया जा रहा है…') : t('Reject', 'अस्वीकृत करें')}</button>
  </>
  const closeAction = <button type="button" className="secondary" onClick={close}>{t('Close', 'बंद करें')}</button>
  const editing = selected && view === 'pending'
  const remarks = editing && <>
    {selected.resourceType === 'AttendancePeriod' && <label className={enabled ? 'ph-bubble-field' : 'task-remarks'} data-tone={enabled ? 'mint' : undefined}><span><input type="checkbox" checked={projectRollVerified} onChange={event => setProjectRollVerified(event.target.checked)} /> {t("I verified the employee's project/role and valid employment/contract period. Required for Project Cell final approval.", 'मैंने कर्मचारी की परियोजना/भूमिका और वैध नौकरी/अनुबंध अवधि की पुष्टि की है। प्रोजेक्ट सेल की अंतिम स्वीकृति के लिए यह ज़रूरी है।')}</span></label>}
    <label className={enabled ? 'ph-bubble-field' : 'task-remarks'} data-tone={enabled ? 'coral' : undefined}>
      <span className={enabled ? 'ph-bubble-field-name' : undefined}>{enabled && <span aria-hidden="true" className="ph-bubble-field-icon">✍️</span>}{t('Remarks', 'टिप्पणी')}</span>
      <textarea value={remark} onChange={event => setRemark(event.target.value)} placeholder={t('Add approval, rejection, or send-back remarks...', 'स्वीकृति, अस्वीकृति या आवेदन लौटाने पर टिप्पणी लिखें…')} />
    </label>
  </>

  const emptyTasks = <><b>{view === 'pending' ? t('No approval tasks are assigned to you.', 'आपको कोई स्वीकृति कार्य नहीं सौंपा गया है।') : t('No actioned tasks found.', 'अभी कोई कार्रवाई दर्ज नहीं है।')}</b><span>{view === 'pending' ? t('Tasks from Leave, Payroll, and other modules will appear here when assigned.', 'छुट्टी, पेरोल और अन्य मॉड्यूल के कार्य सौंपे जाने पर यहाँ दिखेंगे।') : t('Approved, rejected, and sent-back tasks will appear here after you act on them.', 'आप जिन कार्यों पर कार्रवाई करेंगे, वे यहाँ दिखेंगे।')}</span></>

  return <section className={`leave-workspace task-workspace${enabled ? '' : ' frevo-record-workspace frevo-approval-workspace'}`}>
    {!enabled && <ClassicPageActions><ClassicRecordViewSwitch {...recordView} /></ClassicPageActions>}
    <div className="task-tabs">
      <button type="button" aria-pressed={view === 'pending'} className={view === 'pending' ? 'active' : ''} onClick={() => selectView('pending')}>{t('Pending', 'लंबित')}</button>
      <button type="button" aria-pressed={view === 'actioned'} className={view === 'actioned' ? 'active' : ''} onClick={() => selectView('actioned')}>{t('Actioned by me', 'मेरी कार्रवाइयाँ')}</button>
    </div>
    {message && <p className={message.includes('Unable') ? 'task-message error' : 'task-message'} role="status">
      {enabled && completedAction ? <PeopleHubRequestStatus className={`task-status ${statusTone(completedAction)}`} status={completedAction} /> : message}
    </p>}
    <div className={`task-table-card${enabled ? '' : ' frevo-record-panel'}`}>
      {!enabled ? <RecordCollection columns={[reference, resource, stage, received, ...(view === 'actioned' ? [actionedOn] : []), status, actionLabel]}
        view={recordView.view} label="Approval tasks" tableClass="task-table" empty={emptyTasks}
        rows={rows.map(task => {
          const taskStatus = task.status || (view === 'pending' ? 'Pending' : '-')
          return { id: task.id, cells: [
            <><b>{referenceText(task)}</b><small>Task #{task.id}</small></>,
            resourceName(task.resourceType, t), task.stageName, formatDate(task.createdAt), ...(view === 'actioned' ? [formatDate(task.actionedAt || '')] : []),
            <PeopleHubRequestStatus className={`task-status ${statusTone(taskStatus)}`} status={taskStatus} />,
            <button type="button" onClick={() => review(task)}>{view === 'pending' ? 'Process' : 'View'}</button>,
          ] }
        })} /> :
      <div className="task-table-scroll">
        <table className="task-table mobile-card-table">
          <thead><tr><th>{resource}</th><th>{reference}</th><th>{stage}</th><th>{received}</th>{view === 'actioned' && <th>{actionedOn}</th>}<th>{status}</th><th>{actionLabel}</th></tr></thead>
          <tbody>
            {rows.map(task => {
              const taskStatus = task.status || (view === 'pending' ? 'Pending' : '-')
              return <tr key={task.id}>
                <td data-label={resource}>{resourceName(task.resourceType, t)}</td>
                <td data-label={reference}><div><b>{referenceText(task)}</b><small>{t('Task', 'कार्य')} #{task.id}</small></div></td>
                <td data-label={stage}>{task.stageName}</td>
                <td data-label={received}>{formatDate(task.createdAt)}</td>
                {view === 'actioned' && <td data-label={actionedOn}>{formatDate(task.actionedAt || '')}</td>}
                <td data-label={status}><PeopleHubRequestStatus className={`task-status ${statusTone(taskStatus)}`} status={taskStatus} /></td>
                <td data-label={actionLabel}><button type="button" onClick={() => review(task)}>{view === 'pending' ? t('Process', 'समीक्षा करें') : t('View', 'देखें')}</button></td>
              </tr>
            })}
          </tbody>
        </table>
        {!rows.length && <div className="empty-work">{emptyTasks}</div>}
      </div>}
    </div>
    {enabled && selected && <PeopleHubBubble open onClose={() => { if (!busy) close() }}
      title={`${resourceName(selected.resourceType, t)} ${t('approval', 'की स्वीकृति')}`} icon="📋"
      subtitle={[referenceText(selected), selected.stageName].filter(Boolean).join(' · ')}
      footer={editing ? approvalActions : closeAction}>
      <div className="ph-bubble-approval-review">
        <PeopleHubRequestStatus className={`task-status-chip ${statusTone(selected.status || 'Pending')}`} status={selected.status || 'Pending'} />
        <TaskDetailView task={selected} rows={detailRows} />
        {remarks}
        {message && !completedAction && <p className="task-message error" role="alert">{message}</p>}
      </div>
    </PeopleHubBubble>}
    {!enabled && selected && <div className="task-modal-backdrop" onClick={close}>
      <section className="task-review task-modal" role="dialog" aria-modal="true" aria-label={t('Process workflow task', 'स्वीकृति कार्य की समीक्षा करें')} onClick={event => event.stopPropagation()}>
        <TaskModalHeader task={selected} rows={detailRows} onClose={close} />
        <TaskDetailView task={selected} rows={detailRows} />
        {remarks}
        <div className="task-actions">{editing ? approvalActions : closeAction}</div>
      </section>
    </div>}
  </section>
}

function TaskModalHeader({ task, rows, onClose }: { task: Task; rows: [string, string][]; onClose: () => void }) {
  const { enabled, t } = usePeopleHub()
  const expense = expenseApproval(task)
  const travel = travelApproval(task)
  const get = (name: string) => detailValue(rows, name)
  const leaveType = get('Leave Type')
  const leaveCode = get('Leave Code')
  const dateRange = get('Attendance Date') || rangeText(get('From Date'), get('To Date'))
  const days = get('Days')
  const status = (enabled ? task.status : '') || get('Status') || 'Pending'
  const actionedOn = task.actionedAt ? `${t('Actioned', 'कार्रवाई')} ${formatDate(task.actionedAt)}` : ''
  return <header className="task-modal-head">
    <div>
      <span className="eyebrow">{task.actionedAt ? t('Task history', 'कार्रवाई का इतिहास') : t('Process task', 'कार्य की समीक्षा')}</span>
      <h4>{resourceName(task.resourceType, t)} {t('approval', 'की स्वीकृति')}</h4>
      <p>{expense
        ? [expense.claimNumber, expense.employeeName, expense.expenseType, actionedOn].filter(Boolean).join(' / ')
        : travel
          ? [travel.requestNumber, travel.employeeName, travel.priority, actionedOn].filter(Boolean).join(' / ')
        : [get('Employee Name'), leaveType && `${leaveType}${leaveCode ? ` (${leaveCode})` : ''}`, dateRange, days && `${days} day${days === '1' ? '' : 's'}`, actionedOn].filter(Boolean).join(' / ')}</p>
    </div>
    <div className="task-modal-head-actions"><PeopleHubRequestStatus className={`task-status-chip ${statusTone(status)}`} status={status} /><button type="button" onClick={onClose}>{t('Close', 'बंद करें')}</button></div>
  </header>
}

function resourceName(value: string, t: (english: string, hindi: string) => string) {
  if (value === 'PayRun') return t('Payroll', 'पेरोल')
  if (value === 'LeaveRequest') return t('Leave', 'छुट्टी')
  if (value === 'AttendancePeriod') return t('Attendance Period', 'हाज़िरी की अवधि')
  if (value === 'AttendancePunch') return t('Attendance Punch', 'हाज़िरी पंच')
  if (value === 'AttendanceRegularization') return t('Attendance Regularization', 'हाज़िरी में सुधार')
  if (value === 'TravelRequest') return t('Travel Request', 'यात्रा आवेदन')
  if (value === 'ExpenseClaim') return t('Expense Claim', 'खर्च की प्रतिपूर्ति')
  return value.replace(/([A-Z])/g, ' $1').trim()
}

function TaskDetailView({ task, rows }: { task: Task; rows: [string, string][] }) {
  const { t } = usePeopleHub()
  const expense = expenseApproval(task)
  const travel = travelApproval(task)
  const reason = detailValue(rows, 'Reason')
  const visibleRows = rows.filter(([label]) => !['Id', 'Reference', 'Resource', 'Reason', 'Status', 'From Date', 'To Date', 'Leave Code', 'Leave Type', 'Days', 'Created At', 'Lines', 'Legs', 'Cities', 'Accommodation Details', 'Local Travel Details', 'Policy Validation Json'].includes(label))
  return <div className="task-detail-view">
    <div className="task-summary-band">
      <article><span>{t('Stage', 'चरण')}</span><b>{task.stageName}</b></article>
      <article><span>{t('Received', 'मिला')}</span><b>{formatDate(task.createdAt)}</b></article>
      <article><span>{task.resourceType === 'AttendancePunch' ? t('Attendance date', 'हाज़िरी की तारीख') : t('Date range', 'तारीखों की अवधि')}</span><b>{detailValue(rows, 'Attendance Date') || rangeText(detailValue(rows, 'From Date'), detailValue(rows, 'To Date')) || '-'}</b></article>
    </div>
    {reason && <section className="task-reason-block"><span>{t('Reason', 'कारण')}</span><p>{reason}</p></section>}
    {task.comment && <section className="task-reason-block"><span>{t('Your remarks', 'आपकी टिप्पणी')}</span><p>{task.comment}</p></section>}
    {expense && <ExpenseApprovalReview expense={expense} />}
    {travel && <TravelApprovalReview travel={travel} />}
    {!expense && !travel && <section className="task-detail-table">
      {visibleRows.map(([label, item]) => <div key={label}><span>{label}</span><b>{item}</b></div>)}
      {!visibleRows.length && !reason && <div><span>Details</span><b>No request details were recorded with this task.</b></div>}
    </section>}
  </div>
}

type TravelApprovalLeg = { fromLocation: string; toLocation: string; startDateTime: string; endDateTime: string; travelMode: string; travelClass: string; bookingAction: string; remarks: string }
type TravelApprovalStay = { city: string; checkInDateTime: string; checkOutDateTime: string; occupancy: string; roomPreference: string; bookingAction: string; remarks: string }
type TravelApprovalRide = { city: string; travelDateTime: string; fromLocation: string; toLocation: string; travelMode: string; bookingAction: string; remarks: string }
type TravelApproval = {
  requestNumber: string
  employeeName: string
  department: string
  designation: string
  purpose: string
  customer: string
  project: string
  costCenter: string
  travelType: string
  priority: string
  estimatedCost: number
  policyName: string
  remarks: string
  policyMessages: string[]
  legs: TravelApprovalLeg[]
  accommodationRequired: boolean
  localConveyanceRequired: boolean
  accommodationDetails: TravelApprovalStay[]
  localTravelDetails: TravelApprovalRide[]
}

function TravelApprovalReview({ travel }: { travel: TravelApproval }) {
  return <section className="expense-approval-review travel-approval-review" data-testid="travel-approval-review">
    <div className="expense-approval-context">
      <article><span>Employee</span><b>{travel.employeeName || '-'}</b><small>{[travel.department, travel.designation].filter(Boolean).join(' / ')}</small></article>
      <article><span>Purpose</span><b>{travel.purpose || '-'}</b><small>{[travel.customer, travel.project, travel.costCenter].filter(Boolean).join(' / ')}</small></article>
      <article><span>Policy</span><b>{travel.policyName || 'Applicable client policy'}</b><small>{[travel.travelType, travel.priority].filter(Boolean).join(' / ')}</small></article>
    </div>
    {travel.estimatedCost > 0 && <div className="expense-approval-kpis single"><article><span>Estimated trip cost</span><b>{money(travel.estimatedCost)}</b></article></div>}
    {!!travel.policyMessages.length && <div className="expense-policy-notes"><b>Policy review</b>{travel.policyMessages.map((message, index) => <p key={`${message}-${index}`}>{message}</p>)}</div>}
    <div className="expense-approval-lines" data-testid="travel-approval-legs">
      <div className="expense-approval-lines-head"><b>Travel itinerary</b><span>{travel.legs.length} leg{travel.legs.length === 1 ? '' : 's'}</span></div>
      {travel.legs.map((leg, index) => <article className="expense-approval-line" key={`${leg.fromLocation}-${leg.toLocation}-${index}`}>
        <div className="expense-line-title"><div><b>{leg.fromLocation || '-'} to {leg.toLocation || '-'}</b><span>{formatDate(leg.startDateTime)} - {formatDate(leg.endDateTime)}</span></div><span className="expense-policy-pill">{[leg.travelMode, leg.travelClass].filter(Boolean).join(' / ') || 'Travel leg'}</span></div>
        {leg.bookingAction && <div className="expense-policy-chips"><span>Travel Desk: {leg.bookingAction}</span></div>}
        {leg.remarks && <p className="expense-line-description">{leg.remarks}</p>}
      </article>)}
    </div>
    {(travel.accommodationRequired || travel.accommodationDetails.length > 0) && <div className="expense-approval-lines" data-testid="travel-approval-accommodation">
      <div className="expense-approval-lines-head"><b>Accommodation</b><span>{travel.accommodationDetails.length} stay{travel.accommodationDetails.length === 1 ? '' : 's'}</span></div>
      {travel.accommodationDetails.map((stay, index) => <article className="expense-approval-line" key={`${stay.city}-${stay.checkInDateTime}-${index}`}>
        <div className="expense-line-title"><div><b>{stay.city || 'Stay location'}</b><span>{formatDate(stay.checkInDateTime)} - {formatDate(stay.checkOutDateTime)}</span></div><span className="expense-policy-pill">{stay.occupancy || 'Accommodation'}</span></div>
        <div className="expense-policy-chips"><span>Travel Desk: {stay.bookingAction || 'Book by myself'}</span>{stay.roomPreference && <span>{stay.roomPreference}</span>}</div>
        {stay.remarks && <p className="expense-line-description">{stay.remarks}</p>}
      </article>)}
      {!travel.accommodationDetails.length && <article className="expense-approval-line"><p className="expense-line-description">Accommodation is required; no stay rows were provided.</p></article>}
    </div>}
    {(travel.localConveyanceRequired || travel.localTravelDetails.length > 0) && <div className="expense-approval-lines" data-testid="travel-approval-local-travel">
      <div className="expense-approval-lines-head"><b>Local travel</b><span>{travel.localTravelDetails.length} ride{travel.localTravelDetails.length === 1 ? '' : 's'}</span></div>
      {travel.localTravelDetails.map((ride, index) => <article className="expense-approval-line" key={`${ride.city}-${ride.travelDateTime}-${index}`}>
        <div className="expense-line-title"><div><b>{ride.fromLocation || ride.city || '-'} to {ride.toLocation || '-'}</b><span>{formatDate(ride.travelDateTime)}{ride.city ? ` / ${ride.city}` : ''}</span></div><span className="expense-policy-pill">{ride.travelMode || 'Local travel'}</span></div>
        {ride.bookingAction && <div className="expense-policy-chips"><span>Travel Desk: {ride.bookingAction}</span></div>}
        {ride.remarks && <p className="expense-line-description">{ride.remarks}</p>}
      </article>)}
      {!travel.localTravelDetails.length && <article className="expense-approval-line"><p className="expense-line-description">Local travel is required; no ride rows were provided.</p></article>}
    </div>}
    {travel.remarks && <section className="task-reason-block"><span>Employee remarks</span><p>{travel.remarks}</p></section>}
  </section>
}

function travelApproval(task: Task): TravelApproval | null {
  if (task.resourceType.toLowerCase() !== 'travelrequest') return null
  let raw: Record<string, unknown>
  try { raw = JSON.parse(task.payloadJson || '{}') as Record<string, unknown> } catch { return null }
  const legs = asArray(read(raw, 'legs')).length ? asArray(read(raw, 'legs')) : asArray(read(raw, 'cities'))
  const accommodationDetails = asArray(read(raw, 'accommodationDetails'))
  const localTravelDetails = asArray(read(raw, 'localTravelDetails'))
  const policyMessages = asArray(read(raw, 'policyValidationJson')).map(item => typeof item === 'string' ? item : String(read(asObject(item), 'message') || '')).filter(Boolean)
  return {
    requestNumber: text(read(raw, 'requestNumber')),
    employeeName: text(read(raw, 'employeeName')),
    department: text(read(raw, 'department')),
    designation: text(read(raw, 'designation')),
    purpose: text(read(raw, 'purpose')),
    customer: text(read(raw, 'customer')),
    project: text(read(raw, 'project')),
    costCenter: text(read(raw, 'costCenter')),
    travelType: text(read(raw, 'travelType')),
    priority: text(read(raw, 'priority')),
    estimatedCost: numeric(read(raw, 'estimatedCost')),
    policyName: text(read(raw, 'policyName')),
    remarks: text(read(raw, 'remarks')),
    policyMessages,
    legs: legs.map(item => {
      const leg = asObject(item)
      return {
        fromLocation: text(read(leg, 'fromLocation')),
        toLocation: text(read(leg, 'toLocation')),
        startDateTime: text(read(leg, 'startDateTime')),
        endDateTime: text(read(leg, 'endDateTime')),
        travelMode: text(read(leg, 'travelMode')),
        travelClass: text(read(leg, 'travelClass')),
        bookingAction: text(read(leg, 'bookingAction')),
        remarks: text(read(leg, 'remarks')),
      }
    }),
    accommodationRequired: Boolean(read(raw, 'accommodationRequired')),
    localConveyanceRequired: Boolean(read(raw, 'localConveyanceRequired')),
    accommodationDetails: accommodationDetails.map(item => {
      const stay = asObject(item)
      return {
        city: text(read(stay, 'city')),
        checkInDateTime: text(read(stay, 'checkInDateTime')),
        checkOutDateTime: text(read(stay, 'checkOutDateTime')),
        occupancy: text(read(stay, 'occupancy')),
        roomPreference: text(read(stay, 'roomPreference')),
        bookingAction: text(read(stay, 'bookingAction')),
        remarks: text(read(stay, 'remarks')),
      }
    }),
    localTravelDetails: localTravelDetails.map(item => {
      const ride = asObject(item)
      return {
        city: text(read(ride, 'city')),
        travelDateTime: text(read(ride, 'travelDateTime')),
        fromLocation: text(read(ride, 'fromLocation')),
        toLocation: text(read(ride, 'toLocation')),
        travelMode: text(read(ride, 'travelMode')),
        bookingAction: text(read(ride, 'bookingAction')),
        remarks: text(read(ride, 'remarks')),
      }
    }),
  }
}

type ExpenseApprovalLine = {
  id: number
  expenseDate: string
  categoryName: string
  vendorName: string
  location: string
  amount: number
  approvedAmount: number
  currency: string
  receiptAttached: boolean
  receiptFileName: string
  description: string
  cityCategory: string
  distanceKm: number
  dutyHours: number
  lodgingClaimed: boolean
  lodgingIncludesFood: boolean
  alternativeStay: boolean
  overnightStay: boolean
  entitlementLabel: string
  entitlementMessage: string
}

type ExpenseApproval = {
  claimNumber: string
  claimDate: string
  employeeName: string
  department: string
  designation: string
  expenseType: string
  purpose: string
  customer: string
  project: string
  costCenter: string
  currency: string
  totalClaimAmount: number
  totalApprovedAmount: number
  remarks: string
  policyMessages: string[]
  lines: ExpenseApprovalLine[]
}

function ExpenseApprovalReview({ expense }: { expense: ExpenseApproval }) {
  const difference = Math.max(0, expense.totalClaimAmount - expense.totalApprovedAmount)
  return <section className="expense-approval-review" data-testid="expense-approval-review">
    <div className="expense-approval-kpis">
      <article><span>Claimed amount</span><b>{money(expense.totalClaimAmount, expense.currency)}</b></article>
      <article className="eligible"><span>Eligible reimbursement</span><b>{money(expense.totalApprovedAmount, expense.currency)}</b></article>
      <article className={difference > 0 ? 'adjusted' : ''}><span>Policy adjustment</span><b>{money(difference, expense.currency)}</b></article>
    </div>
    <div className="expense-approval-context">
      <article><span>Employee</span><b>{expense.employeeName || '-'}</b><small>{[expense.department, expense.designation].filter(Boolean).join(' / ')}</small></article>
      <article><span>Purpose</span><b>{expense.purpose || '-'}</b><small>{[expense.customer, expense.project, expense.costCenter].filter(Boolean).join(' / ')}</small></article>
      <article><span>Claim</span><b>{expense.claimNumber || '-'}</b><small>{formatDate(expense.claimDate)}</small></article>
    </div>
    {!!expense.policyMessages.length && <div className="expense-policy-notes">
      <b>Policy review</b>
      {expense.policyMessages.map((message, index) => <p key={`${message}-${index}`}>{message}</p>)}
    </div>}
    <div className="expense-approval-lines" data-testid="expense-approval-lines">
      <div className="expense-approval-lines-head"><b>Expense lines</b><span>{expense.lines.length} item{expense.lines.length === 1 ? '' : 's'}</span></div>
      {expense.lines.map((line, index) => <article className="expense-approval-line" key={line.id || index} data-testid={`expense-approval-line-${index}`}>
        <div className="expense-line-title">
          <div><b>{line.categoryName || `Expense ${index + 1}`}</b><span>{formatDate(line.expenseDate)}{line.vendorName ? ` / ${line.vendorName}` : ''}</span></div>
          <span className={line.approvedAmount < line.amount ? 'expense-policy-pill adjusted' : 'expense-policy-pill'}>{line.entitlementLabel || 'Within policy'}</span>
        </div>
        <div className="expense-line-values">
          <span>Claimed <b>{money(line.amount, line.currency || expense.currency)}</b></span>
          <span>Eligible <b>{money(line.approvedAmount, line.currency || expense.currency)}</b></span>
          <span>Receipt <b>{line.receiptAttached ? line.receiptFileName || 'Attached' : 'Not attached'}</b></span>
          {line.location && <span>Location <b>{line.location}</b></span>}
        </div>
        <div className="expense-policy-chips">
          {line.cityCategory && <span>{line.cityCategory}</span>}
          {line.distanceKm > 0 && <span>{number(line.distanceKm)} km</span>}
          {line.dutyHours > 0 && <span>{number(line.dutyHours)} duty hours</span>}
          {line.lodgingClaimed && <span>Lodging claimed</span>}
          {line.lodgingIncludesFood && <span>Lodging includes food</span>}
          {line.alternativeStay && <span>Alternative stay</span>}
          {line.overnightStay && <span>Overnight stay</span>}
        </div>
        {line.entitlementMessage && <p className="expense-entitlement-message">{line.entitlementMessage}</p>}
        {line.description && <p className="expense-line-description">{line.description}</p>}
      </article>)}
    </div>
    {expense.remarks && <section className="task-reason-block"><span>Employee remarks</span><p>{expense.remarks}</p></section>}
  </section>
}

function expenseApproval(task: Task): ExpenseApproval | null {
  if (task.resourceType.toLowerCase() !== 'expenseclaim') return null
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(task.payloadJson || '{}') as Record<string, unknown>
  } catch {
    return null
  }
  const list = asArray(read(raw, 'lines'))
  const policyMessages = asArray(read(raw, 'policyValidationJson')).map(item => typeof item === 'string' ? item : String(read(asObject(item), 'message') || '')).filter(Boolean)
  return {
    claimNumber: text(read(raw, 'claimNumber')),
    claimDate: text(read(raw, 'claimDate')),
    employeeName: text(read(raw, 'employeeName')),
    department: text(read(raw, 'department')),
    designation: text(read(raw, 'designation')),
    expenseType: text(read(raw, 'expenseType')),
    purpose: text(read(raw, 'purpose')),
    customer: text(read(raw, 'customer')),
    project: text(read(raw, 'project')),
    costCenter: text(read(raw, 'costCenter')),
    currency: text(read(raw, 'currency')) || 'INR',
    totalClaimAmount: numeric(read(raw, 'totalClaimAmount')),
    totalApprovedAmount: numeric(read(raw, 'totalApprovedAmount')),
    remarks: text(read(raw, 'remarks')),
    policyMessages,
    lines: list.map(item => {
      const line = asObject(item)
      return {
        id: numeric(read(line, 'id')),
        expenseDate: text(read(line, 'expenseDate')),
        categoryName: text(read(line, 'categoryName')),
        vendorName: text(read(line, 'vendorName')),
        location: text(read(line, 'location')),
        amount: numeric(read(line, 'amount')),
        approvedAmount: numeric(read(line, 'approvedAmount')),
        currency: text(read(line, 'currency')),
        receiptAttached: Boolean(read(line, 'receiptAttached')),
        receiptFileName: text(read(line, 'receiptFileName')),
        description: text(read(line, 'description')),
        cityCategory: text(read(line, 'cityCategory')),
        distanceKm: numeric(read(line, 'distanceKm')),
        dutyHours: numeric(read(line, 'dutyHours')),
        lodgingClaimed: Boolean(read(line, 'lodgingClaimed')),
        lodgingIncludesFood: Boolean(read(line, 'lodgingIncludesFood')),
        alternativeStay: Boolean(read(line, 'alternativeStay')),
        overnightStay: Boolean(read(line, 'overnightStay')),
        entitlementLabel: text(read(line, 'entitlementLabel')),
        entitlementMessage: text(read(line, 'entitlementMessage')),
      }
    }),
  }
}

function read(source: Record<string, unknown>, key: string) {
  const match = Object.keys(source).find(item => item.toLowerCase() === key.toLowerCase())
  return match ? source[match] : undefined
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function text(value: unknown) { return value === null || value === undefined ? '' : String(value) }
function numeric(value: unknown) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0 }
function number(value: number) { return value.toLocaleString('en-IN', { maximumFractionDigits: 2 }) }
function money(value: number, currency = 'INR') {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: currency || 'INR', maximumFractionDigits: 2 }).format(value)
}

function detailValue(rows: [string, string][], name: string) {
  return rows.find(([label]) => label.toLowerCase() === name.toLowerCase())?.[1] || ''
}

function rangeText(from: string, to: string) {
  if (from && to) return from === to ? from : `${from} - ${to}`
  return from || to
}

function referenceText(task: Task) {
  if (task.resourceType === 'AttendancePunch' || task.resourceType === 'AttendanceRegularization') {
    const rows = taskDetails(task)
    const employee = detailValue(rows, 'Employee Name') || detailValue(rows, 'Employee Code')
    if (employee) return [employee, detailValue(rows, 'Attendance Date') || detailValue(rows, 'From Date')].filter(Boolean).join(' · ')
  }
  if (task.resourceType === 'PayRun') return `PayRun #${task.resourceId}`
  if (task.resourceType === 'LeaveRequest') return `Leave request #${task.resourceId}`
  return `${task.resourceType} #${task.resourceId}`
}

function taskDetails(task: Task) {
  const rows: [string, string][] = [['Resource', task.resourceType], ['Reference', task.resourceId]]
  try {
    const data = JSON.parse(task.payloadJson || '{}') as Record<string, unknown>
    Object.entries(data).forEach(([key, value]) => {
      if (task.resourceType === 'AttendancePeriod' && !['employeeCode', 'employeeName', 'month', 'workLocation', 'designation', 'department', 'piName', 'dateOfJoining', 'isActive', 'presentDays', 'payableDays', 'projectReference', 'projectRollVerified'].includes(key)) return
      if (['AttendancePunch', 'AttendanceRegularization'].includes(task.resourceType) && ['clientId', 'employeeId', 'checkInId', 'checkOutId'].includes(key.charAt(0).toLowerCase() + key.slice(1))) return
      if (value === null || value === undefined || value === '') return
      const stamp = task.resourceType === 'AttendancePunch' && ['checkIn', 'checkOut'].includes(key) && typeof value === 'string'
      rows.push([label(key), stamp ? value.replace('T', ' ').slice(0, 16) : formatValue(value)])
    })
  } catch {
    if (task.payloadJson) rows.push(['Payload', task.payloadJson])
  }
  return rows
}

function label(value: string) {
  return value.replace(/([A-Z])/g, ' $1').replace(/[_-]+/g, ' ').replace(/^./, char => char.toUpperCase()).trim()
}

function formatValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return value.toLocaleString('en-IN')
  if (typeof value === 'object') return JSON.stringify(value)
  const text = String(value)
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text
}

function formatDate(value: string) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value || '-'
  const day = String(date.getDate()).padStart(2, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const year = date.getFullYear()
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return `${day}-${month}-${year} ${hour}:${minute}`
}

function statusTone(status: string) {
  const clean = status.toLowerCase()
  if (clean.includes('approved')) return 'approved'
  if (clean.includes('reject')) return 'rejected'
  if (clean.includes('sent')) return 'sent-back'
  return ''
}
