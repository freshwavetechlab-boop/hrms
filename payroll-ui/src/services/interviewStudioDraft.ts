import type { InternalInterviewConfiguration, InterviewQuestion, QuestionFormat, QuestionType } from '../types/internalInterviews'
import { validInterviewChoices } from './interviewChoices.ts'

export type StudioBrief = {
  title: string; experience: string; description: string; responsibilities: string[]
  skills: { name: string; required: boolean; years: number; proficiency: string; weight: number }[]
  education: string[]; certifications: string[]; profile: string
  criteria: { code: string; label: string; weight: number }[]
}
export type ScopedStudioBrief = StudioBrief & Pick<InterviewQuestion, 'positionId' | 'clientId'>
export type StudioPlan = { configuration: InternalInterviewConfiguration | null; questions: InterviewQuestion[]; version: string }
export type StudioSuggestion = Pick<InterviewQuestion, 'question' | 'evaluationCriteria' | 'followUpInstructions' | 'questionType' | 'options' | 'correctOptionIndex'>
export const interviewLevels = ['Beginner', 'Intermediate', 'Advanced', 'Expert']
export const questionFormats: { value: QuestionFormat; label: string }[] = [
  { value: 'Open', label: 'Open-ended' }, { value: 'MCQ', label: 'MCQ only' }, { value: 'Mixed', label: 'Mixed' },
]

// Missing types are open-ended questions from existing rooms and job banks.
export function matchesFormat(format: QuestionFormat, q: InterviewQuestion) {
  return format === 'Mixed' || (q.questionType ?? 'Open') === format
}

export function nextQuestionType(format: QuestionFormat, previous: InterviewQuestion[]): QuestionType {
  if (format !== 'Mixed') return format
  return previous.at(-1)?.questionType === 'MCQ' ? 'Open' : 'MCQ'
}

export function formatIssue(format: QuestionFormat, rows: InterviewQuestion[], limit = rows.length) {
  if (rows.some(q => !matchesFormat(format, q))) return 'Choose questions that match the selected format.'
  if (format === 'Mixed') {
    const included = rows.slice(0, limit)
    if (!included.some(q => matchesFormat('MCQ', q)) || !included.some(q => matchesFormat('Open', q)))
      return 'Include at least one MCQ and one open-ended question within the question limit.'
  }
  return ''
}

export function answerFields(questionType: QuestionType) {
  return { questionType, options: questionType === 'MCQ' ? ['', '', '', ''] : [], correctOptionIndex: null, followUpInstructions: '' }
}

export function clearedQuestion(type: QuestionType = 'Open'): StudioSuggestion {
  return { ...answerFields(type), question: '', evaluationCriteria: '' }
}

// Never reuse the answer key from the previous question if generation returns an incomplete suggestion.
export function suggestedQuestion(seed: InterviewQuestion, suggestion: StudioSuggestion, others: InterviewQuestion[]) {
  const questionType = suggestion.questionType ?? 'Open'
  if (questionType !== (seed.questionType ?? 'Open')) return
  const { question, evaluationCriteria, followUpInstructions, options, correctOptionIndex } = suggestion
  const row = { ...seed, question, evaluationCriteria, followUpInstructions, questionType, options, correctOptionIndex }
  if (!issueAt([...others, row], others.length)) return row
}

export function roomConfiguration(config: InternalInterviewConfiguration): InternalInterviewConfiguration {
  if (config.mode !== 'Human') return { ...config, transcriptionEnabled: true, followUpLimit: config.questionFormat === 'MCQ' ? 0 : config.followUpLimit }
  return { ...config, questionFormat: 'Open', questionIds: [], transcriptionEnabled: !!config.roomTranscriptEnabled,
    maxQuestions: 8, answerSeconds: 120, followUpLimit: 1, difficulty: 'Intermediate' }
}

