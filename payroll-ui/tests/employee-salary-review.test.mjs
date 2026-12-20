import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/EmployeeImportReviewModal.tsx', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function reviewDependency(path, imports) {
  const exports = {}
  const input = readFileSync(new URL(path, import.meta.url), 'utf8')
  const code = ts.transpileModule(input, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, name => imports[name] ?? {})
  return exports
}
const issues = reviewDependency('../src/utils/employeeImportIssues.ts', {})
const checks = reviewDependency('../src/components/EmployeeImportChecks.tsx', {
  'react/jsx-runtime': jsx, '../utils/employeeImportIssues': issues, '../utils/employeePreviewCodes': { employeeCodeRowName: () => 'Example' }
})

// Drive the drawer's JSX controls and submitted decisions without an API or browser service.
function drawer(rows, extras = {}) {
  const state = [], effects = []
  let cursor, tree, submitted
  const react = {
    Fragment: jsx.Fragment,
    useMemo: build => build(),
    useRef: initial => {
      const slot = cursor++
      if (!(slot in state)) state[slot] = { current: initial }
      return state[slot]
    },
    useState: initial => {
      const slot = cursor++
      if (!(slot in state)) state[slot] = initial
      return [state[slot], next => { state[slot] = typeof next === 'function' ? next(state[slot]) : next }]
    },
    useEffect: effect => { if (!tree) effects.push(effect) },
  }
  const exports = {}
  new Function('exports', 'require', compiled)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === '../utils/employeeImportIssues') return issues
    if (path === './EmployeeImportChecks') return checks
    return {}
  })
  const props = { open: true, operation: 'update', mappedSalaryImport: true,
    review: { reviewToken: 'token', totalRows: rows.length, rows, canImport: true }, onConfirm: decisions => { submitted = decisions }, ...extras }
  const render = () => { cursor = 0; tree = exports.default(props) }
  render()
  effects.splice(0).forEach(run => run())
  render()
  function find(matches, node) {
    if (Array.isArray(node)) return node.map(item => find(matches, item)).find(Boolean)
    if (!node?.props) return
    if (matches(node.props)) return node.props
    if ((node.props.row || node.props.evidence || node.props.cells) && typeof node.type === 'function') return find(matches, node.type(node.props))
    return find(matches, node.props.children ?? []) || find(matches, node.props.title ?? []) || find(matches, node.props.footer ?? [])
  }
  return { render, popup: id => find(p => p['data-testid'] === 'employee-' + id, tree),
    refresh: review => {
      props.review = review
      tree = undefined
      render()
      effects.splice(0).forEach(run => run())
      render()
    },
    cardControl: (number, id) => find(p => p['data-testid'] === 'employee-import-' + id,
      find(p => p['data-row-number'] === number, tree)?.children),
    control: id => find(p => p['data-testid'] === `employee-import-${id}`, tree),
    row: number => find(p => p.row?.rowNumber === number, tree), result: () => submitted,
    rowAlert: number => {
      const card = find(p => p['data-row-number'] === number, tree)
      return find(p => p['data-testid'] === 'employee-import-row-conflict', card?.children)
    },
    text: () => {
      const read = node => {
        if (Array.isArray(node)) return node.map(read).join(' ')
        if (typeof node === 'string' || typeof node === 'number') return String(node)
        if (!node?.props) return ''
        return [read(typeof node.type === 'function' ? node.type(node.props) : node.props.children), read(node.props.title), read(node.props.footer), read(node.props.message), read(node.props.description)].join(' ')
      }
      return read(tree)
    } }
}

