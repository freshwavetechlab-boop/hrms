import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const service = new URL('../src/components/recruitment-q/recruitmentQRoleService.ts', import.meta.url)
const context = vm.createContext({
  exports: {},
  require(name) {
    assert.equal(name, '../../services/apiClient')
    return { postJson: (path, body, _, options) => ({ path, body, options }) }
  },
})
vm.runInContext(ts.transpileModule(readFileSync(service, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context)

const { createRecruitmentQRole, publishRecruitmentQRole, suggestRecruitmentQRole } = context.exports
const role = { clientId: 17, title: 'QA Engineer', requestKey: 'sample' }

test('manual create and finish publishing keep the original routes and payloads', () => {
  const manual = createRecruitmentQRole(role)
  assert.equal(manual.path, '/api/recruitment/quick/roles?clientId=17')
  assert.equal(manual.body, role)
  const finish = publishRecruitmentQRole(17, 92)
  assert.equal(finish.path, '/api/recruitment/quick/roles/92/publish?clientId=17')
  assert.deepEqual(Object.keys(finish.body), [])
})

test('FrevoPilot draft and scheduled retry keep explicit publication settings', () => {
  const draft = createRecruitmentQRole(role, { mode: 'draft' })
  assert.equal(draft.path, '/api/recruitment/quick/roles/guided?clientId=17')
  assert.equal(draft.body.role, role)
  assert.equal(draft.body.publication.mode, 'draft')
  const window = { mode: 'schedule', from: '2027-01-01', until: '2027-01-14' }
  const retry = publishRecruitmentQRole(17, 92, window)
  assert.equal(retry.path, '/api/recruitment/quick/roles/92/launch?clientId=17')
  assert.equal(retry.body, window)
})

test('FrevoPilot can be stopped manually and the browser allows the server deadline', () => {
  const { signal } = new AbortController()
  const request = suggestRecruitmentQRole(17, 'QA Engineer', signal)
  assert.equal(request.path, '/api/recruitment/quick/roles/suggest?clientId=17')
  assert.equal(request.options.signal, signal)
  assert.ok(request.options.timeoutMs > 650_000)
  assert.equal(request.body.brief, 'QA Engineer')
})