export function belongsToJob(row: Pick<InterviewQuestion, 'clientId' | 'positionId'>, clientId: number, positionId: number) {
  return row.clientId === clientId && row.positionId === positionId
}

export function usablePlan(plan: StudioPlan) {
  const c = plan.configuration
  return !!c && c.questionIds.length > 0 && c.questionIds.length === plan.questions.length &&
    !formatIssue(c.questionFormat ?? 'Open', plan.questions, c.maxQuestions) &&
    plan.questions.every((q, i) => q.id === c.questionIds[i] && q.isActive && q.language === c.language && q.difficulty === c.difficulty && !issueAt(plan.questions, i))
}

export function issueAt(questions: InterviewQuestion[], index: number) {
  const q = questions[index]
  const weight = q.questionWeight ?? 10
  if (!Number.isInteger(weight) || weight < 1 || weight > 100) return 'Use a whole question weight between 1 and 100.'
  const key = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase()
  if (!q.skill?.trim() || !q.question?.trim() || !q.evaluationCriteria?.trim()) return 'Fill in the skill, question and expected answer.'
  if (q.questionType === 'MCQ') {
    if (!validInterviewChoices(q.options)) return 'Enter four distinct options with up to 300 characters each.'
    if (q.correctOptionIndex == null || !Number.isInteger(q.correctOptionIndex) || q.correctOptionIndex < 0 || q.correctOptionIndex >= 4)
      return 'Mark one option as correct.'
    if (q.followUpInstructions?.trim()) return 'MCQs cannot have follow-ups.'
  } else if (q.options?.length || q.correctOptionIndex != null || (q.questionType && q.questionType !== 'Open')) {
    return 'Only MCQs can have options and a correct answer.'
  }
  if (typeof q.followUpInstructions !== 'string') return 'Review the follow-up instructions.'
  if (q.followUpInstructions.split('\n').filter(line => line.trim()).length > 3) return 'Use up to three follow-ups, one per line.'
  if (questions.slice(0, index).some(other => key(other.question) === key(q.question))) return 'This question appears earlier in the plan.'
  return ''
}

const clean = (s: string, max = 160) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const jobDuties = (job: StudioBrief) => [...new Set([...job.responsibilities, ...job.description.split(/[.\n।]/)].map(s => clean(s)).filter(Boolean))]