test('import asks to clear optional values before offering to download exceptions and skip only those rows', async () => {
  const bad = { rowNumber: 2, sheet: 'Employees', matchStatus: 'Blocked', blockingReasons: ['PAN — Enter 10 characters.'], clearableColumns: [2] }
  const clean = { rowNumber: 3, sheet: 'Employees', matchStatus: 'New', blockingReasons: [] }
  let cleared, downloaded
  const d = drawer([bad, clean], { operation: 'upsert', mappedSalaryImport: false,
    uploadSheet: { name: 'Employees', headers: ['Employee Code', 'First Name', 'PAN'], rows: [['A', 'One', 'BAD'], ['B', 'Two', '']] },
    onClearConflicts: rows => { cleared = rows }, onDownloadIssues: async rows => { downloaded = rows } })
  assert.equal(d.popup('skip-exceptions'), undefined)
  d.popup('clear-values').onClick()
  assert.deepEqual(cleared.map(row => row.rowNumber), [2])
  assert.equal(downloaded, undefined)
  assert.equal(d.result(), undefined, 'cleaning must trigger a new review, never submit the old token')
  d.popup('keep-values').onClick()
  d.render()
  await d.popup('skip-exceptions').onClick()
  assert.deepEqual(downloaded.map(row => row.rowNumber), [2])
  assert.deepEqual(d.result(), [{ rowNumber: 2, sheet: 'Employees', action: 'skip' }])
})

test('Review individually clears one row, hides empty comparisons and preserves an explicit skip after recheck', () => {
  const duplicate = (number, other) => ({ rowNumber: number, sheet: 'Employees', matchStatus: 'Blocked',
    blockingReasons: ['Mobile is also supplied on workbook row(s) ' + other + '.'], clearableColumns: [2],
    identityEvidence: [{ field: 'mobile', uploadedValue: '98••••3210', candidates: [] }] })
  const rows = [duplicate(2, 3), duplicate(3, 2), matched(4)]
  let clear
  const d = drawer(rows, { operation: 'upsert', mappedSalaryImport: false,
    uploadSheet: { name: 'Employees', headers: ['Employee Code', 'First Name', 'Mobile'], rows: [['S1', 'One', '9876543210'], ['S2', 'Two', '9876543210'], ['EMP4', 'Three', '']] },
    onClearConflicts: (issues, individual) => { clear = { issues, individual } }, onDownloadIssues: async () => {} })
  d.popup('keep-values').onClick()
  d.render()
  d.popup('review-individually').onClick()
  d.render()
  assert.equal(d.cardControl(2, 'identity-evidence'), undefined)
  assert.ok(d.cardControl(2, 'conflict-values'))
  assert.match(d.text(), /Mobile\s+9876543210\s+Will clear/)
  assert.doesNotMatch(d.text(), /98••••3210/)
  assert.equal(d.cardControl(4, 'decision-clear'), undefined)
  d.cardControl(3, 'decision-skip').onClick()
  d.row(4).onFieldChoice('salaryInput:12', 'keepExisting')
  d.row(4).onChoose('update')
  d.render()
  assert.match(d.cardControl(2, 'decision-clear').title, /Mobile.*row 2/)
  d.cardControl(2, 'decision-clear').onClick()
  assert.equal(clear.individual, true)
  assert.deepEqual(clear.issues.map(row => row.rowNumber), [2])
  const refreshed = [2, 3].map(rowNumber => ({ rowNumber, sheet: 'Employees', matchStatus: 'New', blockingReasons: [] }))
  d.refresh({ reviewToken: 'rechecked', totalRows: 3, canImport: true, rows: [...refreshed, rows[2]] })
  assert.equal(d.result(), undefined)
  assert.equal(d.row(2), undefined)
  assert.doesNotMatch(d.text(), /9876543210/)
  assert.equal(d.row(3).decision, 'skip')
  assert.equal(d.row(4).decision, 'update')
  assert.equal(d.row(4).fieldChoices['salaryInput:12'], 'keepExisting')
  assert.equal(d.control('review-confirm').disabled, true)
  d.control('review-acknowledge').onChange({ target: { checked: true } })
  d.render()
  d.control('review-confirm').onClick()
  assert.deepEqual(d.result().map(row => [row.rowNumber, row.action]), [[3, 'skip'], [4, 'update']])
})

