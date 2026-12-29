import { useEffect, useState } from 'react'
import type { InternalInterviewConfiguration, InternalInterviewContext, InterviewQuestion } from '../types/internalInterviews'
import { configureInternalInterview, getInternalInterviewCapabilities, getInterviewQuestions, getStudioPlan } from '../services/internalInterviewService'
import { interviewLevels, roomConfiguration, usablePlan } from '../services/interviewStudioDraft'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import InterviewRoomBank from './InterviewRoomBank'
import './InterviewRoomSetup.css'

type Props = {
  context: InternalInterviewContext
  initial?: Partial<InternalInterviewConfiguration>
  bankOnly?: boolean
  onSaved: () => void
}

export default function InternalInterviewSetup({ context, onSaved, initial, bankOnly = false }: Props) {
  const [config, setConfig] = useState<InternalInterviewConfiguration>(() => ({ mode: 'Human', language: 'en', difficulty: 'Intermediate', maxQuestions: 8, answerSeconds: 120, followUpLimit: 1, recordingEnabled: false, transcriptionEnabled: false, questionIds: [], ...initial }))
  const [questions, setQuestions] = useState<InterviewQuestion[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(true)
  const [jobDefault, setJobDefault] = useState<InternalInterviewConfiguration>()
  const [notice, setNotice] = useState('')
  const [speech, setSpeech] = useState<boolean>()
  const [bankOpen, setBankOpen] = useState(false)
  const [declined, setDeclined] = useState(false)
  const editing = !!initial
  const assisted = config.mode !== 'Human'
  useEffect(() => {
    const request = new AbortController()
    const { signal } = request
    if (!bankOnly) void getInternalInterviewCapabilities().then(result => {
      if (!signal.aborted) setSpeech(result.speechEnabled === true)
    }).catch(() => { if (!signal.aborted) setSpeech(false) })
    void Promise.all([getInterviewQuestions(context.positionId), bankOnly ? null : getStudioPlan(context.positionId, signal)])
      .then(([bank, result]) => {
        if (signal.aborted) return
        if (!bank.ok) setNotice(bank.error || 'Could not load the question bank.')
        const plan = result?.data
        setQuestions(bank.data)
        if (result && !result.ok) setNotice('The job default is unavailable. You can still set up this room.')
        if (!plan?.configuration || !usablePlan(plan)) {
          if (plan?.configuration) setNotice('The question bank changed. Review the default in FrevoPilot Interview Studio.')
          return
        }
        setQuestions([...plan.questions, ...bank.data.filter(q => !plan.configuration!.questionIds.includes(q.id))])
        setJobDefault(plan.configuration)
        if (!editing) setConfig(plan.configuration)
      }).catch(() => { if (!signal.aborted) setNotice('Could not load the job default. Choose the settings for this room.') })
      .finally(() => { if (!signal.aborted) setChecking(false) })
    return () => request.abort()
  }, [context.positionId, bankOnly, editing])

  const matches = questions.filter(q => q.isActive && q.language === config.language && q.difficulty === config.difficulty)
  const selected = config.questionIds.filter(id => matches.some(q => q.id === id))
  const change = (values: Partial<InternalInterviewConfiguration>) => setConfig(old => ({ ...old, ...values }))
  const mergeQuestions = (rows: InterviewQuestion[]) => {
    setQuestions(old => [...rows, ...old.filter(q => !rows.some(row => row.id === q.id))])
  }
  async function save() {
    setSaving(true)
    setError('')
    try {
      const result = await configureInternalInterview(context.interviewId, roomConfiguration({ ...config, questionIds: selected }))
      if (result.ok) onSaved()
      else setError(result.error)
    } catch { setError('Could not save this room. Try again.') }
    finally { setSaving(false) }
  }
  if (checking) return <div className="ir-heading" role="status"><WorkspaceIcon icon="calendarCheck" />Loading room settings…</div>

  return <div className="ir-setup">
    {!bankOnly && !bankOpen && <form id="ir-settings" onSubmit={e => { e.preventDefault(); if (!saving && (!assisted || selected.length)) void save() }}>
      <fieldset disabled={saving} className="ir-grid">
        <label><span><WorkspaceIcon icon={assisted ? 'pilot' : 'employees'} />Interview mode</span>
          <select value={config.mode} onChange={e => {
            const mode = e.target.value as InternalInterviewConfiguration['mode']
            setError('')
            setDeclined(false)
            change({ mode, transcriptionEnabled: mode !== 'Human' || !!config.roomTranscriptEnabled })
          }}>
            <option value="Human">Human interview</option><option value="AI">FrevoPilot · AI interview</option><option value="Hybrid">Panel + FrevoPilot · Hybrid</option>
          </select>
        </label>
        <label><span><WorkspaceIcon icon="contactMessage" />Language</span>
          <select value={config.language} onChange={e => change({ language: e.target.value })}><option value="en">English</option><option value="hi">Hindi</option></select>
        </label>
        {assisted && <>
          <div className="ir-wide ir-note">
            {config.mode === 'AI' ? 'The host can start FrevoPilot questions after the candidate connects.' : 'The panel starts the interview and can hand control to FrevoPilot.'}
            {speech === false && <strong> Voice is unavailable. Candidates can type their answers.</strong>}
            {jobDefault && <button type="button" className="ir-button" onClick={() => setConfig(jobDefault)}>Use job default · {jobDefault.questionIds.length} questions</button>}
          </div>
          <label>Difficulty<select value={config.difficulty} onChange={e => change({ difficulty: e.target.value })}>{interviewLevels.map(level => <option key={level}>{level}</option>)}</select></label>
          <label>Maximum questions<input type="number" required min="1" max="40" value={config.maxQuestions || ''} onChange={e => change({ maxQuestions: Number(e.target.value) })} /></label>
          <label>Seconds per answer<input type="number" required min="15" max="900" value={config.answerSeconds || ''} onChange={e => change({ answerSeconds: Number(e.target.value) })} /></label>
          <label>Follow-ups per answer<select value={config.followUpLimit} onChange={e => change({ followUpLimit: Number(e.target.value) })}>{[0, 1, 2, 3].map(n => <option key={n}>{n}</option>)}</select></label>
          {matches.length > 0 && <details className="ir-wide ir-list" open={!selected.length}>
            <summary>Choose saved questions · {selected.length} of {matches.length} selected</summary>
            {matches.map(q => <label key={q.id}><input type="checkbox" checked={selected.includes(q.id)} disabled={selected.length >= 40 && !selected.includes(q.id)}
              onChange={e => change({ questionIds: e.target.checked ? [...selected, q.id] : selected.filter(id => id !== q.id) })} /><span>{q.skill} · {q.question}</span></label>)}
          </details>}
        </>}
        <details className="ir-wide ir-consent" open={!!(config.recordingEnabled || config.roomTranscriptEnabled)}>
          <summary>Recording &amp; room transcript · {config.recordingEnabled || config.roomTranscriptEnabled ? 'Consent required' : 'Off'}</summary>
          <label><input type="checkbox" checked={config.recordingEnabled} onChange={e => change({ recordingEnabled: e.target.checked })}/>Record audio, video and shared screens</label>
          <label><input type="checkbox" checked={!!config.roomTranscriptEnabled} onChange={e => change({ roomTranscriptEnabled: e.target.checked, transcriptionEnabled: assisted || e.target.checked })}/>Transcribe the room with FrevSpeech</label>
          <small>Participants see a notice before joining. The panel can review saved material after the meeting.{assisted && ' FrevoPilot can still process submitted answers with consent when these options are off.'}</small>
        </details>
      </fieldset>
    </form>}
    {(assisted || bankOnly) && <>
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
        onUse={(rows, replace) => {
          if (bankOnly) { onSaved(); return }
          const { language, difficulty } = rows[0]
          const keep = !replace && config.language === language && config.difficulty === difficulty ? selected : []
          const questionIds = [...new Set([...rows.map(row => row.id), ...keep])].slice(0, 40)
          change({ language, difficulty, questionIds, maxQuestions: questionIds.length })
          setBankOpen(false)
          setError('')
        }} />}
    </>}
    {error && <div className="ir-error" role="alert">{error}</div>}
    {!bankOnly && !bankOpen && <footer className="ir-footer">
      <small>{assisted ? selected.length + ' questions selected · This room only' : 'Your panel and schedule stay the same.'}</small>
      <button form="ir-settings" className="ir-button ir-accent" type="submit" disabled={saving || (assisted && !selected.length)}><WorkspaceIcon icon="calendarCheck" />{saving ? 'Saving…' : 'Save interview'}</button>
    </footer>}
  </div>
}
