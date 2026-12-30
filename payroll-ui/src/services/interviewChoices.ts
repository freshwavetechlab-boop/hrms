// Normalize for duplicate detection only. The submitted option must match the
// original text on the question event, including accents and punctuation.
export function validInterviewChoices(options?: string[]): options is string[] {
  if (!Array.isArray(options) || options.length !== 4) return false
  const seen = new Set<string>()
  for (const option of options) {
    if (typeof option !== 'string') return false
    const text = option.trim()
    if (!text || text.length > 300 || /\p{Cc}/u.test(text)) return false
    seen.add(text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toUpperCase())
  }
  return seen.size === 4
}

export function selectedInterviewChoice(options: string[] | undefined, text: string) {
  return validInterviewChoices(options) && options.includes(text) ? text : ''
}
