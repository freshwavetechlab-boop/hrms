import { useEffect, useRef, useState } from 'react'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { getStudioBrief, saveInterviewQuestion, suggestStudioQuestion } from '../services/internalInterviewService'
import { belongsToJob, clearedQuestion, formatIssue, interviewLevels, issueAt, nextQuestionType, questionFormats,
  roomQuestionSeeds, suggestedQuestion, type StudioBrief } from '../services/interviewStudioDraft'
import type { InternalInterviewConfiguration, InternalInterviewContext, InterviewQuestion, QuestionFormat } from '../types/internalInterviews'
import { InterviewQuestionChoices, InterviewQuestionType, QuestionWeight } from './InterviewQuestionChoices'

type Props = {
  context: InternalInterviewContext
  config: InternalInterviewConfiguration
  questions: InterviewQuestion[]
  onChange: (rows: InterviewQuestion[]) => void
  onUse: (rows: InterviewQuestion[], replace: boolean, format: QuestionFormat) => void
  onClose: () => void
}

export default function InterviewRoomBank({ context, config, questions, onChange, onUse, onClose }: Props) {
  const { positionId, clientId, positionTitle } = context
  const [brief, setBrief] = useState<StudioBrief>()
  const [drafts, setDrafts] = useState<InterviewQuestion[]>([])
  const [index, setIndex] = useState(0)
  const [step, setStep] = useState<'count' | 'level' | 'edit'>('edit')
  const [count, setCount] = useState(config.maxQuestions)
  const [level, setLevel] = useState(config.difficulty)
  const [format, setFormat] = useState<QuestionFormat>(config.questionFormat ?? 'Open')
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [batch, setBatch] = useState<QuestionFormat>()
  const generation = useRef<AbortController | null>(null)
  const q = drafts[index]
  const busy = saving || progress > 0
  const { language, difficulty } = config
  const [firstType] = useState(() => nextQuestionType(config.questionFormat ?? 'Open',
    config.questionIds.flatMap(id => questions.filter(q => q.id === id && q.language === language && q.difficulty === difficulty && q.isActive))))

  useEffect(() => {
    const request = new AbortController()
    async function load() {
      const res = await getStudioBrief(positionId, request.signal).catch(() => null)
      if (request.signal.aborted) return
      const scoped = res?.data && belongsToJob(res.data, clientId, positionId)
      const job = scoped && res?.data ? res.data : { clientId, positionId, title: positionTitle, description: '', experience: '', responsibilities: [], skills: [], criteria: [], education: [], certifications: [], profile: '' }
      if (!scoped) setInfo('Job details unavailable. These suggestions use the role title only.')
      setBrief(job)
      setDrafts(roomQuestionSeeds(job, clientId, positionId, language, difficulty, 1, firstType))
    }
    void load()
    return () => { request.abort(); generation.current?.abort() }
  }, [clientId, positionId, positionTitle, language, difficulty, firstType])

  function edit(patch: Partial<InterviewQuestion>) {
    setDrafts(old => old.map((row, i) => i === index ? { ...row, ...patch } : row))
    setError('')
  }
  function start(rows: InterviewQuestion[], generated?: QuestionFormat) {
    setDrafts(rows)
    setIndex(0)
    setError('')
    setBatch(generated)
    setStep('edit')
  }
  async function generate() {
    if (!brief || generation.current) return
    const request = new AbortController()
    generation.current = request
    const rows = roomQuestionSeeds(brief, clientId, positionId, q.language, level, count, format)
    start([...rows], format)
    let done = 0
    try {
      for (const [i, seed] of rows.entries()) {
        setProgress(i + 1)
        const result = await suggestStudioQuestion(positionId, seed, request.signal, i, rows.slice(0, i))
        if (request.signal.aborted) return
        if (!result.ok || !result.data) break
        const updated = suggestedQuestion(seed, result.data, rows)
        if (!updated) continue
        rows[i] = updated
        done++
        setDrafts([...rows])
      }
    } catch { /* Keep the editable job topics if FrevoPilot is unavailable. */ }
    finally {
      generation.current = null
      setProgress(0)
      setInfo(done === rows.length ? 'FrevoPilot prepared all questions. Review them before saving.'
        : 'FrevoPilot prepared ' + done + ' of ' + rows.length + '. Edit or regenerate the remaining questions before saving.')
    }
  }
  async function regenerate() {
    if (busy || generation.current || !q.skill.trim()) return
    const request = new AbortController()
    generation.current = request
    setError('')
    setInfo('')
    setProgress(index + 1)
    try {
      const result = await suggestStudioQuestion(positionId, q, request.signal, index, drafts)
      if (request.signal.aborted) return
      const updated = result.ok && result.data && suggestedQuestion(q, result.data, drafts)
      if (updated) edit(updated)
      else setError(result.error || 'No complete, distinct suggestion available. Your original question is unchanged.')
    } catch {
      if (!request.signal.aborted) setError('FrevoPilot could not generate a question. Your original question is unchanged.')
    } finally {
      generation.current = null
      setProgress(0)
    }
  }
  async function save(archive?: InterviewQuestion) {
    const rows = archive ? [{ ...archive, isActive: !archive.isActive }] : [...drafts]
    const invalid = rows.findIndex((_, i) => issueAt(rows, i))
    if (invalid >= 0) {
      if (!archive) setIndex(invalid)
      setError(issueAt(rows, invalid))
      return
    }
    const problem = !archive && batch && formatIssue(batch, rows)
    if (problem) { setError(problem); return }
    setSaving(true)
    setError('')
    try {
      for (const [i, row] of rows.entries()) {
        const result = await saveInterviewQuestion(row)
        if (!result.ok || !result.data) {
          if (!archive) setIndex(i)
          setError(result.error || 'Could not save the question.')
          return
        }
        rows[i] = result.data
        // Retain returned IDs so retries update already saved questions.
        if (!archive) setDrafts([...rows])
        onChange([result.data])
      }
      if (archive) {
        if (archive.id === q.id) edit({ isActive: !archive.isActive })
      } else if (rows[0].isActive) onUse(rows, !!batch, batch ?? (config.questionFormat === 'Mixed' ? 'Mixed' : rows[0].questionType ?? 'Open'))
      else setInfo('Archived question updated. Restore it to use it in an interview.')
    } catch { setError('Could not save the question bank. Check your connection and try again.') }
    finally { setSaving(false) }
  }
  if (!brief || !q) return <div className="ir-heading" role="status"><WorkspaceIcon icon="jobBag" />Reading job requirements…</div>
  return <section className="ir-bank">
    <div className="ir-between">
      <div className="ir-heading"><WorkspaceIcon icon="tasks" /><div><strong>Job question bank</strong><small>{brief.title} · {brief.profile || 'Job details'}</small></div></div>
      <button type="button" className="ir-button" onClick={onClose} disabled={saving}>Close bank</button>
    </div>
    {info && <div role="status" className="ir-note">{info}</div>}
    {step !== 'edit' ? <form className="ir-choice" onSubmit={e => { e.preventDefault(); if (step === 'count') setStep('level'); else void generate() }}>
      <WorkspaceIcon icon="pilot" />
      {step === 'count' ? <>
        <label>Question format<select aria-label="Question format" value={format} onChange={e => {
          const value = e.target.value as QuestionFormat
          setFormat(value)
          if (value === 'Mixed' && count < 2) setCount(2)
        }}>{questionFormats.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label>How many questions?<input type="number" required autoFocus min={format === 'Mixed' ? 2 : 1} max={40} value={count || ''} onChange={e => setCount(Number(e.target.value))} /></label>
      </>
        : <label>Question level<select value={level} onChange={e => setLevel(e.target.value)}>{interviewLevels.map(item => <option key={item}>{item}</option>)}</select></label>}
      <div className="ir-buttons"><button type="button" className="ir-button" onClick={() => setStep(step === 'count' ? 'edit' : 'count')}>Back</button>
        <button className="ir-button ir-accent" type="submit">{step === 'count' ? 'Continue' : 'Generate with FrevoPilot'}</button></div>
    </form> : <>
      <div className="ir-between">
        <div className="ir-buttons">
          {drafts.length > 1 && <button className="ir-button" disabled={!index || busy} onClick={() => setIndex(index - 1)}>Previous</button>}
          <strong>{q.questionType ?? 'Open'} · {q.id && !batch ? 'Edit question' : 'Question ' + (index + 1) + ' of ' + drafts.length}</strong>
          {drafts.length > 1 && <button className="ir-button" disabled={index === drafts.length - 1 || busy} onClick={() => setIndex(index + 1)}>Next</button>}
        </div>
        {progress ? <button className="ir-button" onClick={() => generation.current?.abort()}><WorkspaceIcon icon="pilot" />FrevoPilot · {progress}/{drafts.length} · Stop</button>
          : <button className="ir-button" disabled={busy} onClick={() => setStep('count')}><WorkspaceIcon icon="pilot" />Ask FrevoPilot</button>}
      </div>
      <fieldset disabled={busy} className="ir-grid">
        <label className={!batch || batch === 'Mixed' ? '' : 'ir-wide'}>Skill or topic<input maxLength={120} value={q.skill} onChange={e => edit({ skill: e.target.value })} /></label>
        {(!batch || batch === 'Mixed') && <InterviewQuestionType question={q} onChange={edit} />}
        <QuestionWeight question={q} plan={drafts} onChange={edit} />
        <label>Question level<select value={q.difficulty} disabled={!!batch} onChange={e => edit({ difficulty: e.target.value })}>{interviewLevels.map(item => <option key={item}>{item}</option>)}</select></label>
        <label>Question language<select value={q.language} disabled={!!batch} onChange={e => edit({ language: e.target.value })}><option value="en">English</option><option value="hi">Hindi</option></select></label>
        <label className="ir-wide">Question<textarea rows={2} maxLength={2000} value={q.question} onChange={e => edit({ question: e.target.value })} /></label>
        {q.questionType === 'MCQ' && <InterviewQuestionChoices question={q} onChange={edit} />}
        <label className="ir-wide">Expected answer and evaluation criteria<textarea rows={3} maxLength={3000} value={q.evaluationCriteria} onChange={e => edit({ evaluationCriteria: e.target.value })} /></label>
        {q.questionType !== 'MCQ' && <label className="ir-wide">Approved follow-ups · up to 3, one per line<textarea rows={2} maxLength={1500} value={q.followUpInstructions} onChange={e => edit({ followUpInstructions: e.target.value })} /></label>}
      </fieldset>
      {error && <div className="ir-error" role="alert">{error}</div>}
      <div className="ir-buttons">
        <button className="ir-button" disabled={busy} onClick={() => edit({ skill: '', ...clearedQuestion(q.questionType) })}>Clear suggestion</button>
        <button className="ir-button" disabled={busy || !q.skill.trim()} onClick={() => void regenerate()}>Regenerate</button>
        {q.questionType !== 'MCQ' && <button className="ir-button" disabled={busy} onClick={() => {
          const suggestions = roomQuestionSeeds(brief, clientId, positionId, q.language, q.difficulty, 10)
          const next = (suggestions.findIndex(item => item.question === q.question) + 1) % suggestions.length
          if (batch) edit({ ...suggestions[next], id: q.id })
          else start([suggestions[next]])
        }}>New suggestion</button>}
        <button className="ir-button ir-accent" disabled={busy} onClick={() => void save()}>{saving ? 'Saving…' : batch ? 'Save ' + drafts.length + ' questions' : q.id ? 'Update question' : 'Save question'}</button>
      </div>
      {!!questions.length && <details className="ir-list"><summary>Saved questions · {questions.length}</summary>
        {questions.map(item => <div key={item.id} className="ir-between"><div><strong>{item.questionType ?? 'Open'} · {item.skill} · {item.difficulty}{item.isActive ? '' : ' · Archived'}</strong><small>{item.question}</small></div>
          <div className="ir-buttons"><button className="ir-button" disabled={busy} onClick={() => start([item])}>Edit</button>
            <button className="ir-button" disabled={busy} onClick={() => void save(item)}>{item.isActive ? 'Archive' : 'Restore'}</button></div>
        </div>)}
      </details>}
    </>}
  </section>
}
