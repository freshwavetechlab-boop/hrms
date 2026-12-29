import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = readFileSync(new URL('../src/pages/EmployeePage.tsx', import.meta.url), 'utf8')
const ast = ts.createSourceFile('EmployeePage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const page = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'EmployeePage')
const declaration = page.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => ts.isIdentifier(node.name) && node.name.text === 'downloadTemplate')
const directory = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'EmployeeDirectory')
const listAst = ts.createSourceFile('RecruitmentRecordList.tsx', readFileSync(new URL('../src/components/RecruitmentRecordList.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const recordList = listAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'RecruitmentRecordList')
assert.ok(declaration); assert.ok(directory); assert.ok(recordList)
const compile = text => ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const load = (text, dependencies, result) => new Function('require', 'deps', 'exports', `const {${Object.keys(dependencies).join(',')}} = deps;\n${compile(text)}\nreturn ${result};`)(name => { assert.equal(name, 'react/jsx-runtime'); return jsx }, dependencies, {})
const clientExportLabel = load(readFileSync(new URL('../src/utils/clientExportName.ts', import.meta.url), 'utf8'), {}, 'exports.clientExportLabel')
const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...walk(predicate, node.props.children)] : []

function mount(clientId = 42, options = {}) {
  const downloads = [], workbooks = [], notices = [], calls = [], uploads = [], guides = [], choices = [], chosenIds = [], helperCalls = []
  const downloadErrors = []
  const fields = [{ code: 'EmployeeCode', header: 'Employee Code', required: true }, { code: 'Basic', header: 'Basic', required: false }]
  const employees = options.employees ?? [{ id: 1, clientId: 42, employeeCode: 'SYNTHETIC1' }, { id: 2, clientId: 99, employeeCode: 'OTHER' }]
  const clients = options.clients ?? [{ id: 99, code: 'OTHER', name: 'Other client' }, { id: 42, code: 'PLRS', name: 'Punjab Land Records Society' }]
  const templates = options.templates ?? [{ id: 81, clientId: '42', active: true, name: 'Synthetic Main', lines: [{ componentId: '1', value: '0' }] }]
  const dependencies = {
    payrollUpload: false,
    clientFilter: clientId, currentClientFilter: { current: clientId }, dataScope: 'scope', currentDataScope: { current: 'scope' }, employees, clients, clientExportLabel,
    setUpload: value => uploads.push(value), setUploadError: value => downloadErrors.push(value), editorReferences: async () => ({ locations: [], managers: [], setup: { salaryStructures: templates, salaryComponents: [] } }),
    getEmployeeFields: async id => { calls.push(id); return { values: { 1: { EmployeeCode: 'SYNTHETIC1', Basic: '13000' } } } },
    employeeImportDefinition: () => ({ fields }), employeeImportFieldValue: () => '',
    preferredSalaryTemplate: options.rememberedTemplateId,
    employeeSalaryTemplates: (rows, id) => rows.filter(row => row.active && (!row.clientId || row.clientId === '0' || row.clientId.split(/[;,|]/).some(part => Number(part.split(':')[0]) === id))),
    preferredClientSalaryTemplate: rows => rows.filter(row => row.clientId === String(clientId)).length === 1 ? rows.find(row => row.clientId === String(clientId)) : undefined,
    setSalarySetupGuide: value => guides.push(value), setTemplateDownloadChoice: value => choices.push(value), setTemplateDownloadId: value => chosenIds.push(value),
    buildEmployeeTemplateDownload: value => {
      helperCalls.push(value)
      const selected=fields.filter(field=>!value.selectedFieldCodes || value.selectedFieldCodes.includes(field.code) || field.required)
      return { fieldCount:selected.length,sheets:[{name:'Employees',rows:[selected.map(field=>field.header),...(value.operation==='update'?value.employees.filter(row=>row.clientId===value.clientId).map(row=>selected.map(field=>value.exchange.values[row.id]?.[field.code]||'')):[])]}] }
    },
    buildXlsxBlob: sheets => { workbooks.push(sheets); return { sheets } }, saveBlob: (blob, filename) => downloads.push({ blob, filename }), notify: (...args) => notices.push(args),
  }
  const actualDownload = load(`const ${declaration.getText(ast)};`, dependencies, 'downloadTemplate')
  const args = [], onDownloadTemplate = (...values) => { args.push(values); return actualDownload(...values) }, fullExport = () => {}
  const state = [], refs = []
  let stateIndex = 0, refIndex = 0, tree
  const componentDependencies = {
    useWindowsMode: () => false, WorkspaceIcon: 'WorkspaceIcon', useId: () => 'test-id',
    Grid: { useBreakpoint: () => ({ md: true }) }, RecruitmentViewContext: { Provider: "RecruitmentViewContext" },
    useAuthSession: () => ({ user: { id: 7, permissions: options.permissions ?? ['employees.manage'] } }),
    useToast: () => dependencies.notify,
    Modal: { useModal: () => [{ confirm: options.onConfirm }, jsx.jsx('div', { id: 'status-confirmation' })] },
    setEmployeeActiveStatus: options.setEmployeeActiveStatus, notifyEmployeeMasterSaved: options.onSaved,
    IdcardOutlined: 'IdcardOutlined', WalletOutlined: 'WalletOutlined', CalendarOutlined: 'CalendarOutlined',
    useEmployeeProfileCompletion: () => ({ bulkActionFor: () => null, openProfileSettings: options.openProfileSettings }), useSessionPreference: (_, value) => [value, () => {}],
    useMemo: build => build(), useRef: value => { const index = refIndex++; return refs[index] ??= { current: value } },
    useState: value => { const index = stateIndex++; if (!(index in state)) state[index] = value; return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }] }, useEffect() {},
    createEmployeeDocumentCheck: () => () => [], currentSalaryTemplateLabel: () => '',
    ...Object.fromEntries(['PageHeaderPortal', 'PayrollScopeSelect', 'Space', 'Segmented', 'Checkbox', 'Button', 'Tag', 'Dropdown', 'DownOutlined', 'EmployeeResignationAction', 'EmployeeBulkSelectionAction', 'TalentAcquisitionEmployeeImport', 'RecruitmentRecordList', 'EmployeeMissingInformation'].map(name => [name, name])),
    RecruitmentViewContext: { Provider: 'Provider' },
  }
  const actualDirectory = load(directory.getText(ast), componentDependencies, 'EmployeeDirectory')
  const render = (selectedClient = clientId) => {
    stateIndex = 0; refIndex = 0
    tree = actualDirectory({ clientFilter: selectedClient, clients: [{ id: 42, name: 'Synthetic' }], clientScopeOptions: [], locations: [], employees, fieldExchange: { fields: [], values: {} }, onDownloadTemplate, onExcelExport: fullExport, onBulkTool: options.onBulkTool, onEmployeesChanged: options.onEmployeesChanged })
  }
  render()
  const find = predicate => walk(predicate, tree)[0]
  return { downloads, workbooks, notices, calls, uploads, downloadErrors, guides, choices, chosenIds, helperCalls, args, actualDownload, render, find,
    button: walk(p => p.children === 'Excel template', tree)[0], list: walk((_, node) => node.type === 'RecruitmentRecordList', tree)[0],
    bulkMenu: walk((_, node) => node.type === 'Dropdown', tree)[0].menu, fullExport }
}

