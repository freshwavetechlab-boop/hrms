import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const exports = {}
const code = ts.transpileModule(readFileSync(new URL('../src/utils/billingStates.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
new Function('exports', code)(exports)
const { billingStates, newStateRegions } = exports
const locations = [{ id: 1, state: ' Assam ' }, { id: 2, state: 'assam' }, { id: 3, state: 'Delhi' }]

test('all clients get a state report even before creating invoice templates', () => {
  assert.deepEqual(billingStates(), [])
  const [assam, delhi] = billingStates({ locations, regions: [] })
  assert.deepEqual(assam, { name: 'Assam', ids: [1, 2], regions: [], covered: false, wholeClient: false })
  assert.equal(delhi.name, 'Delhi')
  assert.equal(billingStates({ locations: locations.slice(0, 2), regions: [] })[0].wholeClient, true)
  assert.equal(billingStates({ locations: [locations[0], { id: 4, state: '' }], regions: [] })[0].wholeClient, false)
})

test('a state can include one or several complete invoices but never part of a cross-state region', () => {
  const groups = (...ids) => billingStates({ locations, regions: ids.map(locationIds => ({ id: locationIds[0], locationIds })) })
  assert.equal(groups([1, 2])[0].covered, true)
  const [state] = groups([1], [2], [3])
  assert.equal(state.covered, true)
  assert.deepEqual(state.regions.map(r => r.id), [1, 2])
  const [partial, other] = groups([1], [2, 3])
  assert.equal(partial.covered, false)
  assert.deepEqual(partial.regions.map(r => r.id), [1])
  assert.equal(other.covered, false)
})

test('state setup leaves all existing region templates alone and only uses an active anchor', () => {
  const sites = locations.map(l => ({ ...l, active: l.id !== 1 }))
  assert.deepEqual(newStateRegions({ locations: sites, regions: [] }),
    [{ id: 2, name: 'Assam', ids: [1, 2] }, { id: 3, name: 'Delhi', ids: [3] }])
  assert.deepEqual(newStateRegions({ locations: sites, regions: [{ id: 1, locationIds: [1] }] }),
    [{ id: 3, name: 'Delhi', ids: [3] }])
})