// Fast editable open-ended suggestions also work when FrevoPilot is unavailable.
export function scenario(job: StudioBrief, skill: string, language: string, index: number, variation: number): StudioSuggestion {
  const duties = jobDuties(job)
  const duty = duties[index % duties.length] || job.title
  const role = job.title
  const hi = language === 'hi'
  const options = hi ? [
    [`“${duty}” के लिए आप ${skill} का इस्तेमाल कैसे करेंगे?`, `लक्ष्य स्पष्ट करें, ${skill} के व्यावहारिक चरण बताएं और परिणाम जाँचने का उदाहरण दें।`, 'आपने सफलता कैसे मापी?'],
    [`${role} की भूमिका में ${skill} से जुड़ी कोई समस्या दोबारा आए तो आप उसका कारण कैसे खोजेंगे?`, 'समस्या दोहराना, प्रमाण जाँचना, कारण अलग करना और सुधार की पुष्टि करना।', 'कौन सा सबूत आपका अनुमान गलत साबित करता?'],
    [`${skill} के लिए दो तरीके उपलब्ध हैं। “${duty}” को ध्यान में रखकर चुनाव कैसे करेंगे?`, 'दोनों तरीकों की लागत, समय, गुणवत्ता और जोखिम की तुलना के साथ निर्णय।', 'समय आधा मिले तो क्या बदलेंगे?'],
  ] : [
    [`For “${duty}”, how would you apply ${skill} from start to finish?`, `Define the outcome, explain the specific ${skill} steps, and verify the result against an acceptance criterion.`, 'Which check would tell you the work was successful?'],
    [`As a ${role}, how would you investigate a recurring problem involving ${skill}?`, `Reproduce the issue, isolate the ${skill} step that failed, check the evidence and verify the fix.`, 'What evidence would rule out your first hypothesis?'],
    [`Which two approaches to ${skill} would you compare for “${duty}”, and which would you choose?`, 'Compare time, cost, risk and quality against the stated outcome. Explain a trade-off and how to measure it.', 'If the deadline was halved, what would change?'],
  ]
  if (!hi && /\b(sql|mysql|postgresql|database)\b/i.test(skill)) options.unshift([
    `As a ${role}, a report using ${skill} takes 15 seconds. How would you identify and fix the bottleneck?`,
    'Measure a baseline, inspect the execution plan and row counts, check joins and indexes, then compare latency and verify identical results.',
    'What would you check if the new index did not improve performance?',
  ])
  if (!hi && /\b(api|rest|postman)\b/i.test(skill)) options.unshift([
    `Using ${skill}, how would you test an order submission that may be retried after a timeout?`,
    'Test normal, invalid and repeated requests. Verify response codes, persistence, retries and absence of duplicate orders.',
    'How would you simulate a timeout after the order was saved?',
  ])
  // Sales and marketing automation are workflows, not automated software tests.
  const testAutomation = /\b(playwright|selenium|cypress|test automation|automated testing|automation testing)\b/i.test(skill)
    || (/\bautomati(on|ed)\b/i.test(skill) && /\b(QA|software test\w*|SDET|quality assurance)\b/i.test(role))
  if (!hi && testAutomation) options.unshift([
    `A ${skill} check passes locally but fails intermittently in CI. How would you make the result reliable?`,
    'Compare traces and environment settings. Isolate test data, replace fixed delays with observable conditions and verify stability across repeated runs.',
    'How would you tell a flaky test from a real application defect?',
  ])
  if (!hi && /\bregression\b/i.test(skill)) options.unshift([
    `A release changes one calculation and the test window is short. How would you prioritise ${skill}?`,
    'Trace affected dependencies, rank by business impact and likelihood, cover boundary cases and agree what risk remains before release.',
    'Which high-impact case would you run first and why?',
  ])
  if (!hi && /\bfunctional testing\b/i.test(skill)) options.unshift([
    `For ${skill} of “${duty}”, how would you turn an ambiguous requirement into test cases?`,
    'Clarify acceptance criteria with an example, define inputs and expected results, and cover a valid case, a boundary and an invalid state.',
    'What would you do if two reviewers expected different results?',
  ])
  if (!hi && /\b(excel|spreadsheet)\b/i.test(skill)) options.unshift([
    `Two ${skill} reports have different totals. How would you locate the mismatched rows without changing the source?`,
    'Check date filters and key uniqueness, reconcile by a stable ID using a lookup or join, flag missing and duplicate rows, and reconcile the difference.',
    'How would you make the reconciliation repeatable next month?',
  ])
  if (!hi && /\breact\b/i.test(skill)) options.unshift([
    `In ${skill}, an old search response overwrites newer results after a user types quickly. How would you fix it?`,
    'Correlate requests with the current query. Abort obsolete requests or ignore stale responses and verify both possible completion orders.',
    'How would you reproduce the race in a component test?',
  ])
  if (!hi && /\b(payroll|salary)\b/i.test(skill)) options.unshift([
    `In ${skill}, how would you reconcile a mid-month joiner’s first payslip against attendance?`,
    'Verify joining date, policy divisor, payable days, earnings and deductions. Reconcile net pay with the register.',
    'How would you handle a correction after approval?',
  ])
  const [question, evaluationCriteria, followUpInstructions] = options[variation % options.length]
  return { question, evaluationCriteria, followUpInstructions }
}

export function questionShare(q: InterviewQuestion, plan: InterviewQuestion[]) {
  const total = plan.reduce((sum, row) => sum + (row.questionWeight ?? 10), 0)
  return total ? Math.round(1000 * (q.questionWeight ?? 10) / total) / 10 : 0
}

