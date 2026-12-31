import { useId } from 'react'
import type { InterviewQuestion, QuestionType } from '../types/internalInterviews'
import { answerFields, questionShare } from '../services/interviewStudioDraft'
import './InterviewQuestionChoices.css'

type Props = {
  question: InterviewQuestion
  disabled?: boolean
  onChange: (patch: Partial<InterviewQuestion>) => void
}

export function QuestionWeight({ question, disabled, onChange, plan }: Props & { plan: InterviewQuestion[] }) {
  const weight = question.questionWeight ?? 10
  return <label className="iq-weight">
    <span>Weight {plan.length > 1 && weight > 0 && weight <= 100 && <b>· {questionShare(question, plan)}% of set</b>}</span>
    <input aria-label="Question weight" type="number" min="1" max="100" step="1" required disabled={disabled}
      placeholder="1–100" value={weight || ''} onChange={event => onChange({ questionWeight: Number(event.target.value) })} />
  </label>
}

export function InterviewQuestionType({ question, disabled, onChange }: Props) {
  return <label className="iq-type">Question type
    <select aria-label="Question type" disabled={disabled} value={question.questionType ?? 'Open'}
      onChange={e => onChange(answerFields(e.target.value as QuestionType))}>
      <option value="Open">Open-ended</option>
      <option value="MCQ">MCQ</option>
    </select>
  </label>
}

const letters = ['A', 'B', 'C', 'D']

export function InterviewQuestionChoices({ question, disabled, onChange }: Props) {
  const group = useId()
  const options = letters.map((_, i) => question.options?.[i] ?? '')
  return <fieldset className="iq-options ir-wide" disabled={disabled}>
    <legend>Options · Mark one correct answer</legend>
    {letters.map((letter, i) => <div className="iq-option" key={letter}>
      <label>
        <input type="radio" name={group} aria-label={`Mark ${letter} correct`}
          checked={question.correctOptionIndex === i} onChange={() => onChange({ correctOptionIndex: i })} />
        {letter}
      </label>
      <textarea rows={1} aria-label={`Option ${letter}`} maxLength={300} value={options[i]} placeholder={`Option ${letter}`}
        onChange={e => onChange({ options: options.with(i, e.target.value) })} />
    </div>)}
    <small>The answer key is for reviewers only. MCQs have no follow-ups.</small>
  </fieldset>
}

export function InterviewChoicePreview({ options }: { options: string[] }) {
  const group = useId()
  return <fieldset className="iq-preview">
    <legend>Choose one answer</legend>
    {options.map((option, i) => <label key={i}>
      <input type="radio" name={group} /><b>{letters[i]}</b>{option}
    </label>)}
  </fieldset>
}
