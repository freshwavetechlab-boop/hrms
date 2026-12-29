export type QuickProfile = {
  company?: string; draft?: ProfileResumeDraft | null; scoringEnabled?: boolean; suggestedNoticeDays?: number
  version: string; profileName: string; criteria: string[]
  experienceRange: string; minimumMonths: number | null
  requiredSkills: { name: string; minimumYears: number; proficiency: string }[]
  preferredSkills: string[]; education: string[]; requiredEducation: string[]; certifications: string[]
  jobLocation: string; jobTitle: string; experienceMonths: number | null
  qualification: string; title: string; location: string; noticeDays: number | null
  knownSkills: string[]; knownCertifications: string[]
}
export type ProfileAnswers = {
  experienceMonths?: number; qualification?: string; title?: string; location?: string; noticeDays?: number
  skills?: string[]; certifications?: string[]
}
export type ProfileResumeDraft = {
  answers: ProfileAnswers; score: number | null; reviewedAtUtc: string; profileName: string
  components: { label: string; weight: number; credit: number; answered: boolean }[]
}

export function profileScorePending(row: { hasProfileDraft?: boolean; atsJobStatus?: string | null }) {
  return row.hasProfileDraft && ['Queued', 'Processing', 'Running', 'Retry'].includes(row.atsJobStatus || '')
}
export type ProfileStep = {
  title: string; fields: (keyof ProfileAnswers)[]; required: boolean
}

// Candidate facts can be reused immediately. Keep job targets out of this object
// so skipping a suggested answer never turns it into evidence for scoring.
export function profileFacts(job: QuickProfile): ProfileAnswers {
  const saved = job.draft?.answers
  const available = (options: string[], known: string[] = []) => options.filter(option =>
    known.some(value => value.toLowerCase() === option.toLowerCase()))
  const skills = [...job.requiredSkills.map(skill => skill.name), ...(job.criteria.includes('preferredSkills') ? job.preferredSkills : [])]
  return {
    experienceMonths: saved?.experienceMonths ?? job.experienceMonths ?? undefined,
    qualification: saved?.qualification?.trim() || job.qualification?.trim() || undefined,
    title: saved?.title?.trim() || job.title?.trim() || undefined,
    location: saved?.location?.trim() || job.location?.trim() || undefined,
    noticeDays: saved?.noticeDays ?? job.noticeDays ?? undefined,
    skills: available(skills, saved ? saved.skills ?? [] : job.knownSkills),
    certifications: available(job.certifications, saved ? saved.certifications ?? [] : job.knownCertifications),
  }
}

export function qualificationSuggestion(job: QuickProfile) {
  return [...job.requiredEducation, ...job.education].find(name => name.trim())?.trim()
    || job.jobTitle?.match(/\b(?:MBA|MCA|BBA|BCA|B\.?Tech|M\.?Tech|B\.?Com|M\.?Com|B\.?Sc|M\.?Sc|PhD|MBBS)\b/i)?.[0]
}

function allSteps(job: QuickProfile) {
  const active = (key: string) => job.criteria.includes(key)
  const steps: ProfileStep[] = []
  const add = (title: string, fields: ProfileStep['fields'], required: boolean) => {
    if (fields.length) steps.push({ title, fields, required })
  }
  if (job.minimumMonths != null || active('experience')) add('How much experience does the candidate have?', ['experienceMonths'], job.minimumMonths != null)
  if (job.requiredEducation.length || job.education.length || active('qualification')) add('What is their highest qualification?', ['qualification'], !!job.requiredEducation.length)
  if (job.requiredSkills.length || (active('preferredSkills') && job.preferredSkills.length)) add('Which skills can you confirm?', ['skills'], !!job.requiredSkills.length)
  if (job.certifications.length) add('Which certifications do they hold?', ['certifications'], true)
  const details: ProfileStep['fields'] = []
  if (active('roleSimilarity')) details.push('title')
  if (active('location')) details.push('location')
  if (active('noticePeriod')) details.push('noticeDays')
  if (!steps.length && !details.length) details.push('title')
  add('Check the remaining profile details', details, false)
  return steps
}

export function profileSteps(job: QuickProfile, editAll = false) {
  const steps = allSteps(job)
  if (editAll) return steps
  const facts = profileFacts(job)
  return steps.map(step => ({ ...step, fields: step.fields.filter(field => {
    if (field === 'skills') return (facts.skills?.length ?? 0) < job.requiredSkills.length
      + (job.criteria.includes('preferredSkills') ? job.preferredSkills.length : 0)
    if (field === 'certifications') return (facts.certifications?.length ?? 0) < job.certifications.length
    return facts[field] == null
  }) })).filter(step => step.fields.length > 0)
}

export function profileDetails(job: QuickProfile) {
  const saved = job.draft?.answers
  const location = saved?.location?.trim() || job.location?.trim()
  const noticeDays = saved?.noticeDays ?? job.noticeDays
  const suggestedLocation = !location && job.criteria.includes('location')
    ? job.jobLocation?.split(/\s*(?:[/;|]|\bor\b)\s*/i).map(s => s.trim()).find(Boolean) : undefined
  const suggestedNotice = noticeDays == null && job.criteria.includes('noticePeriod') ? job.suggestedNoticeDays : undefined
  return { location: location || suggestedLocation, noticeDays: noticeDays ?? suggestedNotice, suggestedLocation, suggestedNotice }
}

export function profileDraft(job: QuickProfile): ProfileAnswers {
  const facts = profileFacts(job)
  const required = job.requiredSkills.map(skill => skill.name)
  const { location, noticeDays } = profileDetails(job)
  return {
    ...facts, location, noticeDays,
    experienceMonths: facts.experienceMonths ?? job.minimumMonths ?? undefined,
    qualification: facts.qualification || qualificationSuggestion(job),
    skills: job.draft ? facts.skills : [...new Set([...required, ...(facts.skills ?? [])])],
    certifications: job.draft ? facts.certifications : [...job.certifications],
  }
}

export function reviewedProfile(job: QuickProfile, draft: ProfileAnswers, skipped: Set<number>, editAll = false) {
  const facts = profileFacts(job)
  const confirmed = new Set(profileSteps(job, editAll).flatMap((step, index) => skipped.has(index) ? [] : step.fields))
  const entries = allSteps(job).flatMap(step => step.fields).map(field => [field, confirmed.has(field) ? draft[field] : facts[field]])
  return { version: job.version, ...Object.fromEntries(entries.filter(([, value]) => Array.isArray(value) ? value.length : value != null && value !== '')) }
}