test('the popup and individual card show the same exact flagged upload values and mark only cells Clear will remove', () => {
  const row = { rowNumber: 3, sheet: 'Employees', matchStatus: 'Blocked', clearableColumns: [2, 3],
    blockingReasons: ['Bank Account — Enter all digits.', 'IFSC — Enter 11 characters.', 'Designation — This role is inactive.'] }
  const uploadSheet = { name: 'Employees', headers: ['Employee Code', 'Mobile', 'Account No', 'IFSC Code', 'Designation', 'PAN'],
    rows: [['S1', '9876543210', '001000', 'BANK0123456', 'Other', 'ABCDE1234Q'], ['S2', '9876543210', '00023x', 'AB C', 'Old role', 'FCDEH1234P']] }
  const d = drawer([row], { uploadSheet, onClearConflicts() {}, onDownloadIssues: async () => {} })
  const check = () => {
    const text = d.text()
    assert.match(text, /Account No\s+00023x\s+Will clear/)
    assert.match(text, /IFSC Code\s+AB C\s+Will clear/)
    assert.match(text, /Designation\s+Old role/)
    assert.doesNotMatch(text, /Old role\s+Will clear|9876543210|001000|FCDEH1234P/)
  }
  check()
  d.popup('keep-values').onClick()
  d.render()
  assert.doesNotMatch(d.text(), /Will clear/)
  d.popup('review-individually').onClick()
  d.render()
  check()
  assert.equal(d.cardControl(3, 'identity-evidence'), undefined)
})

test('Employee Master comparison lists only real matches and omits empty evidence rows', () => {
  const row = { ...matched(2), identityEvidence: [
    { field: 'employeeCode', label: 'Employee Code', uploadedValue: 'EMP2', candidates: [{ employeeId: 2, employeeCode: 'EMP2', existingValue: 'EMP2' }] },
    { field: 'mobile', label: 'Mobile', uploadedValue: '98••••3210', candidates: [] },
    { field: 'pan', label: 'PAN', uploadedValue: 'AB•••12', candidates: [{ employeeId: 2, employeeCode: 'EMP2', existingValue: '' }] }
  ] }
  const d = drawer([row])
  assert.ok(d.cardControl(2, 'identity-evidence'))
  assert.match(d.text(), /Matches in Employee Master/)
  assert.match(d.text(), /EMP2/)
  assert.doesNotMatch(d.text(), /98••••3210|AB•••12/)
})

function matched(id, field = 'salaryInput:12') {
  const code = 'EMP' + id, changes = [{ field, payrollImpact: true }]
  return { rowNumber: id, sheet: 'Employees', proposedEmployeeCode: code, matchedEmployeeId: id, matchedEmployeeCode: code,
    changes, matchStatus: 'MatchedByEmployeeCode', candidateEmployees: [{ employeeId: id, employeeCode: code, changes }],
    identityEvidence: [{ field: 'employeeCode', uploadedValue: code, candidates: [{ employeeId: id, employeeCode: code }] }] }
}

test('each import card shows its actual validation reasons in the red alert', () => {
  const cases = [
    ['Aadhaar belongs to employee SYN001, not SYN002.', 'PAN is also supplied on workbook row(s) 12.'],
    ['Mobile belongs to employee SYN003, not SYN004.'],
    ['Work email belongs to employee SYN005, not SYN006.'],
    ['Bank Account is also supplied on workbook row(s) 13.'],
    ['Annual CTC must be a positive number.']
  ]
  const rows = cases.map((blockingReasons, i) => ({
    ...matched(i + 2),
    matchStatus: i === 1 ? 'IdentityConflict' : 'Blocked',
    canResolveConflict: i === 1,
    blockingReasons
  }))
  const review = drawer(rows, { operation: 'upsert', mappedSalaryImport: false })
  for (const [i, reasons] of cases.entries()) {
    const rowNumber = i + 2
    const alert = review.rowAlert(rowNumber)
    assert.equal(alert.type, 'error')
    assert.match(alert.message, new RegExp(`row ${rowNumber}`, 'i'))
    assert.deepEqual(alert.description.props.children.map(item => item.props.children), reasons)
  }
  assert.equal(review.row(2).decision, 'skip')
  assert.equal(review.row(3).decision, undefined)
})