function seedWeight(job: StudioBrief, topic: string) {
  const skill = job.skills.find(s => s.name.trim().toLowerCase() === topic.trim().toLowerCase())
  const criterion = ['Experience', 'अनुभव'].includes(topic) ? 'experience'
    : job.education.length && topic === clean(job.education.join(' / '), 120) ? 'qualification'
    : job.certifications.length && topic === clean(job.certifications.join(' / '), 120) ? 'certifications' : ''
  const weight = skill?.weight || job.criteria.find(c => c.code === criterion)?.weight
  return weight && weight > 0 ? Math.max(1, Math.min(100, Math.round(weight))) : skill?.required ? 20 : 10
}

export function seedQuestions(job: StudioBrief, clientId: number, positionId: number, language: string, difficulty: string, format: QuestionFormat = 'Open') {
  const hi = language === 'hi'
  const rows: InterviewQuestion[] = []
  const weight = (code: string) => job.criteria.find(c => c.code === code)?.weight ?? 0
  const add = (skill: string, question: string, evaluationCriteria: string, followUpInstructions: string) => {
    if (rows.some(q => q.question === question) || rows.length >= 10) return
    rows.push({ id: 0, clientId, positionId, language, difficulty, skill: clean(skill, 120), questionWeight: seedWeight(job, skill), question, evaluationCriteria, followUpInstructions, isActive: true })
  }
  const experience = job.experience ? ` (${job.experience})` : ''
  if (weight('experience') || job.experience) add(hi ? 'अनुभव' : 'Experience',
    hi ? `${job.title}${experience} से मिलता-जुलता अपना कोई काम बताइए। उसमें आपकी ज़िम्मेदारी क्या थी?`
       : `Describe a project relevant to the ${job.title}${experience} role. What did you personally own?`,
    hi ? 'अपने योगदान, काम की अवधि और नतीजे का सत्यापन योग्य उदाहरण।' : 'A specific project, time spent, personal contribution and measurable result. Distinguish team outcomes from individual work.',
    hi ? 'आप क्या अलग करते?' : 'What would you do differently today?')
  const skills = job.skills.filter(s => s.required || weight('preferredSkills') > 0 || !job.criteria.length)
  if (/\b(sales|business development)\b/i.test(job.title)) {
    add(hi ? 'ग्राहक की ज़रूरत' : 'Sales discovery',
      hi ? 'एक नए ग्राहक से पहली बातचीत में आप उनकी ज़रूरत कैसे समझेंगे?' : 'On your first call with a new customer, how would you find out what they need?',
      hi ? 'ग्राहक का लक्ष्य, अभी की समस्या और अगला कदम स्पष्ट करें।' : 'Explore the customer’s goal and current problem. Agree on a specific next step.',
      hi ? 'पहला सवाल क्या पूछेंगे?\nबातचीत के बाद क्या करेंगे?' : 'What would you ask first?\nHow would you follow up after the call?')
    add(hi ? 'बिक्री वार्ता' : 'Sales negotiation',
      hi ? 'ग्राहक कहता है कि आपका दाम ज़्यादा है। आप क्या कहेंगे?' : 'A customer says your price is too high. How would you respond?',
      hi ? 'आपत्ति की वजह समझें, ग्राहक के लिए फ़ायदा बताएँ और सहमति की सीमा में विकल्प दें।' : 'Clarify the objection, relate value to the customer’s need and offer options within the approved terms.',
      hi ? 'अगर ग्राहक छूट ही माँगे तो?\nबात आगे बढ़ी या नहीं, कैसे जानेंगे?' : 'What if the customer insists on a discount?\nHow would you know the discussion went well?')
  }
  const duties = jobDuties(job)
  if (duties.length) add(hi ? 'मुख्य कार्य' : 'Job responsibilities',
    hi ? `काम है “${duties[0]}”। आपके पहले तीन कदम क्या होंगे?` : `The brief says “${duties[0]}”. What are your first three steps?`,
    hi ? 'प्राथमिकताएँ, निर्भरताएँ और परिणाम जाँचने का तरीका।' : 'Clarify the intended deliverable, sequence the work around dependencies and agree on a measurable completion check.',
    hi ? 'सबसे बड़ा जोखिम क्या है?' : 'Which dependency poses the biggest risk?')
  const seen = new Set<string>()
  skills.slice(0, 7).forEach((s, i) => {
    const q = scenario(job, s.name, language, i, 0)
    const variant = seen.has(q.evaluationCriteria) ? scenario(job, s.name, language, i, i % 2 + 1) : q
    seen.add(variant.evaluationCriteria)
    add(s.name, variant.question, variant.evaluationCriteria, variant.followUpInstructions)
  })
  for (const [criterion, values] of [['certifications', job.certifications], ['qualification', job.education]] as const) {
    if (!values.length || (!weight(criterion) && job.criteria.length)) continue
    const topic = clean(values.join(' / '), 120)
    add(topic, hi ? `${topic} से सीखी कौन सी बात आपने काम पर लागू की?` : `How would you apply a principle from ${topic} in the ${job.title} role?`,
      hi ? 'सही सिद्धांत, व्यावहारिक उदाहरण और परिणाम।' : 'Name an accurate principle, explain its application in a real task and how the outcome was verified.',
      hi ? 'उसकी क्या सीमा थी?' : 'What limitation would you need to consider?')
  }
  for (let i = 0; rows.length < 4 && i < 3; i++) {
    const skill = clean(job.title, 120)
    const q = scenario(job, skill, language, i, i)
    add(skill, q.question, q.evaluationCriteria, q.followUpInstructions)
  }
  return applyFormat(rows, format)
}

