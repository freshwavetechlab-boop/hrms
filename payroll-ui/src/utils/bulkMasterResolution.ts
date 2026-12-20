export type MasterOption = { field: string; id: number; value: string; detail: string }
export type MasterGroup = {
  key: string
  field: string
  value: string
  kind: 'new' | 'inactive' | 'ambiguous' | 'invalid' | 'invalidId'
  reason: string
  column: number
  // A linked ID can be absent from the file (-1) or inapplicable to this master (null).
  idColumn?: number | null
  canSave: boolean
  shared: boolean
  rows: number[]
  required?: boolean
}
export type MasterReview = { groups: MasterGroup[]; options: MasterOption[] }
export type MasterDecision = { action: 'activate' | 'create' | 'map' | 'clear' | 'skip'; target?: MasterOption }
export type MasterDecisions = Record<string, MasterDecision>

export function masterProgress(groups: MasterGroup[], decisions: MasterDecisions) {
  const skipped = new Set(groups.flatMap(g => decisions[g.key]?.action === 'skip' ? g.rows : []))
  const pending = groups.filter(g => {
    if (g.rows.every(n => skipped.has(n))) return false
    const choice = decisions[g.key]
    return !choice || choice.action === 'map' && !choice.target
  })
  return { skipped, pending }
}

// Work on a copy. A skipped row always wins, including when it has several master issues.
export function applyMasterDecisions(sheet: { headers: string[]; rows: string[][] }, review: MasterReview, decisions: MasterDecisions) {
  const { skipped, pending } = masterProgress(review.groups, decisions)
  if (pending.length) throw Error('Choose what to do with each remaining value.')
  const headers = [...sheet.headers]
  const rows = sheet.rows.map(row => [...row])
  const skippedReasons = new Map<number, string[]>()
  const approvals = new Set<string>()
  const linkedColumns = new Map<string, number>()
  for (const group of review.groups) {
    const choice = decisions[group.key]
    const remaining = group.rows.filter(n => !skipped.has(n))
    for (const n of group.rows) {
      if (n < 2 || n > rows.length + 1) throw Error('The rows have changed. Check the upload again.')
      if (!skipped.has(n)) continue
      const column = group.kind === 'invalidId' ? group.idColumn : group.column
      const field = column != null && column >= 0 ? headers[column] : group.field
      const reason = field + ' — “' + group.value + '” · ' + group.reason
      skippedReasons.set(n, [...(skippedReasons.get(n) ?? []), reason])
    }
    if (!remaining.length) continue
    if (choice.action === 'activate' || choice.action === 'create') {
      if (!group.canSave || group.kind !== (choice.action === 'activate' ? 'inactive' : 'new'))
        throw Error('Choose an available action for ' + group.field + '.')
      approvals.add(group.key)
      continue
    }
    if (choice.action === 'clear' && group.required) throw Error(group.field + ' is required.')
    const target = choice.action === 'map' ? choice.target : undefined
    if (target && !review.options.some(o => o.field === group.field && o.id === target.id && o.value === target.value))
      throw Error('Choose an active value for ' + group.field + '.')
    let idColumn = group.idColumn
    if (target && idColumn === -1) {
      if (!linkedColumns.has(group.field)) linkedColumns.set(group.field, headers.push(group.field + ' Id') - 1)
      idColumn = linkedColumns.get(group.field)
    }
    for (const n of remaining) {
      const row = rows[n - 2]
      if (group.column >= 0 && (target || group.kind !== 'invalidId')) row[group.column] = target?.value ?? ''
      if (idColumn != null && idColumn >= 0) row[idColumn] = target ? String(target.id) : ''
    }
  }
  const kept = rows.filter((_, i) => !skipped.has(i + 2))
  for (const row of kept) while (row.length < headers.length) row.push('')
  return { headers, rows: kept, approvals: [...approvals], skippedReasons }
}