test('Select all shows full, partial and empty selection and toggles the actual salary rows', () => {
  const rows = [matched(2), matched(3)], d = drawer(rows)
  const select = () => d.control('select-all')
  const state = () => [select().checked, select().indeterminate, Boolean(select().disabled)]
  assert.deepEqual(state(), [true, false, false])
  select().onChange({ target: { checked: false } }); d.render()
  assert.deepEqual(state(), [false, false, false])
  assert.equal(d.control('accept-salary').disabled, true)
  d.row(2).onSelected(true); d.render()
  assert.deepEqual(state(), [false, true, false])
  select().onChange({ target: { checked: true } }); d.render()
  assert.deepEqual(state(), [true, false, false])
  assert.ok(d.row(2).selected && d.row(3).selected)
  assert.equal(d.control('accept-salary').children.join(''), 'Accept matched salary updates (2)')
  assert.equal(drawer([]).control('select-all').disabled, true)
  assert.equal(drawer(rows, { busy: true }).control('select-all').disabled, true)
})

test('bulk salary action confirms exact checked salary matches and preserves separate decisions', () => {
  const rows = [matched(2), { ...matched(3, 'annualCtc'), matchStatus: 'MatchedByEmployeeId' }, matched(4, 'salaryTemplateId'), matched(5), matched(6)]
  const d = drawer(rows)
  d.row(4).onSelected(false)
  d.row(5).onChoose('skip')
  d.row(6).onFieldChoice('salaryInput:12', 'keepExisting')
  d.render()
  assert.equal(d.control('accept-salary').children.join(''), 'Accept matched salary updates (2)')
  d.control('accept-salary').onClick()
  d.render()
  assert.equal(d.control('accept-salary').disabled, true)
  assert.equal(d.row(4).decision, undefined)
  assert.equal(d.row(5).decision, 'skip')
  assert.deepEqual(d.row(6).fieldChoices, { 'salaryInput:12': 'keepExisting' })
  assert.equal(d.control('review-confirm').disabled, true)
  d.row(4).onChoose('skip')
  d.row(6).onChoose('update')
  d.control('review-acknowledge').onChange({ target: { checked: true } })
  d.render()
  assert.equal(d.control('review-confirm').disabled, false)
  d.control('review-confirm').onClick()
  assert.deepEqual(d.result().slice(0, 2), [
    { rowNumber: 2, sheet: 'Employees', action: 'update', employeeId: 2, fieldChoices: { 'salaryInput:12': 'useImported' } },
    { rowNumber: 3, sheet: 'Employees', action: 'update', employeeId: 3, fieldChoices: { annualCtc: 'useImported' } },
  ])
})

test('salary action excludes profile changes, secondary identity matches and conflicts; other workflows retain their controls', () => {
  const mixed = matched(3)
  mixed.changes.push({ field: 'bankAccountNo', sensitive: true })
  const ambiguous = matched(4)
  ambiguous.candidateEmployees.push({ employeeId: 90, changes: [] })
  const rows = [matched(2, 'salaryTemplateId'), mixed, ambiguous, { ...matched(5), matchStatus: 'ProbableDuplicate' },
    { ...matched(6), blockingReasons: ['Conflicting source data'] }, { ...matched(7), identityEvidence: [] }, matched(8, 'salaryJson')]
  const d = drawer(rows)
  assert.equal(d.control('accept-salary').children.join(''), 'Accept matched salary updates (1)')
  d.control('accept-salary').onClick()
  d.render()
  assert.deepEqual(d.row(2).fieldChoices, { salaryTemplateId: 'useImported' })
  for (const id of [3, 4, 5, 7, 8]) assert.equal(d.row(id).decision, undefined)
  assert.equal(d.row(6).decision, 'skip')
  for (const props of [{ mappedSalaryImport: false }, { operation: 'upsert' }, { operation: 'insert' }]) {
    assert.equal(drawer(rows, props).control('accept-salary'), undefined)
  }
})

