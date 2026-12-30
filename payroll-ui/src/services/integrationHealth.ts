export type Check = { state: 'active' | 'error' | 'off' | 'unknown'; detail: string }
export type Report = {
  version: string; checkedAt: string
  checks: Partial<Record<'gateway' | 'origin' | 'desk' | 'deskWs' | 'meet' | 'meetWs' | 'speech' | 'recording' | 'transcript', Check>>
  variables: { name: string; value: string; source: string; secret: boolean }[]
}
export const variable = (data: Report | null, name: string) =>
  data?.variables.find(row => row.name === 'InternalInterviews__' + name)?.value

export function combined(primary?: Check, secondary?: Check): Check | undefined {
  if (primary?.state !== 'active') return primary
  if (secondary?.state !== 'active') return secondary
  return { state: 'active', detail: primary.detail + ' ' + secondary.detail }
}
