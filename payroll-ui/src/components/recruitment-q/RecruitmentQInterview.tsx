import { Alert, Button, DatePicker, Input, Modal, Select, Spin } from 'antd'
import { TeamOutlined, VideoCameraOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { getJsonResult } from '../../services/apiClient'
import { isFrevoInterview } from '../../services/interviewDelivery'
import { saveInterview } from '../../services/recruitmentTalentService'
import { getEmployeeManagerUsers } from '../../services/settingsService'
import type { RecruitmentApplicationListRow, RecruitmentInterview, RecruitmentInterviewSchedulingContext, WorkflowApprover } from '../../types/payroll'
import { useAuthSession } from '../AuthGate'
import RecruitmentInterviewEditor from '../RecruitmentInterviewEditor'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQEditField, { RecruitmentQEditIssues } from './RecruitmentQEditField'
import RecruitmentQFilterLabel from './RecruitmentQFilterLabel'

type ScheduleContext = RecruitmentInterviewSchedulingContext & { defaultPanelUserIds?: number[] }
type Props = {
  row: RecruitmentApplicationListRow
  interview?: RecruitmentInterview
  initialMode?: 'schedule' | 'decision'
  canSchedule: boolean
  onClose: () => void
  onChanged: () => void
  onPendingChange: (state: { dirty: boolean; busy: boolean }) => void
}
const modes = [{ label: 'Video', value: 'Virtual' }, { label: 'In person', value: 'Face-to-Face' }, { label: 'Phone', value: 'Telephonic' }]
const outcomes = [{ value: 'Selected', label: 'Passed' }, { value: 'Rejected', label: 'Did not pass' }, { value: 'On Hold', label: 'On hold' }]
const format = 'YYYY-MM-DDTHH:mm:ss'
type InterviewField = 'round' | 'start' | 'mode' | 'panel' | 'location' | 'result' | 'feedback'
const dropdownLabels: Partial<Record<InterviewField, Pick<ComponentProps<typeof RecruitmentQFilterLabel>, 'kind' | 'icon'>>> = {
  mode: { kind: 'steps', icon: <VideoCameraOutlined /> },
  panel: { kind: 'manager', icon: <TeamOutlined /> },
  result: { kind: 'status' },
}

export default function RecruitmentQInterview({ row, interview, initialMode, canSchedule, onClose, onChanged, onPendingChange }: Props) {
  const session = useAuthSession()
  const [people, setPeople] = useState<WorkflowApprover[]>([])
  const [context, setContext] = useState<ScheduleContext | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [error, setError] = useState('')
  const [start, setStart] = useState<Dayjs | null>(interview ? dayjs(interview.scheduledStart) : null)
  const [mode, setMode] = useState(interview?.mode || 'Virtual')
  const [location, setLocation] = useState(interview?.locationOrLink || '')
  const [panel, setPanel] = useState<number[]>(interview?.panelUserIds ?? [])
  const [round, setRound] = useState(interview?.roundCode || 'Round 1')
  const [native, setNative] = useState<'edit' | 'feedback' | null>(initialMode === 'schedule' ? 'edit' : null)
  const [result, setResult] = useState('')
  const [feedback, setFeedback] = useState('')
  const [activeField, setActiveField] = useState<InterviewField | undefined>(initialMode === 'decision' ? 'result' : undefined)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, loader: false, toast: false as const }
    void Promise.all([interview ? null : getJsonResult<ScheduleContext | null>(`/api/recruitment/interviews/scheduling-context/${row.id}`, null, options), getEmployeeManagerUsers(options)])
      .then(([response, users]) => {
        if (controller.signal.aborted) return
        const scoped = users.filter(user => user.clientId == null || user.clientId === row.clientId)
        const schedule = response?.data ?? null
        setPeople(scoped); setContext(schedule)
        if (!interview) {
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
  const scheduleChanged = Boolean(interview && start && !start.isSame(dayjs(savedStart)))
  const roundType = context?.roundPlan?.rounds.find(item => item.name === round && item.canSchedule)?.interviewType
  const locked = Boolean(interview?.status === 'Completed')
  const timeIssue = !start?.isValid() ? 'Choose the interview date and time.' : undefined
  const roundIssue = !round.trim() ? 'Enter the interview round.' : undefined
  const panelIssue = panel.length < minPanel ? `Choose at least ${minPanel} ${minPanel === 1 ? 'interviewer' : 'interviewers'}.` : undefined
  const disableSave = loading || locked || Boolean(timeIssue || roundIssue || panelIssue)
    || (!interview && !context) || (deciding ? !interview?.canRecordDecision : !canSchedule || existingSession)

  async function save() {
    if (disableSave || !start || busy) return
    setBusy(true); setError('')
    try {
      const schedule = start.format(format)
      const duration = Math.max(1, interview?.defaultDurationMinutes || context?.defaultDurationMinutes || 30)
      const response = await saveInterview({
        ...interview,
        applicationId: row.id, roundCode: round.trim(), interviewType: roundType || interview?.interviewType || context?.interviewType || 'Technical',
        scheduledStart: scheduleChanged || !savedStart ? schedule : savedStart,
        scheduledEnd: scheduleChanged || !interview ? start.add(duration, 'minute').format(format) : interview.scheduledEnd,
        mode, locationOrLink: location.trim(), panelUserIds: panel,
        decisionApproverUserId: interview?.decisionApproverUserId ?? panel[0],
        timeZoneId: interview?.timeZoneId || context?.timeZoneId || 'Asia/Kolkata',
        status: deciding ? 'Completed' : scheduleChanged ? 'Rescheduled' : interview?.status || 'Scheduled',
        result: result || interview?.result || 'Pending', overallFeedback: feedback.trim() || interview?.overallFeedback || '',
      })
      if (!response.ok || !response.data) { setError(response.error || 'Interview could not be saved.'); return }
      onChanged(); onClose()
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
  const schedulingLocked = !canSchedule || locked || existingSession
  const dateLocked = schedulingLocked || !allowReschedule
  const roundLocked = schedulingLocked || Boolean(context?.isPipelineManaged) || Boolean(interview)
  const panelSummary = panel.map(id => {
    const user = people.find(person => person.id === id)
    return user?.displayName || user?.email || interview?.panelFeedbackStatus?.find(person => person.userId === id)?.displayName
  })
  const panelLabel = panelSummary.every(Boolean) ? panelSummary.join(', ') : `${panel.length} ${panel.length === 1 ? 'interviewer' : 'interviewers'}`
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
  return <><RecruitmentQEditorDrawer title={interview ? 'Edit interview' : 'Plan interview'} eyebrow={row.applicationCode || undefined}
    description={[row.candidateName, row.positionTitle].filter(Boolean).join(' · ')} width="min(650px, 100vw)" open
    onClose={close} closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<div className="recruitment-q-editor-footer">
      <Button onClick={close} disabled={busy}>Cancel</Button>
      <Button type="primary" loading={busy} disabled={disableSave} onClick={() => void save()}>{deciding ? 'Save decision' : 'Save interview'}</Button>
    </div>}>
    {error && <Alert type="error" showIcon message={error} />}
    <Spin spinning={loading}><div className="recruitment-q-editor-stack">
      {interview && <RecruitmentQEditIssues issues={issues} />}
      <section className="recruitment-q-editor-section"><h3>Round and timing</h3><div className="recruitment-q-editor-grid">
        {editField('round', 'Round', round, <Input aria-label="Round" value={round} disabled={roundLocked || busy || loading}
          onChange={event => { setRound(event.target.value); setDirty(true) }} />, roundLocked, roundIssue)}
        {editField('start', 'Date and time', start?.isValid() ? start.format('DD MMM YYYY, h:mm A') : 'Not scheduled',
          <DatePicker aria-label="Date and time" value={start} showTime format="DD MMM YYYY HH:mm" disabled={dateLocked || busy || loading}
            onChange={value => { setStart(value); setDirty(true) }} />, dateLocked, (interview || dirty) ? timeIssue : undefined)}
      </div></section>
      <section className="recruitment-q-editor-section"><h3>Meeting and panel</h3><div className="recruitment-q-editor-grid">
        {editField('mode', 'Meeting format', modes.find(item => item.value === mode)?.label || mode,
          <Select aria-label="Meeting format" value={mode} options={modes} disabled={schedulingLocked || busy || loading}
            onChange={value => { setMode(value); setLocation(''); setDirty(true) }} />, schedulingLocked)}
        {editField('panel', 'Interview panel', panelLabel, <Select aria-label="Interviewers" mode="multiple" showSearch optionFilterProp="label" value={panel}
          disabled={schedulingLocked || busy || loading} options={people.map(user => ({ value: user.id, label: user.displayName || user.email }))}
          onChange={value => { setPanel(value); setDirty(true) }} />, schedulingLocked, (interview || dirty) ? panelIssue : undefined)}
        {editField('location', mode === 'Virtual' ? 'Meeting link' : 'Venue / phone', location || undefined,
          <Input aria-label={mode === 'Virtual' ? 'Meeting link' : 'Venue / phone'} value={location} disabled={schedulingLocked || busy || loading}
            onChange={event => { setLocation(event.target.value); setDirty(true) }} />, schedulingLocked, undefined, true)}
      </div></section>
      {interview?.canRecordDecision && !locked && <section className="recruitment-q-editor-section"><h3>Interview outcome</h3><div className="recruitment-q-editor-grid">
        {editField('result', 'Result', outcomes.find(item => item.value === (result || interview.result))?.label || interview.result,
          <Select aria-label="Result" value={result || undefined} allowClear disabled={busy || loading}
            onChange={value => { setResult(value || ''); setDirty(true) }} options={outcomes} />)}
        {deciding && editField('feedback', 'Feedback', feedback || interview.overallFeedback,
          <Input.TextArea aria-label="Feedback" value={feedback} disabled={busy || loading}
            onChange={event => { setFeedback(event.target.value); setDirty(true) }} rows={3} />, false, undefined, true)}
      </div></section>}
    </div></Spin>
    {interview && <div className="recruitment-q-editor-footer"><Button onClick={() => setNative('feedback')}>Panel feedback</Button>
      {canSchedule && !locked && <Button type="link" onClick={() => setNative('edit')}>Interview options</Button>}</div>}
  </RecruitmentQEditorDrawer>
  {confirmClose && <Modal open centered title="Discard interview changes?" className="recruitment-q-modal" okText="Discard changes" cancelText="Keep editing"
    onOk={onClose} onCancel={() => setConfirmClose(false)} />}</>
}