// Keep the JD topic for each MCQ. The answer key must come from FrevoPilot or the reviewer.
function applyFormat(rows: InterviewQuestion[], format: QuestionFormat) {
  return rows.map((row, i) => format === 'MCQ' || (format === 'Mixed' && i % 2 === 0)
    ? { ...row, ...clearedQuestion('MCQ') } : { ...row, questionType: 'Open' as const })
}

// Start with job-specific prompts. Large batches rotate through distinct angles
// even for a role with only a title and no detailed JD.
export function roomQuestionSeeds(job: StudioBrief, clientId: number, positionId: number, language: string, difficulty: string, count: number, format: QuestionFormat = 'Open') {
  const seeds = seedQuestions(job, clientId, positionId, language, difficulty)
  const angles = language === 'hi'
    ? ['समय सीमा', 'गुणवत्ता जाँच', 'सीमित बजट', 'प्राथमिकताएँ', 'सहयोग', 'जोखिम', 'अधूरी जानकारी', 'ग्राहक की अपेक्षाएँ', 'सुधार', 'सफलता का माप', 'योजना में बदलाव', 'प्रशिक्षण', 'जवाबदेही', 'संसाधन', 'निर्णय']
    : ['Tight deadlines', 'Quality checks', 'Limited budget', 'Priorities', 'Collaboration', 'Risk', 'Incomplete data', 'Customer needs', 'Improvement', 'Success metrics', 'Changing scope', 'Mentoring', 'Accountability', 'Resource constraints', 'Decision making']
  const rows = Array.from({ length: Math.min(40, Math.max(format === 'Mixed' ? 2 : 1, count)) }, (_, i) => {
    if (seeds[i]) return seeds[i]
    const offset = i - seeds.length
    const skill = clean(angles[Math.floor(offset / 3)] + ' · ' + (job.skills[i % job.skills.length]?.name || job.title), 120)
    return { ...seeds[0], skill, questionWeight: seedWeight(job, job.skills[i % job.skills.length]?.name || job.title), ...scenario(job, skill, language, i, offset % 3) }
  })
  return applyFormat(rows, format)
}
