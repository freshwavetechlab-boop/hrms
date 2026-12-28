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

export function profileSteps(job: QuickProfile) {
  const active = (key: string) => job.criteria.includes(key)
  const steps: ProfileStep[] = []
  const add = (title: string, fields: ProfileStep['fields'], required: boolean) => {
    if (fields.length) steps.push({ title, fields, required })
  }
  if (job.minimumMonths != null || active('experience')) add('How much experience does the candidate have?', ['experienceMonths'], job.minimumMonths != null)
  if (job.requiredEducation.length || active('qualification')) add('What is their highest qualification?', ['qualification'], !!job.requiredEducation.length)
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
  const known = (items: string[], answers: string[]) =>
    items.filter(item => answers.some(answer => item.toLowerCase() === answer.toLowerCase()))
  const required = job.requiredSkills.map(skill => skill.name)
  const preferred = job.criteria.includes('preferredSkills') ? job.preferredSkills : []
  const saved = job.draft?.answers
  const { location, noticeDays } = profileDetails(job)
  // On review, keep unconfirmed suggestions unchecked, even if another application
  // subsequently added those skills to the shared candidate profile.
  if (saved) return {
    experienceMonths: saved.experienceMonths ?? undefined, qualification: saved.qualification ?? undefined,
    location, title: saved.title ?? undefined, noticeDays,
    skills: known([...required, ...preferred], saved.skills ?? []),
    certifications: known(job.certifications, saved.certifications ?? []),
  }
  return {
    experienceMonths: job.experienceMonths ?? job.minimumMonths ?? undefined,
    qualification: job.qualification || job.requiredEducation[0] || undefined,
    location,
    title: job.title || undefined,
    noticeDays,
    skills: [...required, ...known(preferred, job.knownSkills)],
    certifications: [...job.certifications],
  }
}

// Only submit visible, reviewed answers. Job requirements alone are never candidate facts.
export function reviewedProfile(job: QuickProfile, draft: ProfileAnswers, skipped: Set<number>) {
  const fields = profileSteps(job).flatMap((step, index) => skipped.has(index) ? [] : step.fields)
  return { version: job.version, ...Object.fromEntries(fields.map(field => [field, draft[field]])) }
}
