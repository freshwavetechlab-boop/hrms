import { Alert, Button, DatePicker, Input, Modal, Select, Spin } from 'antd'
import { TeamOutlined, VideoCameraOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { getJsonResult } from '../../services/apiClient'
import { canScheduleRoom, externalInterviewDestination, frevoInterviewDestination, interviewPanelContact, isFrevoInterview } from '../../services/interviewDelivery'
import { getInternalInterviewCapabilities } from '../../services/internalInterviewService'
import { interviewNow, interviewWindow } from '../../services/quickInterviewTime'
import { saveInterview } from '../../services/recruitmentTalentService'
import { getEmployeeManagerUsers } from '../../services/settingsService'
import type { RecruitmentApplicationListRow, RecruitmentInterview, RecruitmentInterviewSchedulingContext, WorkflowApprover } from '../../types/payroll'
import { useAuthSession } from '../AuthGate'
import RecruitmentInterviewEditor from '../RecruitmentInterviewEditor'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import InterviewCandidateEmail from './InterviewCandidateEmail'
import InterviewPanelSelect, { InterviewPanelMember } from './InterviewPanelSelect'
import RecruitmentQEditField, { RecruitmentQEditIssues } from './RecruitmentQEditField'
import RecruitmentQFilterLabel from './RecruitmentQFilterLabel'

type ScheduleContext = RecruitmentInterviewSchedulingContext & {
  defaultPanelUserIds?: number[]; activeInterviewId?: number; activeInternalRoom?: boolean; schedulingMessage?: string
}
type Props = {
  row: RecruitmentApplicationListRow
  interview?: RecruitmentInterview
  initialMode?: 'schedule' | 'decision'
  canSchedule: boolean
  onClose: () => void
  onChanged: () => void
  onPendingChange: (state: { dirty: boolean; busy: boolean }) => void
}
const modes = [{ label: 'External video link', value: 'Virtual' }, { label: 'In person', value: 'Face-to-Face' }, { label: 'Phone', value: 'Telephonic' }]
const outcomes = [{ value: 'Selected', label: 'Passed' }, { value: 'Rejected', label: 'Did not pass' }, { value: 'On Hold', label: 'On hold' }]
const format = 'YYYY-MM-DDTHH:mm:ss'
type InterviewField = 'round' | 'start' | 'end' | 'mode' | 'panel' | 'location' | 'result' | 'feedback'
const dropdownLabels: Partial<Record<InterviewField, Pick<ComponentProps<typeof RecruitmentQFilterLabel>, 'kind' | 'icon'>>> = {
  mode: { kind: 'steps', icon: <VideoCameraOutlined /> },
  panel: { kind: 'manager', icon: <TeamOutlined /> },
  result: { kind: 'status' },
}

export default function RecruitmentQInterview({ row, interview, initialMode, canSchedule, onClose, onChanged, onPendingChange }: Props) {
  const session = useAuthSession()
  const navigate = useNavigate()
  const [roomAvailable, setRoomAvailable] = useState(false)
  const [roomSelected, setRoomSelected] = useState(() => Boolean(interview && isFrevoInterview(interview.mode, interview.locationOrLink)))
  const [people, setPeople] = useState<WorkflowApprover[]>([])
  const [context, setContext] = useState<ScheduleContext | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [error, setError] = useState('')
  const [start, setStart] = useState<Dayjs | null>(interview ? dayjs(interview.scheduledStart) : null)
  const [end, setEnd] = useState<Dayjs | null>(interview ? dayjs(interview.scheduledEnd) : null)
  const [mode, setMode] = useState(interview?.mode || 'Virtual')
  const [location, setLocation] = useState(externalInterviewDestination(interview?.locationOrLink || ''))
  const [panel, setPanel] = useState<number[]>(interview?.panelUserIds ?? [])
  const [round, setRound] = useState(interview?.roundCode || 'Round 1')
  const [native, setNative] = useState<'edit' | 'feedback' | null>(initialMode === 'schedule' ? 'edit' : null)
  const [result, setResult] = useState('')
  const [feedback, setFeedback] = useState('')
  const [activeField, setActiveField] = useState<InterviewField | undefined>(initialMode === 'decision' ? 'result' : undefined)

  useEffect(() => {
    if (!canSchedule || native) return
    let active = true
    void getInternalInterviewCapabilities().then(value => { if (active) setRoomAvailable(canScheduleRoom(value)) })
    return () => { active = false }
  }, [canSchedule, native, row.clientId])

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, loader: false, toast: false as const }
    void Promise.all([interview ? null : getJsonResult<ScheduleContext | null>(`/api/recruitment/interviews/scheduling-context/${row.id}?quickSchedule=true`, null, options), getEmployeeManagerUsers(options)])
      .then(([response, users]) => {
        if (controller.signal.aborted) return
        const scoped = users.filter(user => user.clientId == null || user.clientId === row.clientId)
        const schedule = response?.data ?? null
        setPeople(scoped); setContext(schedule)
        if (!interview) {
          const [from, until] = interviewWindow(interviewNow(schedule?.timeZoneId))
          setStart(from); setEnd(until)
          const readyRound = schedule?.roundPlan?.rounds.find(item => item.canSchedule)
          setRound(readyRound?.name || schedule?.roundCode || 'Round 1')
          const seeded = schedule?.defaultPanelUserIds?.filter(id => scoped.some(user => user.id === id)) || []
          const preferred = scoped.find(user => user.id === row.recruiterUserId) ?? scoped.find(user => user.id === session?.user.id)
          setPanel(seeded.length ? seeded : preferred ? [preferred.id] : scoped.length === 1 ? [scoped[0].id] : [])
          if (!schedule) setError(response?.error || 'Interview settings could not be loaded.')
        }
      }).catch(() => { if (!controller.signal.aborted) setError('Interview settings could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [interview, row.clientId, row.id, row.recruiterUserId, session?.user.id])

  useEffect(() => { if (!native) onPendingChange({ dirty, busy }) }, [dirty, busy, native, onPendingChange])

  const minPanel = interview?.minimumPanelCount || context?.minimumPanelCount || 1
  const deciding = Boolean(result)
  const existingSession = Boolean(interview && isFrevoInterview(interview.mode, interview.locationOrLink))
  const allowReschedule = !interview || !interview.isPipelineManaged || interview.allowReschedule
  const savedStart = interview?.scheduledStart
  const scheduleChanged = Boolean(interview && start && end && (!start.isSame(dayjs(savedStart)) || !end.isSame(dayjs(interview.scheduledEnd))))
  const roundType = context?.roundPlan?.rounds.find(item => item.name === round && item.canSchedule)?.interviewType
  const locked = Boolean(interview?.status === 'Completed' || context?.schedulingMessage)
  const timeIssue = !start?.isValid() || !end?.isValid() ? 'Choose both times.'
    : !end.isAfter(start) ? 'End time must be after start time.'
      : (!interview || scheduleChanged) && !end.isAfter(interviewNow(context?.timeZoneId || interview?.timeZoneId)) ? 'Choose an end time in the future.' : undefined
  const roundIssue = !round.trim() ? 'Enter the interview round.' : undefined
  const panelIssue = panel.length < minPanel ? `Choose at least ${minPanel} ${minPanel === 1 ? 'interviewer' : 'interviewers'}.` : undefined
  const disableSave = loading || locked || Boolean(timeIssue || roundIssue || panelIssue)
    || (roomSelected && !existingSession && (!roomAvailable || deciding))
    || (!interview && !context) || (deciding ? !interview?.canRecordDecision : !canSchedule || existingSession)

  async function save() {
    if (disableSave || !start || !end || busy) return
    setBusy(true); setError('')
    try {
      const schedule = start.format(format)
      const response = await saveInterview({
        ...interview,
        quickSchedule: true,
        applicationId: row.id, roundCode: round.trim(), interviewType: roundType || interview?.interviewType || context?.interviewType || 'Technical',
        scheduledStart: scheduleChanged || !savedStart ? schedule : savedStart,
        scheduledEnd: scheduleChanged || !interview ? end.format(format) : interview.scheduledEnd,
        mode, locationOrLink: roomSelected ? frevoInterviewDestination : externalInterviewDestination(location.trim()), panelUserIds: panel,
        decisionApproverUserId: interview?.decisionApproverUserId ?? panel[0],
        timeZoneId: interview?.timeZoneId || context?.timeZoneId || 'Asia/Kolkata',
        status: deciding ? 'Completed' : scheduleChanged ? 'Rescheduled' : interview?.status || 'Scheduled',
        result: result || interview?.result || 'Pending', overallFeedback: feedback.trim() || interview?.overallFeedback || '',
      })
      if (!response.ok || !response.data) { setError(response.error || 'Interview could not be saved.'); return }
      onChanged(); onClose()
      if (roomSelected && !deciding && response.data.id) navigate(`/recruitment/interview-session/${response.data.id}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Interview could not be saved.')
    } finally { setBusy(false) }
  }

  if (native === 'feedback' && interview) return <RecruitmentInterviewEditor mode="feedback" presentation="q" open applications={[row]} panelUsers={people}
    interview={interview} readOnly={locked} onPendingChange={onPendingChange} onClose={() => setNative(null)} onSaved={() => { onChanged(); onClose() }} />
  if (native === 'edit' && interview) return <RecruitmentInterviewEditor mode="schedule" presentation="q" open applications={[row]} panelUsers={people}
    interview={interview} initialApplicationId={row.id} onPendingChange={onPendingChange}
    onClose={initialMode === 'schedule' ? onClose : () => setNative(null)} onSaved={() => { onChanged(); onClose() }} />

  const close = () => { if (!busy) { if (dirty) setConfirmClose(true); else onClose() } }
  const schedulingLocked = !canSchedule || locked || existingSession || !!interview?.roomClosed
  const dateLocked = schedulingLocked || !allowReschedule
  const roundLocked = schedulingLocked || Boolean(context?.isPipelineManaged) || Boolean(interview)
  const panelLabel = panel.length ? panel.map(id => {
    const user = people.find(person => person.id === id)
    const contact = interviewPanelContact(user ?? { displayName: interview?.panelFeedbackStatus?.find(person => person.userId === id)?.displayName })
    return <InterviewPanelMember key={id} {...contact} />
  }) : undefined
  const editField = (field: InterviewField, label: string, value: ReactNode, input: ReactNode, disabled = false, issue?: string, wide = false) => {
    const labelProps = dropdownLabels[field]
    return <RecruitmentQEditField label={label}
      labelContent={labelProps && <RecruitmentQFilterLabel {...labelProps}>{label}</RecruitmentQFilterLabel>}
      value={value} disabled={disabled || busy || loading} error={issue} wide={wide}
      open={interview ? activeField === field : undefined} initiallyOpen={!interview && !disabled}
      onOpenChange={open => setActiveField(open ? field : undefined)}>{input}</RecruitmentQEditField>
  }
  const issues = [
    ...(timeIssue ? [{ label: 'Date and time', message: timeIssue, fix: dateLocked ? undefined : () => setActiveField('start') }] : []),
    ...(roundIssue ? [{ label: 'Round', message: roundIssue, fix: roundLocked ? undefined : () => setActiveField('round') }] : []),
    ...(panelIssue ? [{ label: 'Interview panel', message: panelIssue, fix: schedulingLocked ? undefined : () => setActiveField('panel') }] : []),
  ]
  return <><RecruitmentQEditorDrawer title={initialMode === 'decision' ? 'Record final decision' : interview ? 'Edit interview' : 'Plan interview'} eyebrow={row.applicationCode || undefined}
    description={<>{[row.candidateName, row.positionTitle].filter(Boolean).join(' · ')}<InterviewCandidateEmail row={row} /></>} width="min(650px, 100vw)" open
    onClose={close} closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<div className="recruitment-q-editor-footer">
      <Button onClick={close} disabled={busy}>Cancel</Button>
      {context?.schedulingMessage ? (context.activeInternalRoom && <Button type="primary" onClick={() => navigate(`/recruitment/interview-session/${context.activeInterviewId}`)}>Open existing room</Button>)
        : <Button type="primary" loading={busy} disabled={disableSave} onClick={() => void save()}>{deciding ? 'Save decision' : 'Save interview'}</Button>}
    </div>}>
    {error && <Alert type="error" showIcon message={error} />}
    {context?.schedulingMessage ? <Alert type="info" showIcon message={context.schedulingMessage} /> : <Spin spinning={loading}><div className="recruitment-q-editor-stack">
      {interview && <RecruitmentQEditIssues issues={issues} />}
      {initialMode === 'decision' && interview && <Alert type="info" showIcon
        message={'Decision approver · ' + (interview.decisionApproverName || 'Unassigned')}
        description="Panel feedback is a recommendation. Saving this final decision can move this application to the next stage or mark it as not selected." />}
      <section className="recruitment-q-editor-section"><h3>Round and timing</h3><div className="recruitment-q-editor-grid">
        {editField('round', 'Round', round, <Input aria-label="Round" value={round} disabled={roundLocked || busy || loading}
          onChange={event => { setRound(event.target.value); setDirty(true) }} />, roundLocked, roundIssue)}
        <div className="recruitment-q-time-zone">Time zone · {context?.timeZoneId || interview?.timeZoneId || 'Asia/Kolkata'}</div>
        {editField('start', 'Start time', start?.format('DD MMM YYYY, h:mm A'),
          <DatePicker aria-label="Start time" value={start} showTime={{ format: 'HH:mm' }} format="DD MMM YYYY HH:mm" disabled={dateLocked || busy || loading}
            onChange={value => { setStart(value); setEnd(value ? interviewWindow(value, true)[1] : null); setDirty(true) }} />, dateLocked)}
        {editField('end', 'End time', end?.format('DD MMM YYYY, h:mm A'),
          <DatePicker aria-label="End time" value={end} showTime={{ format: 'HH:mm' }} format="DD MMM YYYY HH:mm" disabled={dateLocked || busy || loading}
            onChange={value => { setEnd(value); setDirty(true) }} />, dateLocked, dirty ? timeIssue : undefined)}
      </div></section>
      <section className="recruitment-q-editor-section"><h3>Meeting and panel</h3><div className="recruitment-q-editor-grid">
        {editField('mode', 'Meeting format', roomSelected ? 'FrevMeet room' : modes.find(item => item.value === mode)?.label || mode,
          <Select aria-label="Meeting format" value={roomSelected ? 'room' : mode}
            options={[{ value: 'room', label: 'FrevMeet room', disabled: !roomAvailable }, ...modes]}
            disabled={schedulingLocked || busy || loading} onChange={value => {
              const nextMode = value === 'room' ? 'Virtual' : value
              if (nextMode !== mode) setLocation('')
              setMode(nextMode); setRoomSelected(value === 'room'); setDirty(true)
            }} />, schedulingLocked)}
        {editField('panel', 'Interview panel', panelLabel, <InterviewPanelSelect people={people} value={panel}
          disabled={schedulingLocked || busy || loading}
          onChange={value => { setPanel(value); setDirty(true) }} />, schedulingLocked, (interview || dirty) ? panelIssue : undefined)}
        {roomSelected ? <Alert type="info" showIcon message={existingSession ? 'Frevo One interview room' : 'Save to set up one room for the candidate and the selected panel. Send invitations from the room.'} />
          : editField('location', mode === 'Virtual' ? 'Meeting link' : 'Venue / phone', location || undefined,
          <Input aria-label={mode === 'Virtual' ? 'Meeting link' : 'Venue / phone'} value={location} disabled={schedulingLocked || busy || loading}
            onChange={event => { setLocation(event.target.value); setDirty(true) }} />, schedulingLocked, undefined, true)}
      </div></section>
      {mode === 'Virtual' && canSchedule && !roomAvailable && !roomSelected && !loading &&
        <small>FrevMeet rooms are unavailable. You can still use an external meeting link.</small>}
      {interview?.canRecordDecision && !locked && <section className="recruitment-q-editor-section"><h3>Interview outcome</h3><div className="recruitment-q-editor-grid">
        {editField('result', 'Result', outcomes.find(item => item.value === (result || interview.result))?.label || interview.result,
          <Select aria-label="Result" value={result || undefined} allowClear disabled={busy || loading}
            onChange={value => { setResult(value || ''); setDirty(true) }} options={outcomes} />)}
        {deciding && editField('feedback', 'Feedback', feedback || interview.overallFeedback,
          <Input.TextArea aria-label="Feedback" value={feedback} disabled={busy || loading}
            onChange={event => { setFeedback(event.target.value); setDirty(true) }} rows={3} />, false, undefined, true)}
      </div></section>}
    </div></Spin>}
    {interview && <div className="recruitment-q-editor-footer"><Button onClick={() => setNative('feedback')}>Panel feedback</Button>
      {canSchedule && !locked && <Button type="link" onClick={() => setNative('edit')}>Interview options</Button>}</div>}
  </RecruitmentQEditorDrawer>
  {confirmClose && <Modal open centered title="Discard interview changes?" className="recruitment-q-modal" okText="Discard changes" cancelText="Keep editing"
    onOk={onClose} onCancel={() => setConfirmClose(false)} />}</>
}
