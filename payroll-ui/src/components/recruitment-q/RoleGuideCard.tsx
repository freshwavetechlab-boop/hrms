import { Button, DatePicker } from 'antd'
import dayjs from 'dayjs'
import { CalendarOutlined, CheckOutlined, EditOutlined, FileOutlined, RocketOutlined } from '@ant-design/icons'
import { seedQuestions } from '../../services/interviewStudioDraft'
import { guideSteps, indiaToday, requiredSteps, type GuideStep, type RoleFields, type RolePublication } from './roleGuide'
import RecruitmentQProgressWater from './RecruitmentQProgressWater'
import './RoleGuideCard.css'

export function PublicationChoice({ value, onChange, allowDraft = true, disabled }: {
  value: RolePublication; onChange: (p: RolePublication) => void; allowDraft?: boolean; disabled?: boolean
}) {
  const today = indiaToday()
  return <div role="group" aria-label="Application dates" className="role-publication">
    <b>Applications · India time</b>
    <div className="role-launch-options">
      {allowDraft && <button type="button" disabled={disabled} aria-pressed={value.mode === 'draft'} onClick={() => onChange({ mode: 'draft' })}><FileOutlined /> Draft</button>}
      <button type="button" disabled={disabled} aria-pressed={value.mode === 'now'} onClick={() => onChange({ mode: 'now', until: value.until })}><RocketOutlined /> Publish now</button>
      <button type="button" disabled={disabled} aria-pressed={value.mode === 'schedule'} onClick={() => onChange({ mode: 'schedule', from: value.from || today, until: value.until })}><CalendarOutlined /> Schedule</button>
    </div>
    {value.mode === 'draft' ? <small>Saved in Hiring needs. No public listing.</small> : <>
      <div className="role-date-pair">
        {value.mode === 'schedule' && <div>Open from<DatePicker aria-label="Open from" format="DD MMM YYYY" disabled={disabled}
          value={value.from ? dayjs(value.from) : null} disabledDate={date => date.format('YYYY-MM-DD') < today}
          onChange={date => {
            const from = date?.format('YYYY-MM-DD')
            onChange({ ...value, from, until: from && value.until && value.until < from ? undefined : value.until })
          }} /></div>}
        <div>Open through{value.mode === 'now' && ' (optional)'}<DatePicker aria-label="Open through" format="DD MMM YYYY" disabled={disabled}
          value={value.until ? dayjs(value.until) : null} disabledDate={date => date.format('YYYY-MM-DD') < (value.from || today)}
          onChange={date => onChange({ ...value, until: date?.format('YYYY-MM-DD') })} /></div>
      </div>
      <div className="role-extras">{[7, 14, 30].map(days => <Button size="small" key={days} disabled={disabled || (value.mode === 'schedule' && !value.from)}
        onClick={() => onChange({ ...value, until: dayjs(value.from || today).add(days - 1, 'day').format('YYYY-MM-DD') })}>{days} days</Button>)}</div>
      <small>{value.mode === 'now' && !value.until ? 'Applications stay open until you close the job.'
        : 'Applications close at the end of the last day. Choose today or a later date.'}</small>
    </>}
  </div>
}

type CardProps = {
  client: string
  job: boolean
  values: Partial<RoleFields>
  missing: readonly GuideStep[]
  requester?: string
  thresholds: [number, number]
  step: GuideStep
  choose: (key: GuideStep) => void
  disabled: boolean
}

export default function RoleGuideCard({ client, job, values, missing, requester, thresholds, step, choose, disabled }: CardProps) {
  const filled = requiredSteps.length - missing.length
  const percent = Math.round(filled / requiredSteps.length * 100)
  const summary = {
    title: values.title, department: values.department, location: values.location,
    openings: values.openings, experience: missing.includes('experience') ? '' : `${values.experienceMin}–${values.experienceMax} years`,
    salaryBudget: values.salaryBudget, priority: values.priority, requesterUserId: requester?.split(' · ')[0],
    description: values.description?.trim() && !missing.includes('description') ? 'View description' : '',
  }
  return <section className="role-snapshot recruitment-q-water-card" aria-label="Role progress">
    <RecruitmentQProgressWater percent={percent} tone={missing.length ? 'aqua' : 'green'} direction="vertical" status={missing.length ? 'In progress' : 'Ready to review'} />
    <header>
      <div><small>{client} · {job ? 'Job' : 'Hiring need'}</small>
        <h2>{values.title?.trim() || (job ? 'New job' : 'New hiring need')}</h2></div>
      <strong role="progressbar" aria-label="Required details" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>{percent}%</strong>
    </header>
    <p role="status">{filled} of {requiredSteps.length} ready · {missing.length ? `Missing ${missing.map(s => guideSteps[s][0]).join(', ')}` : 'Ready to review'}</p>
    <div className="role-values">
      {requiredSteps.map(key => <button key={key} type="button" disabled={disabled} aria-pressed={step === key}
        data-missing={missing.includes(key) || undefined} onClick={() => choose(key)}>
        <span>{guideSteps[key][0]} {missing.includes(key) ? <EditOutlined /> : <CheckOutlined />}</span>
        <b title={String(summary[key] ?? '')}>{summary[key] || 'Add detail'}</b>
      </button>)}
    </div>
    <div className="role-extras">
      <Button size="small" disabled={disabled} onClick={() => choose('ats')}>ATS {thresholds[0]} / {thresholds[1]}%</Button>
      <Button size="small" disabled={disabled} onClick={() => choose('skills')}>{values.skills ? 'Edit skills' : '+ Skills'}</Button>
      <Button size="small" disabled={disabled} onClick={() => choose('qualification')}>{values.qualification || '+ Qualification'}</Button>
      <Button size="small" disabled={disabled} onClick={() => choose('notes')}>{values.notes ? 'Edit notes' : '+ Notes'}</Button>
      <Button size="small" disabled={disabled} onClick={() => choose('all')}>All fields</Button>
    </div>
  </section>
}

export function RoleQuestions({ values }: { values: Partial<RoleFields> }) {
  if (!values.title?.trim()) return null
  const skills = (values.skills || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean).slice(0, 8)
  const questions = seedQuestions({
    title: values.title, profile: values.title, description: values.description || '',
    experience: values.experienceMax != null ? `${values.experienceMin ?? 0}–${values.experienceMax} years` : '',
    skills: skills.map(name => ({ name, required: true, years: 0, proficiency: '', weight: 0 })),
    responsibilities: [], certifications: [], education: values.qualification ? [values.qualification] : [], criteria: [],
  }, 0, 0, 'en', 'Intermediate')
  return <details className="role-questions">
    <summary>Suggested interview questions · {questions.length}</summary>
    <ol>{questions.map(q => <li key={q.question}>{q.question}</li>)}</ol>
    <small>Preview based on this role. Review and save the interview plan in FrevoPilot Interview Studio after publishing.</small>
  </details>
}
