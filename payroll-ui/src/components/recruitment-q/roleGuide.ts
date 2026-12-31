export type RoleFields = {
  title: string
  department: string
  location: string
  workOrderId?: number
  openings: number
  experienceMin: number
  experienceMax: number
  salaryBudget: string
  priority: string
  requesterUserId: number
  notes?: string
  qualification?: string
  skills?: string
  preferredSkills?: string
  description: string
}

export const salaryFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })
export const minimumDescriptionWords = 30
export const wordCount = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu)?.length ?? 0
export const upperText = (value?: string) => value?.trim().toUpperCase() || ''

export function experienceYears(value: string) {
  if (/\b(?:months?|mos?)\b/i.test(value)) {
    const months = /^(?:(?:minimum(?: of)?|at least)\s+)?(\d+(?:\.\d+)?)(?:(?:\s*(?:months?|mos?))?\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*\+?\s*(?:months?|mos?)(?:\s+of experience)?$/i.exec(value)
    // The role API accepts two decimal places and ATS rounds minimum years up to whole months.
    return months ? [months[1], months[2] ?? months[1]].map(amount => Math.floor(Number(amount) * 100 / 12) / 100) : []
  }
  return value.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? []
}

export function annualBudget(input: string) {
  const raw = input.toUpperCase().replace(/[₹,]/g, '').replace(/\bINR\b/g, '').trim()
  const match = /^(\d+(?:\.\d{1,2})?)\s*(LPA|LAKHS?|LACS?)?(?:\s*(?:[-–—]|TO)\s*(\d+(?:\.\d{1,2})?)\s*(LPA|LAKHS?|LACS?)?)?$/.exec(raw)
  if (!match) return null
  const salaryMin = Number(match[1]) * (match[2] || match[4] ? 100_000 : 1)
  const salaryMax = match[3] ? Number(match[3]) * (match[4] || match[2] ? 100_000 : 1) : salaryMin
  return salaryMin > 0 && salaryMax >= salaryMin && salaryMax <= Number.MAX_SAFE_INTEGER / 100 ? { salaryMin, salaryMax } : null
}


export type RolePublication = { mode: 'draft' | 'now' | 'schedule'; from?: string; until?: string }
export type RoleSeed = { title: string; department?: string; location?: string; description?: string; experience?: string; skills?: string; qualification?: string }
export type RoleSuggestion = Partial<Omit<RoleFields, 'skills' | 'preferredSkills' | 'requesterUserId' | 'workOrderId'>> & {
  skills?: string[]; preferredSkills?: string[]; responsibilities?: string[]; passScore?: number; rejectScore?: number
}

export function suggestedDuties(source: RoleSuggestion | undefined, values: Partial<RoleFields>) {
  // A user can overwrite a generated role, reuse a seed or attach a different JD.
  if (!source?.description || source.description !== values.description || source.title !== values.title) return []
  return source.responsibilities?.filter(line => line.trim()) ?? []
}

export function suggestedThresholds(input: RoleSuggestion, previous: [number, number]): [number, number] | null {
  const low = input.rejectScore ?? previous[0]
  const high = input.passScore ?? previous[1]
  return Number.isInteger(low) && Number.isInteger(high) && low >= 0 && low < high && high <= 100 ? [low, high] : null
}

export function roleSeedValues(seed: RoleSeed): Partial<RoleFields> {
  const [min, max = min] = experienceYears(seed.experience || '')
  return {
    title: seed.title, department: upperText(seed.department), location: upperText(seed.location),
    description: seed.description?.trim().slice(0, 8000), skills: seed.skills, qualification: seed.qualification,
    ...(min != null && min <= max && max <= 60 ? { experienceMin: min, experienceMax: max } : {}),
  }
}

// The JD parser also supplies general fallbacks. Only reuse role text found in the file.
export function roleDescriptionFromSource(json?: string) {
  if (!json) return ''
  try {
    const source = JSON.parse(json)
    const clean = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
    const text = clean(source.sourceText).toLowerCase()
    const roles = [source.roleSummary, ...(Array.isArray(source.responsibilities) ? source.responsibilities : [])]
    return [...new Set(roles.map(clean).filter(line => line && text.includes(line.toLowerCase())))]
      .join('\n').slice(0, 8000)
  } catch {
    return ''
  }
}

// Replacing an AI draft or choosing another role must not mix in the previous role's facts.
export function replacementFields(patch: Partial<RoleFields>, previous: (keyof RoleFields)[],
  edited: Set<keyof RoleFields>, defaultCity?: string) {
  const defaults: Partial<RoleFields> = { openings: 1, priority: 'Normal', location: defaultCity }
  const cleared = Object.fromEntries(previous.filter(key => !edited.has(key)).map(key => [key, defaults[key]]))
  return { ...cleared, ...patch }
}

export function suggestedFields(draft: RoleSuggestion, edited: Set<keyof RoleFields>) {
  const patch: Partial<RoleFields> = {
    title: draft.title, department: upperText(draft.department), location: upperText(draft.location),
    description: draft.description, openings: draft.openings, skills: draft.skills?.join(', '), qualification: draft.qualification,
    preferredSkills: draft.preferredSkills?.join(', '),
    experienceMin: draft.experienceMin, experienceMax: draft.experienceMax, priority: draft.priority,
    salaryBudget: draft.salaryBudget && annualBudget(draft.salaryBudget) ? draft.salaryBudget : undefined,
  }
  for (const key of Object.keys(patch) as (keyof RoleFields)[])
    if (edited.has(key) || patch[key] == null || patch[key] === '') delete patch[key]
  return patch
}

export const guideSteps = {
  title: ['Role', 'Who are you hiring?'],
  department: ['Department', 'Which team will they join?'],
  location: ['Location', 'Where will they work?'],
  openings: ['Openings', 'How many people do you need?'],
  experience: ['Experience', 'How much experience should they have?'],
  salaryBudget: ['Annual budget', 'What is the yearly budget per person?'],
  requesterUserId: ['Requested by', 'Who is requesting this hire?'],
  priority: ['Priority', 'How urgent is this hire?'],
  description: ['About the job', 'What will they do in this role?'],
  skills: ['Skills', 'Which skills are required?'],
  qualification: ['Qualification', 'What qualification does this role require?'],
  notes: ['Notes', 'Any notes for the hiring team?'],
  ats: ['ATS criteria', 'How should ATS assess this role?'],
  workOrderId: ['Work order', 'Which work order should we link?'],
  brief: ['FrevoPilot', 'What role do you need?'],
  review: ['Review', 'Save this request or publish the job?'],
  all: ['All fields', 'Edit all details'],
} as const
export type GuideStep = keyof typeof guideSteps
export const requiredSteps = ['title', 'department', 'location', 'openings', 'experience', 'salaryBudget', 'requesterUserId', 'priority', 'description'] as const
export function missingRoleSteps(v: Partial<RoleFields>, managers: { value: number }[]) {
  const { experienceMin: min, experienceMax: max } = v
  const complete = {
    title: v.title?.trim(), department: v.department?.trim(), location: v.location?.trim(),
    openings: Number.isInteger(v.openings) && v.openings! > 0 && v.openings! <= 999,
    experience: min != null && max != null && min >= 0 && max <= 60 && max >= min,
    salaryBudget: v.salaryBudget && annualBudget(v.salaryBudget),
    requesterUserId: managers.some(m => m.value === v.requesterUserId),
    priority: v.priority, description: wordCount(v.description || '') >= minimumDescriptionWords,
  }
  return requiredSteps.filter(step => !complete[step])
}

export function indiaToday(now = new Date()) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

export function publicationReady(p: RolePublication, today = indiaToday()) {
  if (p.mode === 'draft') return !p.from && !p.until
  if (p.mode === 'now') return !p.from && (!p.until || p.until >= today)
  return !!p.from && !!p.until && p.from >= today && p.until >= p.from
}
