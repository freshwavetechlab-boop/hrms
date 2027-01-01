import { useEffect, useId, useRef, useState } from 'react'
import { FileTextOutlined, MinusOutlined, PlusOutlined, VideoCameraOutlined } from '@ant-design/icons'
import type { InternalInterviewConfiguration, InternalInterviewContext, InterviewQuestion, QuestionFormat } from '../types/internalInterviews'
import { checkInterviewCapture, configureInternalInterview, getInternalInterviewCapabilities, getInterviewQuestions, getStudioPlan } from '../services/internalInterviewService'
import { belongsToJob, formatIssue, interviewLevels, issueAt, matchesFormat, questionFormats, roomConfiguration, usablePlan } from '../services/interviewStudioDraft'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import InterviewRoomBank from './InterviewRoomBank'
import InterviewRoundQuestions from './InterviewRoundQuestions'
import './InterviewRoomSetup.css'

type Props = {
  context: InternalInterviewContext
  initial?: Partial<InternalInterviewConfiguration>
  savedRound?: InterviewQuestion[]
  bankOnly?: boolean
  speechEnabled?: boolean
  onSaved: () => void
}

export default function InternalInterviewSetup(props: Props) {
  const { clientId, positionId, interviewId } = props.context
  return <RoomSetup key={[clientId, positionId, interviewId, !!props.bankOnly].join(':')} {...props} />
}

function LimitField({ label, min, max, value, step, hint, onChange }: {
  label: string; min: number; max: number; value: number; step: number; hint: string; onChange: (value: number) => void
}) {
  const id = useId()
  const adjust = (delta: number) => onChange(Math.max(min, Math.min(max, value + delta)))
  return <div className="ir-limit">
    <label htmlFor={id}>{label}</label>
    <div className="ir-stepper">
      <button type="button" aria-label={`Decrease ${label} by ${step}`} disabled={value <= min} onClick={() => adjust(-step)}><MinusOutlined /></button>
      <input id={id} type="number" inputMode="numeric" required min={min} max={max} value={value || ''}
        aria-describedby={id + '-hint'} onChange={e => onChange(Number(e.target.value))} />
      <button type="button" aria-label={`Increase ${label} by ${step}`} disabled={value >= max} onClick={() => adjust(step)}><PlusOutlined /></button>
    </div>
    <small id={id + '-hint'}>{Number.isInteger(value) && value >= min && value <= max
      ? hint : `Enter a whole number from ${min} to ${max}.`}</small>
  </div>
}

function CaptureSwitch({ recording = false, enabled, onChange }: {
  recording?: boolean; enabled: boolean; onChange: (enabled: boolean) => void
}) {
  const label = recording ? 'Recording' : 'Room transcript'
  const id = useId()
  return <button type="button" className="ir-capture" role="switch" aria-label={label} aria-describedby={id}
    aria-checked={enabled} onClick={() => onChange(!enabled)}>
    <span className="ir-capture-icon" aria-hidden="true">{recording ? <VideoCameraOutlined /> : <FileTextOutlined />}</span>
    <span><strong>{label}</strong><small id={id}>{recording ? 'Audio, video and shared screens' : 'Full conversation in text with FrevSpeech'}</small></span>
    <span className="ir-switch-state" aria-hidden="true">{enabled ? 'On' : 'Off'}<span /></span>
  </button>
}

