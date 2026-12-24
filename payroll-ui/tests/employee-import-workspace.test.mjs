import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as jsx from 'react/jsx-runtime'

// Execute the real page's drawer props/callbacks, including the reported
// Review -> Cancel -> Edit sequence. No API or employee data is changed.
const source = readFileSync(new URL('../src/pages/EmployeePage.tsx', import.meta.url), 'utf8')
const ast = ts.createSourceFile('EmployeePage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const nodes = new Map()
function visit(node) {
  if (ts.isJsxSelfClosingElement(node) && ['EmployeeRosterReconciliation', 'EmployeeImportReviewModal', 'ImportReportingManagers', 'BulkUploadPreviewModal', 'SmartBulkUploadMapper'].includes(node.tagName.getText(ast))) nodes.set(node.tagName.getText(ast), node)
  ts.forEachChild(node, visit)
}
visit(ast)
function attribute(component, name, env) {
  const attr = nodes.get(component).attributes.properties.find(item => item.name?.getText(ast) === name)
  assert.ok(attr, `${component}.${name}`)
  if (!attr.initializer) return true
  const expression = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression.getText(ast) : attr.initializer.getText(ast)
  const compiled = ts.transpileModule(`const value = (${expression});`, { fileName: 'attribute.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  return new Function('require', 'exports', ...Object.keys(env), `${compiled};return value;`)(name => { assert.equal(name, 'react/jsx-runtime'); return jsx }, {}, ...Object.values(env))
}
function load(relative, imports = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  new Function('exports', 'require', code)(exports, name => { assert.ok(name in imports, name); return imports[name] })
  return exports
}
const ctc = load('../src/utils/employeeCtc.ts')
const mapping = load('../src/utils/smartBulkImport.ts', { './employeeCtc': ctc, './xlsx': {} })
const hints = load('../src/utils/employeePreviewCodes.ts', { './smartBulkImport': mapping })
const masters = load('../src/utils/bulkMasterResolution.ts')
const managers = load('../src/utils/importReportingManagers.ts')
test('50 reporting manager exceptions become one client directory contact and one recheck with all rows linked', async () => {
  const sheet = {name:'Employees',headers:['Emp Name','Reporting Manager Name','Reporting Manager Work Email','Reporting Manager Mobile'],
    rows:Array.from({length:50},(_,i)=>['Person '+i,i%2?'Demo Lead':'DEMO LEAD',i%2?'lead@example.test':'Lead@Example.test',i%2?'+91 9812345678':'9812345678'])}
  const flags = sheet.rows.map((_,i)=>({rowNumber:i+2,needsReportingManager:true}))
  const groups = managers.groupImportManagers(sheet, flags)
  assert.equal(groups.length,1)
  const [ready] = managers.planImportManagers(groups,[groups[0].contact],[],true)
  assert.equal(ready.issue,'')
  assert.equal(ready.rows.length,50)
  assert.equal(ready.contact.email,'lead@example.test')
  const corrected = managers.applyImportManagers(sheet,[{rows:ready.rows,manager:{...ready.contact,id:20}}])
  assert.equal(sheet.headers.length,4)
  assert.equal(corrected.headers[4],'Reporting Manager User Id')
  assert.ok(corrected.rows.every((row,i)=>row[0]==='Person '+i && row[4]==='20' && row[2]==='lead@example.test'))
  const draft = {...sheet, sheets:[sheet], fileName:'test.xlsx',masters:{approvals:['department'],exported:3}}
  let rechecked
  const onContinue = attribute('ImportReportingManagers','onContinue',{
    importReview:{clientId:42,operation:'insert',draft},currentClientFilter:{current:42},currentDataScope:{current:'client'},dataScope:'client',
    managerSheet:sheet,validateEmployeePreviewSheet:()=>[],employeePreviewFile:next=>next.rows,
    reviewEmployeeImportIdentity:async (rows,clientId,operation,next)=>{rechecked={rows,clientId,operation,next}}
  })
  await onContinue(corrected)
  assert.equal(rechecked.clientId,42)
  assert.equal(rechecked.operation,'insert')
  assert.deepEqual(rechecked.rows,corrected.rows)
  assert.deepEqual(rechecked.next.masters,draft.masters)
})

test('manager resolution blocks duplicate or incomplete accounts and supports explicit mapping without changing other rows', () => {
  const sheet={headers:['Reporting Manager Name','Reporting Manager Email','Reporting Manager Phone','Reporting Manager User Id'],
    rows:[['Lead','','',''],['Other','lead@example.test','',''],['Valid','ok@example.test','','14'],['Wrong','','','999']]}
  const groups=managers.groupImportManagers(sheet,[2,3,5].map(rowNumber=>({rowNumber,needsReportingManager:true})))
  const directory=[{displayName:'Saved',email:'lead@example.test',mobile:'9871236540',id:15}]
  const choices=groups.map(g=>g.contact)
  const plan=managers.planImportManagers(groups,choices,directory,true)
  assert.ok(plan.every(item=>item.issue))
  const complete={...choices[0],email:'new@example.test'}
  assert.ok(managers.planImportManagers(groups,[complete,...choices.slice(1)],directory,false)[0].issue)
  assert.ok(managers.planImportManagers(groups,[{...complete,mobile:'+91 9871236540'},...choices.slice(1)],directory,true)[0].issue)
  assert.ok(managers.planImportManagers(groups,[{...complete,email:choices[1].email},...choices.slice(1)],[],true)[0].issue)
  const [first,second]=managers.planImportManagers(groups,[complete,{...choices[1],selectedId:15},choices[2]],directory,true)
  assert.equal(first.issue,'')
  assert.equal(second.selected.id,15)
  const fixed=managers.applyImportManagers(sheet,[{rows:second.rows,manager:second.selected}])
  assert.deepEqual(fixed.rows[1],['Saved','lead@example.test','9871236540','15'])
  assert.deepEqual(fixed.rows[2],sheet.rows[2])
  assert.deepEqual(fixed.rows[3],sheet.rows[3])
  assert.equal(fixed.headers.length,sheet.headers.length)
})

test('master edits map duplicate location names by ID, clear only the wrong ID and preserve source cells for exceptions', () => {
  const sheet = { headers: ['First Name', 'Work Location', 'Designation'], rows: [
    ['A', 'Depot', 'Gardener'], ['B', 'Depot', 'Gardener'], ['C', 'East', 'Typo']] }
  const target = { field: 'Work Location', id: 4, value: 'Depot', detail: 'West' }
  const groups = [
    { key: 'loc', field: 'Work Location', kind: 'ambiguous', column: 1, idColumn: -1, rows: [2, 3] },
    { key: 'role', field: 'Designation', kind: 'inactive', column: 2, rows: [2, 3], canSave: true },
    { key: 'typo', field: 'Designation', kind: 'new', column: 2, rows: [4] }
  ]
  const choices = { loc: { action: 'map', target }, role: { action: 'activate' }, typo: { action: 'clear' } }
  const resolved = masters.applyMasterDecisions(sheet, { groups, options: [target] }, choices)
  assert.deepEqual(resolved.rows, [['A', 'Depot', 'Gardener', '4'], ['B', 'Depot', 'Gardener', '4'], ['C', 'East', '', '']])
  assert.equal(resolved.headers[3], 'Work Location Id')
  assert.deepEqual(resolved.approvals, ['role'])
  assert.deepEqual(sheet.rows[2], ['C', 'East', 'Typo'])
  const wrongId = { ...groups[0], kind: 'invalidId', idColumn: 3, rows: [2] }
  const cleaned = masters.applyMasterDecisions(resolved, { groups: [wrongId], options: [] }, { loc: { action: 'clear' } })
  assert.deepEqual(cleaned.rows[0], ['A', 'Depot', 'Gardener', ''])
  assert.throws(() => masters.applyMasterDecisions(sheet, { groups, options: [] }, choices), /active value/)
  assert.throws(() => masters.applyMasterDecisions(sheet, { groups, options: [target] }, { ...choices, role: { action: 'create' } }), /available action/)
})

test('skip wins over another master choice, exports the unchanged row with every finding and does not queue all-skipped files', async () => {
  const sheet = { name: 'Employees', headers: ['First Name', 'Designation', 'Department'], rows: [['A', 'Assistant Gardener', 'New unit']] }
  const plan = { groups: [
    { key: 'role', kind: 'inactive', field: 'Designation', column: 1, rows: [2], value: 'Assistant Gardener', reason: 'This entry is inactive.' },
    { key: 'unit', kind: 'new', field: 'Department', column: 2, rows: [2], value: 'New unit', reason: 'This entry is new.', canSave: true }
  ], options: [] }
  let exportSheets, error
  const issues = load('../src/utils/employeeImportIssues.ts', { './importPreview': {}, './xlsx': { downloadXlsx: (...args) => { exportSheets = args.find(Array.isArray) } } })
  const context = { clientId: 7, plan, draft: { sheets: [sheet] }, review: { rows: [{ rowNumber: 2, blockingReasons: [], matchReasons: [] }] } }
  const resolve = declaration('resolveMasters', {
    ...masters, ...issues, masterStep: context, importReviewBusy: false, currentClientFilter: { current: 7 },
    currentDataScope: { current: 'A' }, dataScope: 'A', setImportReviewBusy() {}, setImportReviewError: message => { error = message },
    setMasterStep() {}, setEmployeePreviewSource() {}, notify() {}, runEmployeeImport: () => assert.fail('queued empty import')
  })
  const choices = { role: { action: 'skip' }, unit: { action: 'create' } }
  assert.deepEqual(masters.applyMasterDecisions(sheet, plan, choices).approvals, [])
  await resolve(choices)
  assert.equal(error, '')
  assert.deepEqual(exportSheets[0].rows, [sheet.headers, ...sheet.rows])
  assert.deepEqual(exportSheets[1].rows.slice(1).map(r => r[1].value), ['Designation', 'Department'])
  assert.match(exportSheets[1].rows[1][2].value, /Assistant Gardener/)
})

test('employee upload handles masters before identity and uses only the rechecked workbook at final confirmation', async () => {
  const sheet = { name: 'Employees', headers: ['First Name', 'Designation', 'Department'], rows: [['A', 'Gardener', 'Sales'], ['B', 'Old', 'Sales']] }
  const plan = { groups: [
    { key: 'old', field: 'Designation', kind: 'inactive', value: 'Old', reason: 'Inactive', column: 1, rows: [3] },
    { key: 'dept', field: 'Department', kind: 'new', value: 'Sales', column: 2, rows: [2, 3], canSave: true }
  ], options: [] }
  const draft = { ...sheet, sheets: [sheet], fileName: 'example.xlsx' }
  const calls = [], jobs = []
  let step, employeeReview, final, error
  const env = {
    ...masters, currentClientFilter: { current: 7 }, currentDataScope: { current: 'A' }, dataScope: 'A', importReviewBusy: false,
    submittingImport: { current: false }, emptyBulkUploadPreview: {}, setPreview() {}, setEmployeePreviewSource() {},
    employeePreviewSource: { sheets: [sheet] }, setMasterStep: value => { step = value }, setFinalStep: value => { final = value },
    setImportReviewBusy() {}, setImportReviewError: message => { error = message }, setImportReview: value => { employeeReview = value },
    validateEmployeePreviewSheet: () => [], includeEmployeePreviewIssues() {}, employeePreviewFile: draft => draft.rows,
    preflightEmployeeImport: async (...args) => {
      calls.push(args)
      return { ok: true, data: { reviewToken: 'review' + calls.length, canImport: calls.length > 1, masterReview: calls.length === 1 ? plan : undefined,
        requiresConfirmation: true, rows: args[1].map((_, i) => ({ rowNumber: i + 2, blockingReasons: [] })) } }
    },
    normalizeEmployeeImportPreflight: value => value, employeePreflightNeedsReview: () => true,
    downloadEmployeeIssueRows() {}, runEmployeeImport: (...args) => jobs.push(args)
  }
  const check = declaration('reviewEmployeeImportIdentity', env)
  await check(sheet.rows, 7, 'insert', draft)
  assert.equal(step.plan, plan)
  assert.equal(employeeReview, null)
  await declaration('resolveMasters', { ...env, masterStep: step, reviewEmployeeImportIdentity: check })({ old: { action: 'skip' }, dept: { action: 'create' } })
  assert.equal(error, '')
  assert.deepEqual(calls[1][7], ['dept'])
  assert.deepEqual(calls[1][1], [sheet.rows[0]])
  assert.equal(employeeReview.review.reviewToken, 'review2')
  const confirm = declaration('confirmEmployeeImportReview', { ...env, importReview: employeeReview })
  await confirm([])
  assert.equal(jobs.length, 0)
  assert.equal(final.context.draft.masters.exported, 1)
  await confirm(final.decisions, final.context)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0][3], 'review2')
  assert.deepEqual(jobs[0][0], [sheet.rows[0]])
})
function declaration(name, env) {
  let found
  function find(node) { if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText(ast) === name) found = node; ts.forEachChild(node, find) }
  find(ast); assert.ok(found, name)
  const body = ts.isFunctionDeclaration(found) ? `${found.getText(ast)};return ${name};` : `return (${found.initializer.getText(ast)});`
  const code = ts.transpileModule(`function target(){${body}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  return new Function(...Object.keys(env), `${code};return target();`)(...Object.values(env))
}
function workspace() {
  const original = new File(['synthetic'], 'canonical-resolved.xlsx')
  const state = { rosterFile: { file: original, clientId: 7, scope: 'scope7' }, importReview: null, preview: { open: false }, previewImporting: false, importReviewBusy: false, edits: [] }
  const env = () => ({ ...state, clientFilter: 7, dataScope: 'scope7', emptyBulkUploadPreview: { open: false },
    normalizeEmployeeImportPreflight: value => value,
    setRosterFile: value => { state.rosterFile = value }, setImportReview: value => { state.importReview = value },
    setPreview: value => { state.preview = value }, setPreviewImportError() {}, setImportReviewError() {}, setMappedPreviewColumns() {}, setEmployeePreviewSource() {},
    previewEmployeeUpload: async file => { state.edits.push(file); state.preview = { open: true } },
  })
  return { state, original, prop: (component, name) => attribute(component, name, env()) }
}

test('comparison and mapper retain distinct sibling identities even when one drawer is closed', () => {
  const env = { dataScope: '3:Legacy:0:false:', clientFilter: 51 }
  const comparisonKey = attribute('EmployeeRosterReconciliation', 'key', env)
  const mapperKey = attribute('SmartBulkUploadMapper', 'key', env)
  assert.notEqual(comparisonKey, mapperKey, 'closed drawers are still mounted siblings; a duplicate key can orphan their DOM portals')
})

test('sanitization review suspends the comparison; Cancel restores the same resolved workbook, then Edit opens only the working preview', async () => {
  const view = workspace()
  view.prop('EmployeeRosterReconciliation', 'onReviewImport')(view.original, { reviewToken: 'review-current' })
  assert.equal(view.prop('EmployeeImportReviewModal', 'open'), true)
  assert.equal(view.prop('EmployeeRosterReconciliation', 'open'), false, 'comparison must not remain open behind identity review')
  assert.equal(view.state.rosterFile.file, view.original, 'suspending review must retain the canonical comparison session')
  view.prop('EmployeeImportReviewModal', 'onCancel')()
  assert.equal(view.prop('EmployeeImportReviewModal', 'open'), false)
  assert.equal(view.prop('EmployeeRosterReconciliation', 'open'), true)
  view.prop('EmployeeRosterReconciliation', 'onEditUpload')(view.original)
  await Promise.resolve()
  assert.equal(view.state.rosterFile, null)
  assert.equal(view.state.importReview, null)
  assert.equal(view.state.preview.open, true)
  assert.equal(view.state.edits[0], view.original)
  view.prop('BulkUploadPreviewModal', 'onCancel')()
  assert.equal(view.state.preview.open, false)
  assert.equal(view.state.importReview, null)
})

test('the EmployeePage mapped-upload handoff retains deferred code generation and footer evidence for the existing review', async () => {
  const calls = [], prepared = { file: new File(['synthetic'], 'mapped.xlsx'), mappedFields: 3, skippedColumns: 0, columns: [], operation: 'upsert',
    deferredEmployeeCodeGeneration: { prefix: 'SYN', digits: 4 }, excludedEmployeeRows: [{ rowNumber: 5, label: 'TOTAL', reason: 'Footer' }] }
  const handler = declaration('reviewMappedEmployeeUpload', { setBulkMapperOpen() {}, notify() {}, setMappedPreviewColumns() {}, reconcileUpload: false,
    previewEmployeeUpload: async (...args) => calls.push(args) })
  await handler(prepared)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], prepared.file)
  assert.equal(calls[0][4], prepared, 'preflight-first generation settings must not be lost between mapper and preview')
})

test('clearing the last duplicate in individual review refreshes the same drawer without starting import', async () => {
  const sheet = { name: 'Employees', headers: ['Employee Code', 'First Name', 'Mobile'],
    rows: [['SYN1', 'One', '9876543210'], ['SYN2', 'Two', '9876543210']] }
  const draft = { ...sheet, sheets: [sheet], fileName: 'synthetic.xlsx' }
  const review = { reviewToken: 'original', totalRows: 2, rows: [2, 3].map(rowNumber => ({ rowNumber, clearableColumns: [2] })) }
  const importReview = { operation: 'upsert', clientId: 7, review, draft }
  const tools = load('../src/utils/employeeImportIssues.ts', { './importPreview': {}, './xlsx': {} })
  let refreshed, submitted = false, error
  const env = { ...tools, currentClientFilter: { current: 7 }, currentDataScope: { current: 'scope7' }, dataScope: 'scope7',
    importReview, importReviewBusy: false, setImportReviewBusy() {}, setImportReviewError: value => { error = value },
    setImportReview: next => { refreshed = next }, validateEmployeePreviewSheet: () => [], notify() {},
    employeePreviewFile: next => next.rows, normalizeEmployeeImportPreflight: value => value,
    preflightEmployeeImport: async (clientId, rows) => {
      assert.equal(clientId, 7)
      assert.deepEqual(rows, [['SYN1', 'One', ''], ['SYN2', 'Two', '9876543210']])
      return { ok: true, data: { reviewToken: 'renewed', canImport: true, totalRows: 2, rows: [{ rowNumber: 2 }, { rowNumber: 3 }] } }
    }, runEmployeeImport: () => { submitted = true }, employeePreflightNeedsReview: () => false }
  const handler = declaration('clearImportConflicts', { ...env, reviewEmployeeImportIdentity: declaration('reviewEmployeeImportIdentity', env) })
  await handler([review.rows[0]], true)
  assert.equal(error, '')
  assert.equal(submitted, false)
  assert.equal(refreshed.review.reviewToken, 'renewed')
  assert.equal(attribute('EmployeeImportReviewModal', 'key', { importReview: refreshed }), attribute('EmployeeImportReviewModal', 'key', env))
  assert.equal(sheet.rows[0][2], '9876543210')
})

test('direct canonical employee uploads exclude only footer rows before both preview and final source workbook generation', async () => {
  const sheet = { name: 'Employees', headers: ['Employee Code', 'First Name', 'Basic [SALARY_INPUT:12]'],
    rows: [['SYN0001', 'Synthetic existing', '0'], ['', 'TOTAL', '1000'], ['', 'Total Kumar', '0']] }
  const before = structuredClone(sheet)
  const importNorm = declaration('importNorm', {})
  const parse = declaration('parseEmployeePreviewData', { parseImportPreviewSheets: async () => [sheet], stripEmployeeCalculatedColumns: value => value,
    filterEmployeeSummaryRows: mapping.filterEmployeeSummaryRows, employeeClientIdFromSheets: () => 7, importNorm, employeeCodeColumn: hints.employeeCodeColumn,
    normalizeEmployeeSalaryAmount: ctc.normalizeEmployeeSalaryAmount, validateEmployeePreviewSheet: () => [] })
  const result = await parse(new File(['synthetic'], 'canonical.xlsx'), 'upsert')
  assert.deepEqual(result.rows.map(row => row[1]), ['Synthetic existing', 'Total Kumar'])
  assert.deepEqual(result.sourceSheets[0].rows.map(row => row[1]), ['Synthetic existing', 'Total Kumar'])
  assert.equal(result.excludedEmployeeRows[0].label, 'TOTAL')
  assert.equal(result.rows[0][2], '0')
  assert.deepEqual(sheet, before)
})

test('explicit different-person choice in the real page reserves every client and uploaded-sheet code, and is absent in update-only mode', () => {
  const sheet = { name: 'Employees', headers: ['Employee Code', 'First Name'], rows: [['', 'Synthetic same name'], ['SYN0002', 'Another row']] }
  const snapshot = hints.captureEmployeeCodeHints(7, sheet, [{ rowNumber: 2, matchStatus: 'NameOnlyMatch', codeSuggestions: [{ employeeId: 1, employeeCode: 'SYN0001', employeeName: 'Synthetic same name', matchReasons: [] }], candidateEmployees: [] }])
  const env = { employeePreviewSource: { clientId: 7, operation: 'upsert', deferredEmployeeCodeGeneration: { prefix: 'SYN', digits: 4 } }, clientFilter: 7,
    employees: [{ clientId: 7, employeeCode: 'SYN0001' }], clients: [], employeeCodeHints: snapshot, previewImporting: false,
    ...hints, ...mapping, EmployeePreviewCodeCandidates: 'Candidates' }
  const sheets = [sheet, { name: 'Other', headers: ['Employee Code'], rows: [['SYN0003']] }]
  const selected = []
  const callback = attribute('BulkUploadPreviewModal', 'renderCellExtra', env)
  const candidate = callback(sheet, 0, 0, value => selected.push(value), sheets)
  assert.equal(candidate.props.newEmployeeCode, 'SYN0004')
  assert.deepEqual(selected, [], 'displaying a candidate must not select/update a person')
  candidate.props.onConfirmNew(candidate.props.newEmployeeCode)
  assert.deepEqual(selected, ['SYN0004'])
  env.employeePreviewSource.operation = 'update'
  assert.equal(attribute('BulkUploadPreviewModal', 'renderCellExtra', env)(sheet, 0, 0, () => {}, sheets).props.newEmployeeCode, undefined)
})
