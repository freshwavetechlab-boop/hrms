export type ExperienceUnit = 'years' | 'months'

const durationNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })

export function formatExperienceEquivalent(value: number | null | undefined, unit: ExperienceUnit) {
  if (value == null || !Number.isFinite(value) || value < 0) return ''
  const converted = unit === 'years' ? value * 12 : value / 12
  const rounded = Number(converted.toFixed(2))
  const amount = `${Math.abs(converted - rounded) > 0.000001 ? '≈' : ''}${durationNumber.format(rounded)}`
  const otherUnit = unit === 'years' ? 'month' : 'year'
  return `${amount} ${otherUnit}${rounded === 1 ? '' : 's'}`
}

export function recruitmentExperienceFieldUnit(semanticCodes: readonly string[], stableFieldCode: string): ExperienceUnit | undefined {
  const explicitCodes = semanticCodes.map(code => code.trim().toUpperCase()).filter(Boolean)
  const codes = explicitCodes.length ? explicitCodes : [stableFieldCode.trim().toUpperCase()]
  if (codes.includes('TOTAL_EXPERIENCE_MONTHS')) return 'months'
  if (codes.includes('TOTAL_EXPERIENCE_YEARS')) return 'years'
}