test('one explicit action confirms 46 mixed updates with two skipped rows still selected', () => {
  const rows = Array.from({ length: 48 }, (_, i) => {
    const row = matched(i + 2)
    row.changes.push({ field: 'mobile', sensitive: true }, { field: 'designation', payrollImpact: false })
    if (i >= 46) row.blockingReasons = ['Duplicate source identifier']
    return row
  })
  const d = drawer(rows)
  d.row(2).onFieldChoice('mobile', 'keepExisting')
  d.render()
  assert.equal(d.control('accept-salary'), undefined)
  const action = d.control('bulk-import')
  assert.equal(action.disabled, false)
  assert.match(action.children.join(''), /Confirm 46 updates/)
  action.onClick()
  d.render()
  assert.equal(d.result(), undefined)
  assert.equal(d.control('review-confirm').disabled, true)
  assert.equal(d.row(2).decision, 'update')
  assert.deepEqual(d.row(2).fieldChoices, { mobile: 'keepExisting', 'salaryInput:12': 'useImported' })
  assert.deepEqual(d.row(3).fieldChoices, { mobile: 'useImported', 'salaryInput:12': 'useImported' })
  assert.equal(d.row(48).decision, 'skip')
  assert.equal(d.control('bulk-import').disabled, true)
  d.control('review-acknowledge').onChange({ target: { checked: true } })
  d.render()
  assert.equal(d.control('review-confirm').disabled, false)
  d.control('review-confirm').onClick()
  assert.equal(d.result().filter(row => row.action === 'update').length, 46)
  assert.equal(d.result().filter(row => row.action === 'skip').length, 2)
})

test('bulk confirmation skips uncertain targets, other owners, unselected and insert-only decisions', () => {
  const exact = matched(2)
  const duplicateTarget = { ...matched(3), matchedEmployeeId: 2 }
  const conflict = { ...matched(4), canResolveConflict: true, matchStatus: 'IdentityConflict', blockingReasons: ['Conflicting identifiers'] }
  const otherOwner = matched(5)
  otherOwner.identityEvidence.push({ field: 'workEmail', uploadedValue: 'synthetic@example.test', candidates: [{ employeeId: 99 }] })
  const ambiguous = matched(6)
  ambiguous.candidateEmployees.push({ employeeId: 90 })
  const unselected = matched(7)
  const probable = { ...matched(8), matchStatus: 'ProbableDuplicate' }
  const unique = { ...matched(9), matchStatus: 'MatchedByIdentifiers' }
  const rows = [exact, duplicateTarget, conflict, otherOwner, ambiguous, unselected, probable, unique]
  const d = drawer(rows, { operation: 'upsert' })
  d.row(7).onSelected(false)
  d.render()
  assert.match(d.control('bulk-import').children.join(''), /Confirm 1 updates?/)
  d.control('bulk-import').onClick()
  d.render()
  assert.equal(d.row(9).decision, 'update')
  for (const id of [2, 3, 4, 5, 6, 7, 8]) assert.equal(d.row(id).decision, undefined)
  assert.equal(d.control('review-confirm').disabled, true)
  assert.equal(drawer(rows, { operation: 'insert' }).control('bulk-import').disabled, true)
})

function duplicates() {
  const group = { key: 'employee:42', employeeId: 42, employeeCode: 'SYN042', employeeName: 'Synthetic Person', rows: [
    { rowNumber: 7, sheet: 'Employees', employeeCode: 'SYN042', employeeName: 'Synthetic Person' },
    { rowNumber: 8, sheet: 'Employees', employeeCode: 'SYN042', employeeName: 'Synthetic Person · prior-period one day' },
  ] }
  return [7, 8].map(rowNumber => ({ ...matched(42), rowNumber, proposedEmployeeCode: 'SYN042', matchedEmployeeCode: 'SYN042',
    matchedEmployeeName: group.employeeName, matchStatus: 'DuplicateWorkbookRows', blockingReasons: [], duplicateGroup: group,
    identityEvidence: [{ field: 'employeeCode', uploadedValue: 'SYN042', candidates: [{ employeeId: 42, employeeCode: 'SYN042' }] }] }))
}

