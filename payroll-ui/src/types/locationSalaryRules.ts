export type SalaryCityCategory = '' | 'Metro' | 'NonMetro'
export type LocationSalaryCalculation = 'Formula' | 'MonthlyAmount' | 'DailyRate' | 'Percent'
export type LocationSalarySource = 'Template' | 'LocationRule'
export type LocationSalaryScope = 'PerLocation' | 'Monthly'
export type HardshipCategoryRate = { category: string; effectiveFrom: string; rate: number }
export type WageRateUpdate = { wageRate: HardshipCategoryRate & { esicEligibilityDays?: number | null } }
export type HardshipRateUpdate = {
  effectiveFrom: string
  rates: Record<string, number>
  renameFrom?: string
  locationChanges?: { assign: number[]; unassign: number[] }
}

export type LocationSalaryRule = {
  id: string
  componentId: string
  workLocationId?: number | null
  cityCategory?: string | null
  calculationType: LocationSalaryCalculation
  value?: number | null
  formula?: string | null
  baseComponentCode?: string | null
  active: boolean
}
export type LocationSalaryBinding = {
  templateId: string
  componentId: string
  source: LocationSalarySource
  scope: LocationSalaryScope
}
export type LocationSalaryRulesDocument = {
  schemaVersion: number
  clientId: number
  revision: number
  formulaRulesEnabled?: boolean
  locations: { workLocationId: number; cityCategory: string; hardshipCategory?: string }[]
  hardshipRates?: HardshipCategoryRate[]
  wageRates?: WageRateUpdate['wageRate'][]
  rules: LocationSalaryRule[]
  bindings: LocationSalaryBinding[]
  updatedAtUtc?: string | null
  updatedBy?: string
}
export type SaveLocationSalaryRulesRequest = Pick<LocationSalaryRulesDocument, 'locations' | 'rules' | 'bindings' | 'formulaRulesEnabled'> & { expectedRevision: number }
