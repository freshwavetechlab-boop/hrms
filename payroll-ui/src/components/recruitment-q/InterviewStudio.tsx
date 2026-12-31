import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Empty, Input, InputNumber, Modal, Select, Spin, Tag } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, DeleteOutlined, EditOutlined, EyeOutlined, PlusOutlined, RedoOutlined, RobotOutlined, SaveOutlined, UndoOutlined } from '@ant-design/icons'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import { useWindowsMode } from '../../theme/workspaceMode'
import type { InterviewQuestion, QuestionFormat } from '../../types/internalInterviews'
import { getStudioBrief, getStudioPlan, saveStudioPlan, suggestStudioQuestion } from '../../services/internalInterviewService'
import { belongsToJob, clearedQuestion, formatIssue, interviewLevels, issueAt, nextQuestionType, questionFormats, scenario,
  questionShare, seedQuestions, suggestedQuestion, usablePlan, type ScopedStudioBrief } from '../../services/interviewStudioDraft'
import { InterviewChoicePreview, InterviewQuestionChoices, InterviewQuestionType, QuestionWeight } from '../InterviewQuestionChoices'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import './InterviewStudio.css'

type Props = {
  jobs: { value: number; title: string; code: string; location?: string }[]
  clientId: number; initialPositionId: number
  onPendingChange: (value: { dirty: boolean; busy: boolean }) => void
  onClose: () => void
}
type Notice = { type: 'success' | 'warning' | 'error'; text: string }
type Settings = { mode: 'AI' | 'Hybrid'; answerSeconds: number; followUpLimit: number; language: string; difficulty: string; questionFormat: QuestionFormat }
const defaults: Settings = { mode: 'Hybrid', language: 'en', answerSeconds: 120, followUpLimit: 1, difficulty: 'Intermediate', questionFormat: 'Open' }