test('download issues covers the whole review, preserves manual choices and prepares only safe updates', async () => {
  const exports = []
  const blocked = { ...matched(3), matchStatus: 'Blocked', blockingReasons: ['Invalid mobile'] }
  const uncertain = { ...matched(4), matchStatus: 'IdentityConflict', canResolveConflict: true, blockingReasons: ['Check PAN'] }
  const approved = { ...matched(5), matchStatus: 'IdentityConflict', canResolveConflict: true, blockingReasons: ['Check email'] }
  const rows = [matched(2), blocked, uncertain, approved, { ...matched(6), matchStatus: 'ProbableDuplicate' }, ...duplicates(),
    { rowNumber: 9, sheet: 'Employees', matchStatus: 'New', changes: [] }]
  const d = drawer(rows, { operation: 'upsert', onDownloadIssues: async rows => exports.push(rows.map(row => row.rowNumber)) })
  d.row(2).onFieldChoice('salaryInput:12', 'keepExisting')
  d.row(5).onTarget(5)
  d.row(5).onFieldChoice('salaryInput:12', 'keepExisting')
  d.row(4).onSelected(false)
  d.render()
  await d.control('export-issues').onClick()
  d.render()
  assert.deepEqual(exports, [[3, 4, 6, 7, 8]])
  assert.equal(d.result(), undefined)
  assert.equal(d.control('review-confirm').disabled, true)
  d.control('review-acknowledge').onChange({ target: { checked: true } })
  d.render()
  assert.equal(d.control('review-confirm').disabled, false)
  d.control('review-confirm').onClick()
  assert.deepEqual(d.result().filter(row => row.action === 'skip').map(row => row.rowNumber), exports[0])
  assert.deepEqual(d.result().filter(row => row.action === 'update').map(row => row.employeeId), [2, 5])
  assert.equal(d.result()[0].fieldChoices['salaryInput:12'], 'keepExisting')
})

test('failure keeps review decisions intact and an all-blocked upload allows export only', async () => {
  const row = { ...matched(2), matchStatus: 'Blocked', blockingReasons: ['Check Aadhaar'] }
  const d = drawer([row, matched(3)], { onDownloadIssues: async () => { throw Error('Could not read the sheet') } })
  await d.control('export-issues').onClick()
  d.render()
  assert.equal(d.row(3).decision, undefined)
  assert.match(d.text(), /Could not read the sheet/)
  let downloaded
  const blocked = drawer([row], { review: { reviewToken: 'token', totalRows: 1, rows: [row], canImport: false },
    onDownloadIssues: async rows => { downloaded = rows } })
  assert.equal(blocked.control('export-issues').disabled, false)
  await blocked.control('export-issues').onClick()
  blocked.render()
  assert.equal(downloaded.length, 1)
  blocked.control('review-acknowledge').onChange({ target: { checked: true } })
  blocked.render()
  assert.equal(blocked.control('review-confirm').disabled, true)
})

test('duplicate row chooser shows employee identity and source rows, keeps one row and requires its own field review', () => {
  const source = duplicates(), original = structuredClone(source), d = drawer(source)
  assert.match(d.text(), /Duplicate rows for\s+Synthetic Person/)
  assert.match(d.text(), /SYN042/)
  assert.match(d.text(), /Row 7 and Row 8/)
  assert.match(d.text(), /prior-period one day/)
  assert.doesNotMatch(d.text(), /Conflicting identity - this row cannot be resolved here/)
  assert.equal(d.row(7).decision, undefined)
  assert.equal(d.row(8).decision, undefined)
  assert.equal(d.control('bulk-import').disabled, true)
  d.control('duplicate-keep-7').onClick(); d.render()
  assert.equal(d.row(7).decision, 'update')
  assert.equal(d.row(8).decision, 'skip')
  assert.deepEqual(d.row(7).fieldChoices, {})
  d.control('review-acknowledge').onChange({ target: { checked: true } }); d.render()
  assert.equal(d.control('review-confirm').disabled, true)
  d.row(7).onFieldChoice('salaryInput:12', 'useImported'); d.render()
  assert.equal(d.control('review-confirm').disabled, false)
  d.control('review-confirm').onClick()
  assert.deepEqual(d.result(), [
    { rowNumber: 7, sheet: 'Employees', action: 'update', employeeId: 42, fieldChoices: { 'salaryInput:12': 'useImported' } },
    { rowNumber: 8, sheet: 'Employees', action: 'skip' },
  ])
  assert.deepEqual(source, original)
  assert.equal(d.control('conflicts-tile').disabled, true)
  d.control('duplicate-keep-8').onClick(); d.render()
  assert.equal(d.row(7).decision, 'skip')
  assert.equal(d.row(8).decision, 'update')
  assert.equal(d.control('review-acknowledge').checked, false)
  assert.equal(d.control('review-confirm').disabled, true)
})