test('employee status confirmation is mounted and only saves the confirmed employee in the current client', async () => {
  const calls = [], confirmations = []
  const employee = { id: 8, clientId: 42, employeeCode: 'SYN008', firstName: 'Test', lastName: 'User', isActive: false }
  const view = mount(42, {
    employees: [employee], onConfirm: dialog => confirmations.push(dialog),
    setEmployeeActiveStatus: async (id, clientId, isActive) => {
      calls.push([id, clientId, isActive])
      return { ok: true, data: { isActive } }
    },
    onSaved: (...args) => calls.push(args), onEmployeesChanged: () => calls.push('refresh'),
  })
  assert.ok(view.find(p => p.id === 'status-confirmation'))
  const statusButton = row => walk(p => ['Set active', 'Set inactive'].includes(p.children), view.list.actions(row))[0]
  assert.equal(statusButton({ ...employee, lastWorkingDate: '2026-01-31' }), undefined)
  statusButton(employee).onClick()
  assert.equal(confirmations[0].okText, 'Set active')
  assert.match(confirmations[0].title, /Test User.*SYN008/)
  assert.deepEqual(calls, [])
  await confirmations[0].onOk()
  assert.deepEqual(calls, [[8, 42, true], [42, { payrollEligibilityChanged: true }], 'refresh'])
  calls.length = 0
  statusButton({ ...employee, isActive: true }).onClick()
  assert.equal(confirmations[1].okText, 'Set inactive')
  view.render(99)
  await confirmations[1].onOk()
  assert.deepEqual(calls, [])
})

