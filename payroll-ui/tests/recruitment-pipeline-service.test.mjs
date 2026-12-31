import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const calls = []
const expected = [{ id: 8, clientId: 55 }]
const api = { getJson: async (path, fallback) => { calls.push({ path, fallback }); return expected } }
const service = {}

test('background hiring setup only writes for an empty, explicitly selected client after a successful read', async () => {
  const controller = new AbortController()
  const writes = []
  let result = { ok: false, data: [] }
  api.getJsonResult = async path => {
    assert.equal(path, '/api/recruitment-orchestration/pipelines?clientId=55')
    return result
  }
  api.postJson = async (path, body, _fallback, options) => {
    assert.equal(options.signal, controller.signal)
    assert.deepEqual(body, {})
    writes.push(path)
  }
  await service.prepareMissingHiringDefaults(0, controller.signal)
  await service.prepareMissingHiringDefaults(55, controller.signal)
  result = { ok: true, data: [{ isActive: false }] }
  await service.prepareMissingHiringDefaults(55, controller.signal)
  assert.deepEqual(writes, [])
  result = { ok: true, data: [] }
  await service.prepareMissingHiringDefaults(55, controller.signal)
  const switched = service.prepareMissingHiringDefaults(55, controller.signal)
  controller.abort()
  await switched
  assert.deepEqual(writes, ['/api/recruitment-orchestration/pipeline-configurations/ensure-default?clientId=55'])
})

const code = ts.transpileModule(readFileSync(new URL('../src/services/recruitmentOrchestrationService.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
new Function('exports', 'require', code)(service, path => {
  if (path === './apiClient') return api
  if (path === './recruitmentJobVersions' || path === './publicCareerUrl' || path === '../utils/requisitionAccess') return {}
  throw new Error(`Unexpected service dependency: ${path}`)
})

test('All permitted pipeline library requests omit the client query instead of filtering to client zero', async () => {
  for (const clientId of [undefined, 0]) {
    assert.equal(await service.getRecruitmentPipelines(clientId), expected)
    assert.deepEqual(calls.pop(), { path: '/api/recruitment-orchestration/pipelines', fallback: [] })
  }
})

test('explicit pipeline library selection retains its client query', async () => {
  assert.equal(await service.getRecruitmentPipelines(55), expected)
  assert.deepEqual(calls.pop(), { path: '/api/recruitment-orchestration/pipelines?clientId=55', fallback: [] })
})
