import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { suggestRoundQuestion } from '../services/internalInterviewService'
import { belongsToJob, clearedQuestion, formatIssue, issueAt, nextQuestionType, questionFormats } from '../services/interviewStudioDraft'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewConfiguration, InternalInterviewContext, InterviewQuestion } from '../types/internalInterviews'
import { InterviewQuestionChoices, InterviewQuestionType, QuestionWeight } from './InterviewQuestionChoices'
import './InterviewRoundQuestions.css'

type Props = {
  context: InternalInterviewContext
  config: InternalInterviewConfiguration
  bank: InterviewQuestion[]
  initial: InterviewQuestion[]
  autoGenerate: boolean
  onUse: (rows: InterviewQuestion[]) => void
  onClose: () => void
}

export default function InterviewRoundQuestions(props: Props) {
  const { context, config, bank } = props
  const key = [context.clientId, context.positionId, context.applicationId, context.interviewId,
    config.language, config.difficulty, config.questionFormat, ...bank.map(q => q.id)].join(':')
  return <RoundEditor key={key} {...props} />
}

function RoundEditor({ context, config, bank, initial, onUse, onClose, autoGenerate }: Props) {
  const [drafts, setDrafts] = useState(initial)
  const [index, setIndex] = useState(0)
  const [count, setCount] = useState(Math.min(initial.length ? 1 : 3, 40 - bank.length - initial.length))
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const current = drafts[index]
  const free = 40 - bank.length - drafts.length
  const busy = !!progress
  const { language, difficulty, followUpLimit } = config
  const format = config.questionFormat ?? 'Open'
  const combined = [...bank, ...drafts]
  const minimum = format === 'Mixed' && !combined.length ? 2 : 1
  const formatProblem = formatIssue(format, combined)

  useEffect(() => () => { request.current?.abort() }, [])
  // Debounce setup changes, including StrictMode's mount check. No writes until explicit approval and save.
  const prepare = useEffectEvent(() => { if (!initial.length && !drafts.length) void generate() })
  useEffect(() => {
    if (!autoGenerate) return
    const timer = window.setTimeout(prepare, 900)
    return () => window.clearTimeout(timer)
  }, [autoGenerate])

  function issue(q: InterviewQuestion, previous: InterviewQuestion[], version?: string) {
    if (!belongsToJob(q, context.clientId, context.positionId) || q.language !== language || q.difficulty !== difficulty ||
      !q.roundVersion || (version && q.roundVersion !== version)) return 'The source has changed. Discard these questions and generate a fresh set.'
    const problem = issueAt([...previous, q], previous.length)
    if (problem) return problem
    if (q.questionType !== 'MCQ' && followUpLimit && !q.followUpInstructions.trim()) return 'Add at least one follow-up question.'
    return ''
  }

  const problems = drafts.map((q, i) => issue(q, [...bank, ...drafts.slice(0, i)], drafts[0].roundVersion))
  const invalid = problems.findIndex(Boolean)
  function edit(patch: Partial<InterviewQuestion>) {
    setDrafts(drafts.map((q, i) => i === index ? { ...q, ...patch } : q))
    setError('')
  }
  function remove() {
    setDrafts(drafts.filter((_, i) => i !== index))
    setIndex(Math.max(0, Math.min(index, drafts.length - 2)))
    setCount(Math.max(count, format === 'Mixed' && combined.length === 1 ? 2 : 1))
    setError('')
  }
  function addManual() {
    if (!current || free < 1 || busy) return
    // Retain the version and evidence source issued for this round, never a job-bank identity.
    setDrafts([...drafts, { ...current, id: 0, approach: 'Manual', skill: '', questionWeight: 10, ...clearedQuestion(nextQuestionType(format, combined)) }])
    setIndex(drafts.length)
    setError('')
  }

  async function generate(replace?: number) {
    const amount = replace === undefined ? count : 1
    if (request.current || !Number.isInteger(amount) || amount < minimum || (replace === undefined && amount > free)) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    const rows = [...drafts]
    const first = replace ?? rows.length
    let done = 0
    try {
      for (; done < amount; done++) {
        setProgress(replace === undefined ? `Preparing ${done + 1} of ${amount}` : `Regenerating question ${first + 1}`)
        // Include the question being replaced so a retry must bring a different scenario.
        const previous = [...bank, ...rows]
        const version = rows[0]?.roundVersion
        const questionType = replace === undefined ? nextQuestionType(format, previous) : rows[replace].questionType ?? 'Open'
        const result = await suggestRoundQuestion(context.interviewId, {
          language, difficulty, questionType, index: first + done, previous: previous.map(q => q.question), version,
        }, controller.signal)
        if (controller.signal.aborted) return
        if (!result.ok || !result.data) throw new Error(result.error || 'FrevoPilot could not prepare this question.')
        if ((result.data.questionType ?? 'Open') !== questionType) throw new Error('FrevoPilot returned the wrong question type. Try again.')
        const problem = issue(result.data, previous, version)
        if (problem) throw new Error(problem)
        rows[first + done] = replace === undefined ? result.data : { ...result.data, questionWeight: rows[replace].questionWeight ?? 10 }
        setDrafts([...rows])
        setIndex(first)
        if (replace === undefined) setCount(Math.max(1, amount - done - 1))
      }
    } catch (err) {
      if (controller.signal.aborted) return
      const reason = err instanceof Error ? err.message : 'Check your connection and try again.'
      setError((replace === undefined ? `Prepared ${done} of ${amount}. ` : 'Original question kept. ') + reason)
    } finally {
      if (request.current === controller) {
        request.current = null
        setProgress('')
      }
    }
  }

  return <section className="ir-bank ir-round" aria-label="Round questions">
    <div className="ir-between">
      <div className="ir-heading"><WorkspaceIcon icon="pilot" /><div>
        <strong>Round questions · {context.roundCode}</strong>
        <small>{context.candidateName} · {context.positionTitle}</small>
      </div></div>
      <button type="button" className="ir-button" onClick={onClose}>Cancel</button>
    </div>
    <div className="ir-round-scope">
      <strong>{questionFormats.find(item => item.value === format)?.label} · {bank.length} from the job bank + {drafts.length} for this round</strong>
      <small>FrevoPilot uses the job description and available résumé or confirmed profile details. These questions stay with this interview.</small>
    </div>
    {busy ? <div className="ir-between">
      <strong role="status">{progress}…</strong>
      <button type="button" className="ir-button" onClick={() => {
        request.current?.abort()
        request.current = null
        setProgress('')
      }}>Stop</button>
    </div> : free > 0 ? <form className="ir-round-generator" onSubmit={e => { e.preventDefault(); void generate() }}>
      <label>Questions to add<input type="number" min={minimum} max={free} value={count || ''} required
        onChange={e => setCount(Number(e.target.value))} /></label>
      <small>{free} available · {difficulty} · {language === 'hi' ? 'Hindi' : 'English'}</small>
      <div className="ir-buttons">
        {current && <button type="button" className="ir-button" onClick={addManual}>Add my own question</button>}
        <button type="submit" className="ir-button ir-accent">{drafts.length ? 'Generate more' : 'Generate with FrevoPilot'}</button>
      </div>
    </form> : <small>All 40 slots are full. Remove a question to make space.</small>}
    {error && <div className="ir-error" role="alert">{error}</div>}
    {current && <div className="ir-round-card">
      <div className="ir-between">
        <div className="ir-buttons">
          <button type="button" className="ir-button" disabled={busy || !index} onClick={() => setIndex(index - 1)}>Previous</button>
          <strong aria-live="polite">{current.questionType ?? 'Open'} · Question {index + 1} of {drafts.length}</strong>
          <button type="button" className="ir-button" disabled={busy || index === drafts.length - 1} onClick={() => setIndex(index + 1)}>Next</button>
        </div>
        <div className="ir-buttons">
          <button type="button" className="ir-button" disabled={busy} onClick={() => void generate(index)}>Regenerate</button>
          <button type="button" className="ir-button" disabled={busy} onClick={() => edit(clearedQuestion(current.questionType))}>Clear</button>
          <button type="button" className="ir-button ir-round-remove" disabled={busy} onClick={remove}>Remove</button>
        </div>
      </div>
      {(current.approach || current.evidenceSource) && <div className="ir-round-source">
        {current.approach && <strong>{current.approach}</strong>}
        {current.evidenceSource && <span>{current.evidenceSource}</span>}
      </div>}
      <fieldset className="ir-grid" disabled={busy}>
        <label className={format === 'Mixed' ? '' : 'ir-wide'}>Skill or topic<input maxLength={120} value={current.skill} onChange={e => edit({ skill: e.target.value })} /></label>
        {format === 'Mixed' && <InterviewQuestionType question={current} onChange={edit} />}
        <QuestionWeight question={current} plan={combined} onChange={edit} />
        <label className="ir-wide">Question<textarea rows={2} maxLength={2000} value={current.question} onChange={e => edit({ question: e.target.value })} /></label>
        {current.questionType === 'MCQ' && <InterviewQuestionChoices question={current} onChange={edit} />}
        <label className="ir-wide">Expected answer and evaluation criteria<textarea rows={3} maxLength={3000}
          value={current.evaluationCriteria} onChange={e => edit({ evaluationCriteria: e.target.value })} /></label>
        {current.questionType !== 'MCQ' && <label className="ir-wide">Follow-ups · {followUpLimit ? '1–3' : 'optional, up to 3'}, one per line<textarea rows={3} maxLength={1500}
          value={current.followUpInstructions} onChange={e => edit({ followUpInstructions: e.target.value })} /></label>}
      </fieldset>
      {current.questionType !== 'MCQ' && <small>{followUpLimit ? `FrevoPilot can ask up to ${followUpLimit} per open-ended question based on the answer.` : 'Follow-ups are off in room settings.'}</small>}
      {invalid >= 0 && <div className="ir-error" role="alert">Question {invalid + 1} · {problems[invalid]}</div>}
      {!busy && formatProblem && <div className="ir-error" role="alert">{formatProblem}</div>}
    </div>}
    {(drafts.length > 0 || initial.length > 0) && <footer className="ir-footer">
      <button type="button" className="ir-button ir-round-remove" disabled={busy} onClick={() => onUse([])}>Discard round questions</button>
      <button type="button" className="ir-button ir-accent" disabled={busy || !drafts.length || invalid >= 0 || free < 0 || !!formatProblem}
        onClick={() => onUse(drafts)}><WorkspaceIcon icon="approvals" />Approve for this round</button>
    </footer>}
  </section>
}