test('Bulk tools has one entry point for salary template assignment and revision', () => {
  const opened = []
  const { bulkMenu } = mount(42, { onBulkTool: action => opened.push(action) })
  assert.equal(bulkMenu.items.find(item => item.key === 'assign').label, 'Bulk assign salary template')
  assert.ok(!bulkMenu.items.some(item => item.key === 'apply-revision'))
  bulkMenu.onClick({ key: 'assign' })
  assert.deepEqual(opened, ['assign'])
})

test('Bulk tools combines the employee Excel actions and retains blank download for read-only users', async () => {
  const actions = []
  const manager = mount(42, { onBulkTool: action => actions.push(action) })
  assert.equal(manager.bulkMenu.items.find(item => item.key === 'excel-template').label, 'Bulk employee Excel')
  assert.ok(!manager.bulkMenu.items.some(item => item.key === 'insert' || item.key === 'update'))
  manager.bulkMenu.onClick({ key: 'excel-template' })
  assert.deepEqual(actions, ['excel'])
  const view = mount(42, { permissions: ['employees.view'] })
  assert.equal(view.button, undefined)
  assert.equal(view.bulkMenu.items.find(item => item.key === 'excel-template').label, 'Download Excel template')
  await view.bulkMenu.onClick({ key: 'excel-template' })
  assert.deepEqual(view.args, [[]], 'React MouseEvent must not become an import operation')
  assert.equal(view.downloads[0].filename, 'PLRS-Punjab-Land-Records-Society-employee-insert.xlsx')
  assert.deepEqual(view.workbooks[0][0].rows, [['Employee Code', 'Basic']], 'header template contains no employee rows')
  assert.deepEqual(view.workbooks[0].map(sheet=>sheet.name), ['Employees'])
  assert.equal(view.list.onExcelExport, view.fullExport, 'saved-input record export keeps its separate handler')
})

test('runtime operation validation cannot place an event/object/invalid mode into a filename or select update accidentally', async () => {
  for (const operation of [undefined, null, { type: 'click' }, { toString: () => 'update' }, 'invalid', 'UPDATE', 1, true]) {
    const view = mount(); await view.actualDownload(operation)
    assert.equal(view.downloads[0].filename, 'PLRS-Punjab-Land-Records-Society-employee-insert.xlsx')
    assert.equal(view.workbooks[0][0].rows.length, 1)
  }
  const update = mount(); await update.actualDownload('update', ['Basic'])
  assert.equal(update.downloads[0].filename, 'PLRS-Punjab-Land-Records-Society-employee-update.xlsx')
  assert.deepEqual(update.workbooks[0][0].rows, [['Employee Code', 'Basic'], ['SYNTHETIC1', '13000']])
  const upsert = mount(); await upsert.actualDownload('upsert')
  assert.equal(upsert.downloads[0].filename, 'PLRS-Punjab-Land-Records-Society-employee-upsert.xlsx')
  assert.deepEqual(upsert.workbooks[0].map(sheet=>sheet.name), ['Employees'])
})

test('update download follows the chosen client and falls back when its code or directory entry is missing', async () => {
  const second = mount(99)
  await second.actualDownload('update', ['Basic'])
  assert.equal(second.downloads[0].filename, 'OTHER-Other-client-employee-update.xlsx')
  const uncoded = mount(42, { clients: [{ id: 42, name: 'Example', code: '' }] })
  await uncoded.actualDownload('update', ['Basic'])
  assert.equal(uncoded.downloads[0].filename, 'Example-employee-update.xlsx')
  const missing = mount(42, { clients: [] })
  await missing.actualDownload('update', ['Basic'])
  assert.equal(missing.downloads[0].filename, 'Client-42-employee-update.xlsx')
})

test('missing client retains the existing disabled control and guarded downloader', async () => {
  const view = mount(0)
  assert.equal(view.bulkMenu.items.find(item => item.key === 'excel-template').disabled, true)
  await view.actualDownload()
  assert.deepEqual(view.downloads, []); assert.deepEqual(view.calls, [])
  assert.match(view.downloadErrors[0].errors[0], /Select a client/)
})

test('profile settings has an explicit menu entry and read-only users retain only their template action', () => {
  let opened = false
  const admin = mount(42, { openProfileSettings: () => { opened = true } })
  assert.equal(admin.bulkMenu.items.find(item => item.key === 'profile-settings').label, 'Employee profile settings')
  admin.bulkMenu.onClick({ key: 'profile-settings' })
  assert.equal(opened, true)
  assert.deepEqual(mount(42, { permissions: ['employees.view'] }).bulkMenu.items.map(item => item.key), ['excel-template'])
})

