import type { BillingReportScopes } from './billingInvoiceLayout'

export function billingStates(scopes?: BillingReportScopes) {
  const map = new Map<string, { name: string; ids: number[] }>()
  for (const location of scopes?.locations ?? []) {
    const name = location.state?.trim()
    if (!name) continue
    const key = name.toLowerCase()
    const state = map.get(key) ?? { name, ids: [] }
    state.ids.push(location.id)
    map.set(key, state)
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name)).map(state => {
    const regions = (scopes?.regions ?? []).filter(r => r.locationIds.length && r.locationIds.every(id => state.ids.includes(id)))
    const covered = state.ids.every(id => regions.some(r => r.locationIds.includes(id)))
    return { ...state, regions, covered, wholeClient: scopes?.locations.length === state.ids.length }
  })
}


// A state preset can only start a new region. Never repurpose a saved template or
// take a site away from an existing region when the user switches the dropdown.
export function newStateRegions(scopes?: BillingReportScopes) {
  const assigned = new Set(scopes?.regions.flatMap(region => region.locationIds))
  return billingStates(scopes).flatMap(state => {
    if (state.ids.some(id => assigned.has(id))) return []
    const anchor = scopes?.locations.find(site => site.active && state.ids.includes(site.id))
    return anchor ? [{ id: anchor.id, name: state.name, ids: state.ids }] : []
  })
}