function RoomSetup({ context, onSaved, initial, savedRound, bankOnly = false, speechEnabled }: Props) {
  const [config, setConfig] = useState<InternalInterviewConfiguration>(() => ({ mode: 'Human', language: 'en', difficulty: 'Intermediate', maxQuestions: 8, answerSeconds: 120, followUpLimit: 1, recordingEnabled: false, transcriptionEnabled: false, questionIds: [], ...initial }))
  const [questions, setQuestions] = useState<InterviewQuestion[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(true)
  const [jobDefault, setJobDefault] = useState<InternalInterviewConfiguration>()
  const [notice, setNotice] = useState('')
  const [speech, setSpeech] = useState(speechEnabled)
  const changed = useRef(false)
  const [bankOpen, setBankOpen] = useState(false)
  const [round, setRound] = useState<InterviewQuestion[]>(savedRound ?? [])
  const [roundEditor, setRoundEditor] = useState(false)
  const [declined, setDeclined] = useState(false)
  const editing = !!initial
  const assisted = config.mode !== 'Human'
  const recording = config.recordingEnabled
  const transcript = !!config.roomTranscriptEnabled
  const [probe, setProbe] = useState<{ key: string; pending?: boolean; warning?: string }>()
  const checkCapture = !checking && !bankOnly && !bankOpen && !roundEditor && !saving && !error && (recording || transcript)
  const key = [config.language, recording, transcript].join(':')
  const status = checkCapture && probe?.key === key ? probe : undefined
  useEffect(() => {
    if (!checkCapture) return
    const controller = new AbortController()
    // Avoid overlapping readiness probes when the user switches both options in quick succession.
    const timer = window.setTimeout(async () => {
      setProbe({ key, pending: true })
      const result = await checkInterviewCapture(context.interviewId, recording, transcript, config.language, controller.signal)
      if (controller.signal.aborted) return
      setProbe({ key, warning: result.ok && result.data?.available ? undefined
        : result.status === 404 || !result.error ? 'Availability will be checked when you save.' : result.error })
    }, 350)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [checkCapture, context.interviewId, key, recording, transcript, config.language])
  useEffect(() => {
    const request = new AbortController()
    const { signal } = request
    if (!bankOnly && speechEnabled === undefined) void getInternalInterviewCapabilities().then(result => {
      if (!signal.aborted) setSpeech(result.speechEnabled === true)
    }).catch(() => { if (!signal.aborted) setSpeech(false) })
    void Promise.all([getInterviewQuestions(context.positionId), bankOnly ? null : getStudioPlan(context.positionId, signal)])
      .then(([bank, result]) => {
        if (signal.aborted) return
        if (!bank.ok) setNotice(bank.error || 'Could not load the question bank.')
        const plan = result?.data
        const own = (q: InterviewQuestion) => belongsToJob(q, context.clientId, context.positionId)
        const rows = bank.data.filter(own)
        setQuestions(rows)
        if (result && !result.ok) setNotice('The job default is unavailable. You can still set up this room.')
        if (!plan?.configuration || !usablePlan(plan) || !plan.questions.every(own)) {
          if (plan?.configuration) setNotice('The question bank changed. Review the default in FrevoPilot Interview Studio.')
          return
        }
        setQuestions([...plan.questions, ...rows.filter(q => !plan.configuration!.questionIds.includes(q.id))])
        setJobDefault(plan.configuration)
        if (!editing && !changed.current) setConfig(plan.configuration)
      }).catch(() => { if (!signal.aborted) setNotice('Could not load the job default. Choose the settings for this room.') })
      .finally(() => { if (!signal.aborted) setChecking(false) })
    return () => request.abort()
  }, [context.clientId, context.positionId, bankOnly, editing, speechEnabled])

  const format = config.questionFormat ?? 'Open'
  const minimum = format === 'Mixed' ? 2 : 1
  const matches = questions.filter(q => belongsToJob(q, context.clientId, context.positionId) && q.isActive &&
    q.language === config.language && q.difficulty === config.difficulty && matchesFormat(format, q))
  const selected = config.questionIds.filter(id => matches.some(q => q.id === id))
  const core = selected.map(id => matches.find(q => q.id === id)!)
  const count = selected.length + round.length
  const roundOpen = assisted && !bankOnly && !bankOpen && roundEditor && selected.length < 40
  const combined = [...core, ...round]
  const invalid = combined.findIndex((_, i) => issueAt(combined, i))
  const problem = round.length && count > config.maxQuestions ? `Raise the maximum to ${count} or remove questions.`
    : invalid >= 0 ? `Question ${invalid + 1} · ${issueAt(combined, invalid)}` : formatIssue(format, combined, config.maxQuestions)
  const ready = !checking && !status?.pending && (!assisted || (count > 0 && !problem))
  const change = (values: Partial<InternalInterviewConfiguration>) => {
    changed.current = true
    setError('')
    if ((values.recordingEnabled !== undefined && values.recordingEnabled !== recording) ||
        (values.roomTranscriptEnabled !== undefined && values.roomTranscriptEnabled !== transcript) ||
        (values.language !== undefined && values.language !== config.language)) setProbe(undefined)
    setConfig(old => ({ ...old, ...values }))
  }
  const mergeQuestions = (rows: InterviewQuestion[]) => {
    setQuestions(old => [...rows, ...old.filter(q => !rows.some(row => row.id === q.id))])
    if (rows.some(q => jobDefault?.questionIds.includes(q.id))) {
      setJobDefault(undefined)
      setNotice('The job default uses a question you changed. Review it in FrevoPilot Interview Studio.')
    }
  }
  async function save() {
    setSaving(true)
    setProbe(undefined)
    setError('')
    try {
      const result = await configureInternalInterview(context.interviewId, roomConfiguration({ ...config, questionFormat: format, questionIds: selected }), round)
      if (result.ok) onSaved()
      else setError(result.error)
    } catch { setError('Could not save this room. Try again.') }
    finally { setSaving(false) }
  }
  if (checking && (bankOnly || editing)) return <div className="ir-heading" role="status"><WorkspaceIcon icon="calendarCheck" />Loading room settings…</div>

  if (roundOpen) return <div className="ir-setup">
    <InterviewRoundQuestions context={context} config={config} bank={core} initial={round} autoGenerate={!round.length}
      onClose={() => setRoundEditor(false)}
      onUse={rows => {
        setRound(rows)
        change({ maxQuestions: Math.max(minimum, selected.length + rows.length) })
        setRoundEditor(false)
        setError('')
      }} />
  </div>
  return <div className="ir-setup">
    {!bankOnly && !bankOpen && <form id="ir-settings" onSubmit={e => { e.preventDefault(); if (!saving && ready) void save() }}>
      <fieldset disabled={saving} className="ir-grid">
        <label><span><WorkspaceIcon icon={assisted ? 'pilot' : 'employees'} />Interview mode</span>
          <select value={config.mode} onChange={e => {
            const mode = e.target.value as InternalInterviewConfiguration['mode']
            setError('')
            setDeclined(false)
            change({ mode, language: mode !== 'Human' && round.length ? round[0].language : config.language,
              transcriptionEnabled: mode !== 'Human' || !!config.roomTranscriptEnabled })
          }}>
            <option value="Human">Human interview</option><option value="AI">FrevoPilot · AI interview</option><option value="Hybrid">Panel + FrevoPilot · Hybrid</option>
          </select>
        </label>
        <label><span><WorkspaceIcon icon="contactMessage" />Language</span>
          <select disabled={assisted && round.length > 0} value={config.language} onChange={e => change({ language: e.target.value })}><option value="en">English</option><option value="hi">Hindi</option></select>
        </label>
        {checking && <div className="ir-wide ir-note" role="status">Loading job questions and defaults…</div>}
        {!checking && <section className="ir-wide ir-consent" aria-label="Recording and room transcript">
          <div className="ir-capture-options">
            <CaptureSwitch recording enabled={recording} onChange={recordingEnabled => change({ recordingEnabled })} />
            <CaptureSwitch enabled={transcript} onChange={roomTranscriptEnabled => change({ roomTranscriptEnabled, transcriptionEnabled: assisted || roomTranscriptEnabled })} />
          </div>
          <small>{recording || transcript ? 'Participants must consent before joining.' : 'Choose what to save for panel review.'}
            {assisted && format !== 'MCQ' && ' AI answers can be transcribed without a room transcript.'}</small>
          {status && <div role="status" className={'ir-check ' + (status.warning ? 'warning' : status.pending ? 'pending' : 'ready')}>
            {status.pending ? 'Checking FrevMeet availability…' : status.warning || (recording && transcript
              ? 'Recording and room transcript available' : recording ? 'Recording available' : 'Room transcript available')}
          </div>}
        </section>}
        {assisted && !checking && <>
          <div className="ir-wide ir-note">
            <strong>{context.positionTitle} · {context.roundCode}</strong>
            {config.mode === 'AI' ? 'The host can start FrevoPilot questions after the candidate connects.' : 'The panel starts the interview and can hand control to FrevoPilot.'}
            {speech === false && format !== 'MCQ' && <strong> Voice is unavailable. Candidates can type their open-ended answers.</strong>}
            {jobDefault && !round.length && <button type="button" className="ir-button"
              onClick={() => change({ ...jobDefault, recordingEnabled: recording, roomTranscriptEnabled: transcript })}>Use job default · {jobDefault.questionIds.length} questions</button>}
          </div>
          <div className="ir-wide ir-question-settings">
            <label>Difficulty<select disabled={!!round.length} value={config.difficulty} onChange={e => change({ difficulty: e.target.value })}>{interviewLevels.map(level => <option key={level}>{level}</option>)}</select></label>
            <label>Question format<select aria-label="Question format" disabled={!!round.length} value={format} onChange={e => {
              const questionFormat = e.target.value as QuestionFormat
              change({ questionFormat, maxQuestions: Math.max(questionFormat === 'Mixed' ? 2 : 1, config.maxQuestions) })
            }}>{questionFormats.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
            <label>Follow-ups per answer<select aria-label="Follow-ups per open-ended answer" disabled={format === 'MCQ'} value={format === 'MCQ' ? 0 : config.followUpLimit} onChange={e => change({ followUpLimit: Number(e.target.value) })}>{[0, 1, 2, 3].map(n => <option key={n}>{n}</option>)}</select></label>
          </div>
          <div className="ir-wide ir-limits">
            <LimitField label="Maximum questions" min={minimum} max={40} step={1} value={config.maxQuestions}
              hint={`${minimum}–40 · Up to ${Math.min(count, config.maxQuestions)} of ${count} selected questions`}
              onChange={maxQuestions => change({ maxQuestions })} />
            <LimitField label="Seconds per answer" min={15} max={900} step={15} value={config.answerSeconds}
              hint={`15–900 sec · ${Math.floor(config.answerSeconds / 60)}:${String(config.answerSeconds % 60).padStart(2, '0')} per answer`}
              onChange={answerSeconds => change({ answerSeconds })} />
          </div>
          <div className="ir-wide ir-choice">
            <div className="ir-heading"><WorkspaceIcon icon="pilot" /><div>
              <strong>{round.length ? round.length + ' approved for this round' : 'Personalise this round'}</strong>
              <small>{round.length ? 'Discard round questions before changing format, language or difficulty.' : 'FrevoPilot uses this job and the available résumé or confirmed profile.'}</small>
            </div></div>
            <button type="button" className="ir-button ir-accent" disabled={selected.length >= 40} onClick={() => setRoundEditor(true)}>
              {round.length ? 'Review round questions' : 'Draft with FrevoPilot'}
            </button>
            {selected.length >= 40 && <small>Remove a bank question to make room.</small>}
            {problem && <small role="status">{problem}</small>}
          </div>
          {matches.length > 0 && <details className="ir-wide ir-list" open={!count}>
            <summary>Choose saved questions · {selected.length} of {matches.length} selected</summary>
            {matches.map(q => <label key={q.id}><input type="checkbox" checked={selected.includes(q.id)} disabled={count >= 40 && !selected.includes(q.id)}
              onChange={e => change({ questionIds: e.target.checked ? [...selected, q.id] : selected.filter(id => id !== q.id) })} /><span><strong>{q.questionType ?? 'Open'} · Weight {q.questionWeight ?? 10}</strong> · {q.skill} · {q.question}</span></label>)}
          </details>}
        </>}
      </fieldset>
    </form>}
    {!checking && (bankOnly || (assisted && !round.length)) && <>
      {notice && <div className="ir-note" role="status">{notice}</div>}
      {!bankOpen ? <div className="ir-choice">
        <div className="ir-heading"><WorkspaceIcon icon="tasks" /><div><strong>Prepare the job question bank?</strong>
          <small>{!bankOnly && !selected.length ? 'Choose saved questions or prepare at least one for this mode.' : context.positionTitle}</small></div></div>
        <div className="ir-buttons">
          {!declined && <button className="ir-button" disabled={saving} onClick={() => bankOnly ? onSaved() : setDeclined(true)}>Not now</button>}
          <button className="ir-button ir-accent" disabled={saving} onClick={() => setBankOpen(true)}>{declined ? 'Prepare questions' : 'Yes, prepare questions'}</button>
        </div>
      </div> : <InterviewRoomBank context={context} config={config} questions={questions} onChange={mergeQuestions}
        onClose={() => bankOnly ? onSaved() : setBankOpen(false)}
        onUse={(rows, replace, questionFormat) => {
          if (bankOnly) { onSaved(); return }
          const { language, difficulty } = rows[0]
          const keep = !replace && config.language === language && config.difficulty === difficulty && format === questionFormat ? selected : []
          const questionIds = [...new Set([...rows.map(row => row.id), ...keep])].slice(0, 40)
          change({ language, difficulty, questionFormat, questionIds, maxQuestions: Math.max(questionFormat === 'Mixed' ? 2 : 1, questionIds.length) })
          setBankOpen(false)
          setError('')
        }} />}
    </>}
    {error && <div className="ir-error" role="alert">{error}</div>}
    {!bankOnly && !bankOpen && <footer className="ir-footer">
      <div><small>{assisted ? selected.length + ' job questions + ' + round.length + ' for this round' : 'Your panel and schedule stay the same.'}</small>
        <strong>Recording {recording ? 'on' : 'off'} · Room transcript {transcript ? 'on' : 'off'}</strong></div>
      <button form="ir-settings" className="ir-button ir-accent" type="submit" disabled={saving || !ready}><WorkspaceIcon icon="calendarCheck" />{saving ? 'Saving…' : status?.pending ? 'Checking…' : 'Save interview'}</button>
    </footer>}
  </div>
}