test('Employee Master Select all is available immediately and uses every matching row in its client', () => {
  const employees = Array.from({ length: 37 }, (_, index) => ({ id: index + 1, clientId: 42, employeeCode: `EMP${index + 1}`, isActive: true }))
  const foreign = { id: 80, clientId: 99, employeeCode: 'OTHER', isActive: true }
  const view = mount(42, { employees: [...employees, foreign] })
  const button = label => view.find(props => typeof props.children === 'string' && props.children.startsWith(label) && typeof props.onClick === 'function')
  const list = () => view.find((_, node) => node.type === 'RecruitmentRecordList')
  const action = () => view.find((_, node) => node.type === 'EmployeeBulkSelectionAction')
  const matches = employees.slice(1)
  assert.equal(button('Select employees'), undefined)
  assert.equal(button('Set Annual CTC'), undefined)
  assert.equal(list().selectOnlyMatching, true)
  list().rowSelection.onSelect(employees[0], true); view.render()

  const slots = []
  let cursor = 0
  const renderRecordList = load(recordList.getText(listAst), {
    useRecruitmentPreference: (_, value) => [value, () => {}], useRecruitmentView: () => 'Table', useEffect() {},
    useState: value => { const index = cursor++; if (!(index in slots)) slots[index] = value; return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }] },
    ...Object.fromEntries(['Input', 'SearchOutlined', 'Button', 'Tooltip', 'Checkbox', 'DataTable'].map(name => [name, name])),
  }, 'RecruitmentRecordList')
  let tree = renderRecordList(list())
  walk((_, node) => node.type === 'DataTable', tree)[0].onVisibleRowsChange([...matches, foreign])
  cursor = 0; tree = renderRecordList(list())
  const selectAll = walk(props => props.children === 'Select all', tree)[0]
  assert.equal(selectAll.disabled, false)
  selectAll.onChange({ target: { checked: true } }); view.render()
  button('Set Annual CTC').onClick(); view.render()
  assert.equal(action().kind, 'annual-ctc')
  assert.deepEqual(action().employeeIds, matches.map(row => row.id))
  action().onClose(); view.render()
  button('Bulk delete').onClick(); view.render()
  assert.equal(action().kind, 'delete')
  assert.equal(action().clientId, 42)
  assert.deepEqual(action().employeeIds, matches.map(row => row.id))
  view.render(99)
  assert.equal(action(), undefined)
})

test('an empty client directory downloads employee fields without selecting a salary template',async()=>{
  const view=mount(42,{employees:[]});await view.actualDownload('insert')
  assert.equal(view.downloads.length,1);assert.equal(view.helperCalls[0].template,undefined);assert.deepEqual(view.helperCalls[0].employees,[])
  assert.deepEqual(view.workbooks[0][0].rows,[['Employee Code','Basic']]);assert.deepEqual(view.guides,[])
})

test('missing salary setup still allows profile onboarding, and blocks only template-specific inputs',async()=>{
  const view=mount(42,{templates:[],employees:[]});await view.actualDownload('insert')
  assert.deepEqual(view.guides,[]);assert.equal(view.downloads.length,1);
  await view.actualDownload('insert',['SALARY_INPUT:1']);assert.deepEqual(view.guides,[42]);assert.equal(view.downloads.length,1)
  const profile=mount(42,{templates:[]});await profile.actualDownload('update',['Basic'])
  assert.equal(profile.downloads.length,1,'an ordinary profile update still uses the existing static branch')
})

test('multiple saved templates require a choice and explicit foreign IDs are rejected',async()=>{
  const first={id:81,clientId:'42',active:true,name:'Main',lines:[{componentId:'1',value:'0'}]},second={...first,id:82,name:'Other'},foreign={...first,id:99,clientId:'99',name:'Foreign'}
  const view=mount(42,{templates:[first,second,foreign],employees:[]});await view.actualDownload('insert',['SALARY_INPUT:1'])
  assert.deepEqual(view.downloads,[]);assert.equal(view.choices.length,1);assert.deepEqual(view.choices[0].templates.map(row=>row.id),[81,82]);assert.deepEqual(view.chosenIds,[undefined])
  await view.actualDownload('insert',['SALARY_INPUT:1'],'99')
  assert.deepEqual(view.downloads,[]);assert.match(view.notices.at(-1)[0],/no longer available for this client/)
  await view.actualDownload('insert',['SALARY_INPUT:1'],'82')
  assert.equal(view.downloads.length,1);assert.equal(view.helperCalls[0].template.id,82)
})