test('bulk and row-level actions cannot retain both duplicate rows or accept their fields before an explicit choice', () => {
  const d = drawer([...duplicates(), matched(10)])
  d.control('bulk-import').onClick(); d.render()
  assert.equal(d.row(10).decision, 'update')
  assert.equal(d.row(7).decision, undefined)
  assert.equal(d.row(8).decision, undefined)
  d.row(7).onChoose('update'); d.render()
  assert.equal(d.row(7).decision, 'update')
  assert.equal(d.row(8).decision, 'skip')
  d.row(8).onChoose('update'); d.render()
  assert.equal(d.row(7).decision, 'skip')
  assert.equal(d.row(8).decision, 'update')
  assert.equal(drawer(duplicates(), { operation: 'insert' }).control('duplicate-keep-7').disabled, true)
  const invalid = duplicates()
  invalid[1].blockingReasons = ['Foreign PAN owner']
  const blocked = drawer(invalid)
  assert.equal(blocked.control('duplicate-keep-7'), undefined)
  assert.equal(blocked.row(7).decision, 'skip')
  assert.equal(blocked.row(8).decision, 'skip')
  assert.match(blocked.text(), /Row 7 needs correction/)
  assert.equal(blocked.rowAlert(8).description.props.children[0].props.children, 'Foreign PAN owner')
})

test('retained duplicate reviews later salary and custom changes from the authoritative row even when candidate changes differ', () => {
  const rows = duplicates()
  rows.forEach(row => {
    row.candidateEmployees[0].changes = [{ field: 'firstName', oldValue: 'Old', newValue: 'New' }]
    row.changes = [{ field: 'salaryInput:12', label: 'Basic amount', payrollImpact: true },
      { field: 'CUSTOM:0002:PERSONAL:OTHER', label: 'Configured sensitive value', sensitive: true }]
  })
  const d = drawer(rows)
  d.control('duplicate-keep-7').onClick()
  d.control('review-acknowledge').onChange({ target: { checked: true } }); d.render()
  assert.equal(d.control('review-confirm').disabled, true)
  assert.match(d.text(), /Basic amount/)
  assert.match(d.text(), /Configured sensitive value/)
  d.row(7).onFieldChoice('salaryInput:12', 'useImported'); d.render()
  assert.equal(d.control('review-confirm').disabled, true)
  d.row(7).onFieldChoice('CUSTOM:0002:PERSONAL:OTHER', 'keepExisting'); d.render()
  assert.equal(d.control('review-confirm').disabled, false)
  d.control('review-confirm').onClick()
  assert.deepEqual(d.result()[0].fieldChoices, { 'salaryInput:12': 'useImported', 'CUSTOM:0002:PERSONAL:OTHER': 'keepExisting' })
})

test('Conflicts tile is an accessible control which scrolls and focuses the target inside its Drawer body', () => {
  const d = drawer(duplicates()), scrolls = [], focuses = [], selectors = []
  const scroller = { scrollTop: 100, getBoundingClientRect: () => ({ top: 20 }), scrollTo: position => scrolls.push(position) }
  const target = { closest: selector => { assert.equal(selector, '.ant-drawer-body'); return scroller },
    getBoundingClientRect: () => ({ top: 450 }), focus: options => focuses.push(options) }
  d.control('review').ref.current = { querySelector: selector => { selectors.push(selector); return target } }
  const tile = d.control('conflicts-tile')
  assert.equal(tile.type, 'button')
  assert.equal(tile.disabled, false)
  assert.equal(tile['aria-label'], 'Go to conflict rows (2)')
  tile.onClick()
  assert.deepEqual(selectors, ['[data-conflict-target="true"]'])
  assert.deepEqual(scrolls, [{ top: 518, behavior: 'smooth' }])
  assert.deepEqual(focuses, [{ preventScroll: true }])
  assert.equal(drawer([matched(2)]).control('conflicts-tile').disabled, true)
})
