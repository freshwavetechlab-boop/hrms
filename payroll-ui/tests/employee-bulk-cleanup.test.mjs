import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/services/employeeBulkDelete.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })

test('blocking groups use the exact row selection and never turn a cleanup confirmation into employee deletion', async () => {
  const requests = [], service = {}
  new Function('exports', 'require', outputText)(service, name => {
    assert.equal(name, './apiClient')
    return { postJson: (url, body) => requests.push([url, body]) }
  })
  const daily = { key: 'daily-attendance', label: 'daily attendance row', count: 146 }
  const adjustment = { key: 'adjustments', label: 'payroll adjustment', count: 2 }
  const rows = [
    { employeeId: 1, groups: [daily, adjustment] },
    { employeeId: 2, groups: [{ ...daily, count: 18 }] },
    { employeeId: 3, groups: [], links: ['Employee no longer belongs to this client.'] }
  ]
  const groups = service.blockingRecordGroups(rows)
  assert.deepEqual(groups, [{ ...daily, count: 164, employeeIds: [1, 2] }, { ...adjustment, employeeIds: [1] }])
  const [single] = service.blockingRecordGroups([rows[1]])
  assert.deepEqual(single.employeeIds, [2])
  await service.previewEmployeeCleanup(42, single.employeeIds, single.key, new AbortController().signal)
  await service.applyEmployeeCleanup(42, 'reviewed-group')
  assert.deepEqual(requests, [
    ['/api/employees/bulk-delete/cleanup/preview', { clientId: 42, employeeIds: [2], group: 'daily-attendance' }],
    ['/api/employees/bulk-delete/cleanup', { clientId: 42, reviewToken: 'reviewed-group', permanent: true }]
  ])
})

test('nested cleanup sends the selected employee scope and keeps login unlink separate', async () => {
  const requests = [], service = {}
  new Function('exports', 'require', outputText)(service, () => ({ postJson: (url, body) => requests.push([url, body]) }))
  const signal = new AbortController().signal
  const path = ['employee_tax_declaration_lines.header_id.id', 'entity_attachments.entity_id.id']
  await service.previewEmployeeCleanup(42, [127], 'tax-declarations', signal, [])
  await service.previewEmployeeCleanup(42, [127], 'tax-declarations', signal, path)
  await service.unlinkBulkEmployeeDependencies(42, 'login-token', true, false)
  assert.deepEqual(requests, [
    ['/api/employees/bulk-delete/cleanup/preview', { clientId: 42, employeeIds: [127], group: 'tax-declarations', path: [] }],
    ['/api/employees/bulk-delete/cleanup/preview', { clientId: 42, employeeIds: [127], group: 'tax-declarations', path }],
    ['/api/employees/bulk-delete/unlink', { clientId: 42, reviewToken: 'login-token', loginLinks: true, attendanceMappings: false }]
  ])
})

test('one bulk preview covers the selected IDs, and only a complete signed plan can be confirmed', async () => {
  const calls = [], service = {}
  new Function('exports', 'require', outputText)(service, () => ({ postJson: (url, body) => calls.push([url, body]) }))
  await service.previewEmployeeCleanup(42, [127, 317], service.allEmployeeLinks, new AbortController().signal, [])
  assert.deepEqual(calls, [['/api/employees/bulk-delete/cleanup/preview',
    { clientId: 42, employeeIds: [127, 317], group: 'all-links', path: [] }]])
  const plan = { action: 'bulk', reviewToken: 'signed', removable: 24, rows: [{ removable: 24 }],
    steps: [14, 2, 7, 1].map(count => ({ action: 'delete', count })) }
  assert.equal(service.canApplyLinkPlan(plan, true), true)
  for (const change of [{ reviewToken: '' }, { children: [{}] }, { steps: [] }, { rows: [] }, { action: 'delete' }, { removable: 23 }])
    assert.equal(service.canApplyLinkPlan({ ...plan, ...change }, true), false)
  assert.equal(service.canApplyLinkPlan(plan, false), false)
  await service.applyEmployeeCleanup(42, plan.reviewToken)
  assert.deepEqual(calls[1], ['/api/employees/bulk-delete/cleanup', {clientId: 42, reviewToken: 'signed', permanent: true}])
  assert.equal(service.employeeLinkAction('tax-sections'), 'Delete')
  assert.equal(service.employeeLinkAction('logins'), 'Unlink')
  assert.equal(service.employeeLinkAction('entity_attachments.entity_id.id'), 'Archive')
})