export default function InterviewStudio({ jobs, clientId, initialPositionId, onClose, onPendingChange }: Props) {
  const windows = useWindowsMode()
  const [modal, holder] = Modal.useModal()
  const [selection, setSelection] = useState<number>()
  const positionId = selection ?? jobs.find(j => j.value === initialPositionId)?.value ?? (jobs.length === 1 ? jobs[0].value : undefined)
  const [reload, setReload] = useState(0)
  const [job, setJob] = useState<ScopedStudioBrief>()
  const [version, setVersion] = useState('new')
  const [questions, setQuestions] = useState<InterviewQuestion[]>([])
  const [settings, setSettings] = useState(defaults)
  const [index, setIndex] = useState(0)
  const [preview, setPreview] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const [dirty, setDirty] = useState(false)
  const [loading, setLoading] = useState(!!positionId)
  const scope = [clientId, positionId].join(':')
  const [loadedScope, setLoadedScope] = useState(scope)
  const [saving, setSaving] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [undo, setUndo] = useState<InterviewQuestion>()
  const generation = useRef<AbortController | null>(null)
  const batch = useRef<AbortController | null>(null)
  const [drafting, setDrafting] = useState(0)
  const editor = useRef<HTMLDivElement>(null)
  const previewer = useRef<HTMLElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  // Clear the previous role before painting the next selection, including
  // when the parent supplies a different job while this drawer is open.
  if (loadedScope !== scope) {
    setLoadedScope(scope)
    setLoading(!!positionId); setJob(undefined); setQuestions([]); setNotice(undefined)
    setPreview(false); setUndo(undefined); setDrafting(0); setDirty(false)
    setGenerating(false); setSettings(defaults)
  }
  const current = questions[index]
  const busy = generating || saving
  const firstIssue = questions.findIndex((_, i) => !!issueAt(questions, i))
  const format = settings.questionFormat
  const followUpLimit = format === 'MCQ' ? 0 : settings.followUpLimit

  function stopDrafting() {
    batch.current?.abort()
    setDrafting(0)
  }
  // Draft one question at a time. Editing, saving or previewing freezes the current draft.
  async function refineDraft(id: number, seeds: InterviewQuestion[]) {
    const task = new AbortController()
    batch.current = task
    const rows = [...seeds]
    for (const [i, seed] of seeds.entries()) {
      setDrafting(i + 1)
      const response = await suggestStudioQuestion(id, seed, task.signal, i, rows.slice(0, i))
      if (task.signal.aborted) return
      if (!response.ok || !response.data) {
        setNotice({ type: 'warning', text: 'FrevoPilot stopped. Complete the remaining questions manually or regenerate them individually.' })
        break
      }
      const candidate = suggestedQuestion(seed, response.data, rows)
      if (!candidate) continue
      rows[i] = candidate
      setQuestions([...rows])
    }
    setDrafting(0)
  }

  useEffect(() => { onPendingChange({ dirty, busy }) }, [dirty, busy, onPendingChange])
  useEffect(() => {
    if (!positionId) return
    const request = new AbortController()
    void Promise.all([getStudioBrief(positionId, request.signal), getStudioPlan(positionId, request.signal)]).then(([brief, result]) => {
      if (request.signal.aborted) return
      setLoading(false)
      if (!brief.ok || !brief.data || !result.ok || !result.data) {
        setNotice({ type: 'error', text: brief.error || result.error || 'Job settings unavailable. Please retry.' }); return
      }
      const plan = result.data
      if (!belongsToJob(brief.data, clientId, positionId) || plan.questions.some(row => !belongsToJob(row, clientId, positionId))) {
        setNotice({ type: 'error', text: 'These questions do not match the selected job. Reload the job to continue.' })
        return
      }
      const config = plan.configuration
      const next = config ? { ...defaults, mode: config.mode === 'AI' ? 'AI' as const : 'Hybrid' as const, language: config.language,
        difficulty: config.difficulty, answerSeconds: config.answerSeconds, followUpLimit: config.followUpLimit,
        questionFormat: config.questionFormat ?? 'Open' } : defaults
      setJob(brief.data); setSettings(next); setVersion(plan.version); setIndex(0); setDirty(false)
      const rows = config ? plan.questions.map(q => ({ ...q, language: next.language, difficulty: next.difficulty }))
        : seedQuestions(brief.data, clientId, positionId, next.language, next.difficulty)
      setQuestions(rows)
      if (!config) void refineDraft(positionId, rows)
      if (config && !usablePlan(plan)) setNotice({ type: 'warning', text: 'The question bank changed. Check the remaining questions, language and level before saving again.' })
    })
    return () => { request.abort(); generation.current?.abort(); batch.current?.abort() }
  }, [positionId, clientId, reload])

  useEffect(() => {
    if (editor.current) editor.current.scrollTop = 0
    if (previewer.current) previewer.current.scrollTop = 0
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [index, preview])

  const discard = (proceed: () => void) => {
    if (busy) return
    if (!dirty) { proceed(); return }
    modal.confirm({ centered: true, title: 'Discard unsaved interview edits?', content: job?.title,
      okText: 'Discard edits', cancelText: 'Keep editing', onOk: proceed })
  }
  const select = (i: number) => { setIndex(i); setUndo(undefined) }
  const changed = () => { stopDrafting(); setDirty(true); setNotice(undefined) }
  const update = (patch: Partial<InterviewQuestion>) => {
    changed()
    setQuestions(rows => rows.map((q, i) => i === index ? { ...q, ...patch } : q))
  }
  const changeSettings = (patch: Partial<Settings>) => {
    changed(); setSettings({ ...settings, ...patch })
    if (patch.difficulty) { setUndo(undefined); setQuestions(questions.map(q => ({ ...q, difficulty: patch.difficulty! }))) }
  }
  const resetDraft = (language: string, questionFormat = format) => {
    if (!job || !positionId) return
    const replace = () => {
      const rows = seedQuestions(job, clientId, positionId, language, settings.difficulty, questionFormat)
      setQuestions(rows)
      select(0); changeSettings({ language, questionFormat })
      void refineDraft(positionId, rows)
    }
    if (questions.length && (dirty || version !== 'new')) {
      modal.confirm({ centered: true, title: 'Rebuild the plan from this job?', content: 'This replaces the draft, including manual edits. Saved questions remain in the bank.',
        okText: 'Rebuild', cancelText: 'Keep current plan', onOk: replace })
    } else replace()
  }
  const add = () => {
    if (!positionId) return
    changed(); select(questions.length)
    setQuestions([...questions, { id: 0, positionId, clientId, language: settings.language, difficulty: settings.difficulty, skill: '',
      ...clearedQuestion(nextQuestionType(format, questions)), isActive: true }])
  }
  const move = (delta: number) => {
    const rows = [...questions]
    rows.splice(index, 1); rows.splice(index + delta, 0, current)
    setQuestions(rows); select(index + delta); changed()
  }
  const remove = () => {
    setQuestions(questions.filter((_, i) => i !== index))
    select(Math.max(0, Math.min(index, questions.length - 2))); changed()
  }

  const regenerate = async () => {
    if (!job || !positionId || !current?.skill.trim() || busy) return
    stopDrafting()
    const request = new AbortController()
    generation.current = request
    setGenerating(true); setNotice(undefined)
    const result = await suggestStudioQuestion(positionId, current, request.signal, index, questions)
    if (request.signal.aborted) return
    setGenerating(false)
    if (!result.ok && ![0, 429, 502, 503, 504].includes(result.status)) {
      setNotice({ type: 'error', text: result.error }); return
    }
    let suggestion = result.data
    if (!suggestion && current.questionType !== 'MCQ') {
      suggestion = Array.from({ length: 4 }, (_, n) => scenario(job, current.skill, settings.language, index, n))
        .find(option => !questions.some(q => q.question === option.question)) ?? null
    }
    const next = suggestion && suggestedQuestion(current, suggestion, questions)
    if (!next) {
      setNotice({ type: 'warning', text: 'No complete, distinct suggestion available. Your original question is unchanged.' }); return
    }
    setUndo(current); update(next)
    setNotice(result.ok ? { type: 'success', text: 'FrevoPilot suggestion ready. Review the expected answer before saving.' }
      : { type: 'warning', text: 'FrevoPilot could not generate a question. Showing an alternative based on the job. Undo restores your text.' })
  }

  const validate = () => {
    stopDrafting()
    if (firstIssue >= 0) {
      setPreview(false); select(firstIssue)
      setNotice({ type: 'error', text: `Question ${firstIssue + 1} · ${issueAt(questions, firstIssue)}` }); return false
    }
    const problem = formatIssue(format, questions)
    if (problem) { setNotice({ type: 'error', text: problem }); return false }
    return true
  }
  const save = async () => {
    if (!positionId || busy || !questions.length || !job || !belongsToJob(job, clientId, positionId) || questions.some(q => !belongsToJob(q, clientId, positionId))) return
    if (!validate()) return
    setSaving(true); setNotice(undefined)
    const result = await saveStudioPlan(positionId, { version, questions, mode: settings.mode,
      answerSeconds: settings.answerSeconds, followUpLimit, questionFormat: format })
    setSaving(false)
    if (!result.ok || !result.data) { setNotice({ type: 'error', text: result.error || 'Could not save the plan.' }); return }
    setVersion(result.data.version); setQuestions(result.data.questions); setDirty(false); setUndo(undefined)
    setNotice({ type: 'success', text: 'Job default saved. New interview setups will use this plan. Existing rooms are unchanged.' })
  }

  const startPreview = () => {
    if (!validate()) return
    select(0); setPreview(true); setNotice(undefined)
  }
  const minutes = Math.ceil(questions.length * settings.answerSeconds / 60)
  const number = `Question ${index + 1} of ${questions.length}`
  return <RecruitmentQEditorDrawer open width="min(1120px, 100vw)" className={windows ? 'studio-win' : ''}
    rootClassName="interview-studio" title={<span className="studio-title"><WorkspaceIcon icon="pilot"><RobotOutlined /></WorkspaceIcon>FrevoPilot Interview Studio</span>}
    eyebrow={preview ? 'Candidate preview' : 'Talent acquisition'} maskClosable={false} closable={!busy} keyboard={!busy} onClose={() => discard(onClose)}
    footer={<div className="recruitment-q-editor-footer studio-footer">
      {job && <span>{questions.length} questions · {minutes} min for main answers · {dirty ? 'Unsaved edits' : version === 'new' ? 'Suggested draft' : 'Job default'}</span>}
      {preview ? <Button icon={<EditOutlined />} onClick={() => setPreview(false)}>Back to editor</Button> : <>
        {generating && <Button onClick={() => { generation.current?.abort(); setGenerating(false) }}>Stop generating</Button>}
        <Button disabled={!current || busy || loading} icon={<EyeOutlined />} onClick={startPreview}>Preview</Button>
        <Button type="primary" icon={<SaveOutlined />} disabled={!current || busy || loading || !job} loading={saving} onClick={save}>Save job default</Button>
      </>}
    </div>}>
    {holder}
    <div className="studio-shell">
      {!preview && <div className="studio-settings">
        <label className="studio-job">Job
          <Select aria-label="Job for interview plan" showSearch optionFilterProp="label" placeholder="Choose a job" value={positionId}
            disabled={busy} onChange={v => discard(() => { setSelection(v); setDirty(false) })}
            options={jobs.map(j => ({ value: j.value, label: [j.title, j.code, j.location].filter(Boolean).join(' · ') }))} />
        </label>
        {job && <>
          <label>Interviewer<Select aria-label="Interviewer" disabled={busy} value={settings.mode} onChange={mode => changeSettings({ mode })}
            options={[{ label: 'Hybrid', value: 'Hybrid' }, { label: 'FrevoPilot (AI)', value: 'AI' }]} /></label>
          <label>Question format<Select aria-label="Question format" disabled={busy} value={format}
            onChange={value => resetDraft(settings.language, value)} options={questionFormats} /></label>
          <label>Language<Select aria-label="Interview language" disabled={busy} value={settings.language} onChange={language => resetDraft(language)}
            options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'Hindi' }]} /></label>
          <label>Difficulty<Select aria-label="Difficulty" disabled={busy} value={settings.difficulty} onChange={difficulty => changeSettings({ difficulty })}
            options={interviewLevels.map(value => ({ value }))} /></label>
          <label>Seconds / answer<InputNumber disabled={busy} precision={0} min={15} max={900} value={settings.answerSeconds}
            onChange={n => changeSettings({ answerSeconds: n ?? 120 })} /></label>
          <label title="Only open-ended questions can have follow-ups">Follow-ups<InputNumber disabled={busy || format === 'MCQ'} precision={0} min={0} max={3} value={followUpLimit}
            onChange={n => changeSettings({ followUpLimit: n ?? 1 })} /></label>
        </>}
      </div>}
      {notice && <Alert type={notice.type} showIcon message={notice.text} action={!job && <Button onClick={() => { setLoading(true); setNotice(undefined); setReload(n => n + 1) }}>Retry</Button>} />}
      {loading ? <Spin tip="Reading job and ATS requirements"><div style={{ height: 140 }} /></Spin> :
        !positionId ? <Empty description={jobs.length ? 'Select a job to draft questions from its description and ATS profile.' : 'No jobs available yet for this client.'} /> :
        job && (preview && current ? <section className="studio-preview" aria-label="Candidate preview" ref={previewer}>
          <span className="studio-avatar"><WorkspaceIcon icon="pilot"><RobotOutlined /></WorkspaceIcon></span>
          <strong>{job.title}</strong>
          <span>{number} · {settings.answerSeconds} seconds</span>
          <progress value={index + 1} max={questions.length} />
          <h2 aria-live="polite">{current.question}</h2>
          {current.questionType === 'MCQ' && <InterviewChoicePreview key={index} options={current.options!} />}
          <div className="studio-actions">
            <Button disabled={!index} onClick={() => select(index - 1)}>Previous</Button>
            <Button type="primary" onClick={() => index + 1 < questions.length ? select(index + 1) : setPreview(false)}>
              {index + 1 < questions.length ? 'Next question' : 'Finish preview'}</Button>
          </div>
          <small>Preview only · No invitation, recording or live room</small>
        </section> : <>
          <div className="studio-source">
            <span><b>{job.title}</b> · {job.profile} · Required skills {job.skills.filter(s => s.required).length}{job.experience && ` · ${job.experience}`}</span>
            {drafting > 0 && windows ? <div className="studio-ai-progress">
              <Spin aria-hidden="true" />
              <span role="status">FrevoPilot · Question {drafting} of {questions.length}</span>
              <Button size="small" onClick={stopDrafting}>Stop</Button>
            </div> : drafting > 0 ? <Button size="small" onClick={stopDrafting}><Spin size="small" /> FrevoPilot · {drafting}/{questions.length} · Stop</Button>
              : <Button size="small" disabled={busy} onClick={() => resetDraft(settings.language)}>Rebuild from JD & ATS</Button>}
          </div>
          <div className="studio-work">
            <aside>
              <div className="studio-list-title">Interview plan <Tag>{questions.length} / 40</Tag></div>
              <nav aria-label="Interview questions">
                {questions.map((q, i) => <button key={i} type="button" disabled={busy} ref={i === index ? selected : null}
                  aria-current={i === index ? 'step' : undefined} onClick={() => select(i)}>
                  <b>{i + 1}</b><span><strong>{questionShare(q, questions)}% · {q.questionType === 'MCQ' ? 'MCQ' : 'Open'} · {q.skill || 'New question'}</strong><small>{q.question || 'Write your own question'}</small></span>
                  {issueAt(questions, i) && <em title={issueAt(questions, i)}>!</em>}
                </button>)}
              </nav>
              <Button block icon={<PlusOutlined />} disabled={busy || questions.length >= 40} onClick={add}>Add my own question</Button>
            </aside>
            <div className="studio-edit" ref={editor} onFocus={e => { if (e.target.matches('input, textarea')) stopDrafting() }}>
              {!current ? <Empty description="Add a question or rebuild the plan." /> : <>
                <div className="studio-row">
                  <b>{number}</b>
                  <div className="studio-actions">
                    <Button loading={generating} disabled={busy || !current.skill.trim()} icon={<RedoOutlined />} onClick={regenerate}>Regenerate</Button>
                    <Button disabled={busy} onClick={() => { setUndo(current); update(clearedQuestion(current.questionType)) }}>Clear</Button>
                    {undo && <Button disabled={busy} icon={<UndoOutlined />} onClick={() => { changed(); setQuestions(questions.with(index, undo)); setUndo(undefined) }}>Undo</Button>}
                    <Button aria-label="Move question up" disabled={busy || !index} icon={<ArrowUpOutlined />} onClick={() => move(-1)} />
                    <Button aria-label="Move question down" disabled={busy || index === questions.length - 1} icon={<ArrowDownOutlined />} onClick={() => move(1)} />
                    <Button disabled={busy} danger icon={<DeleteOutlined />} title="Remove from this plan only" onClick={remove}>Remove</Button>
                  </div>
                </div>
                <div className="studio-topic">
                  <label>Skill or topic<Input disabled={busy} maxLength={120} value={current.skill} placeholder="Enter a skill to generate a question"
                    onChange={e => update({ skill: e.target.value })} /></label>
                  {format === 'Mixed' && <InterviewQuestionType disabled={busy} question={current} onChange={patch => { setUndo(current); update(patch) }} />}
                  <QuestionWeight disabled={busy} question={current} plan={questions} onChange={update} />
                </div>
                <small>Use weights from 1 to 100. A weight of 20 counts twice as much as 10. FrevoPilot suggests starting weights from this job’s skills and ATS settings.</small>
                <label>Question<Input.TextArea disabled={busy} autoSize={{ minRows: 2, maxRows: 7 }} maxLength={2000}
                  value={current.question} onChange={e => update({ question: e.target.value })} /></label>
                {current.questionType === 'MCQ' && <InterviewQuestionChoices disabled={busy} question={current} onChange={update} />}
                <label>Expected answer · reviewer only<Input.TextArea disabled={busy} maxLength={3000} autoSize={{ minRows: 3, maxRows: 9 }}
                  value={current.evaluationCriteria} onChange={e => update({ evaluationCriteria: e.target.value })} /></label>
                {current.questionType !== 'MCQ' && <label>Approved follow-ups · up to 3, one per line<Input.TextArea disabled={busy} maxLength={1500} autoSize={{ minRows: 2, maxRows: 6 }}
                  value={current.followUpInstructions} onChange={e => update({ followUpInstructions: e.target.value })} /></label>}
                <div className="studio-actions">
                  {index + 1 < questions.length && <Button disabled={busy || !!issueAt(questions, index)} icon={<CheckOutlined />} onClick={() => select(index + 1)}>Next question</Button>}
                </div>
                <details><summary>Job description & ATS priorities</summary>
                  <p>{job.description || 'No description supplied. Using the job title and available criteria.'}</p>
                  {job.skills.map(s => <Tag key={s.name}>{s.name} · {s.required ? 'Required' : 'Preferred'}{s.years > 0 && ` · ${s.years}y`}</Tag>)}
                  <p>{job.criteria.map(c => `${c.label} ${c.weight}%`).join(' · ')}</p>
                </details>
                <small>Saving updates the job question bank. Answers require candidate consent. Room recording stays off by default.</small>
              </>}
            </div>
          </div>
        </>)}
    </div>
  </RecruitmentQEditorDrawer>
}
