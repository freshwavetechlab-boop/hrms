import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const exports = {}
const source = readFileSync(new URL('../src/utils/employeeLocationScope.ts', import.meta.url), 'utf8')
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports)
const { employeeLocationSelection, emptyEmployeeLocationScope } = exports
const employees = [
  { id: 1, clientId: 10, workLocationId: 21 },
  { id: 2, clientId: 10, workLocationId: 22 },
  { id: 3, clientId: 10, workLocationId: 23 },
  { id: 4, clientId: 10, workLocationId: 0 },
  { id: 5, clientId: 20, workLocationId: 21 },
]
const locations = [
  { id: 21, clientId: 10, state: 'Delhi' },
  { id: 22, clientId: 10, state: ' DELHI ' },
  { id: 23, clientId: 10, state: 'Assam' },
  { id: 24, clientId: 20, state: 'Punjab' },
]
const select = patch => employeeLocationSelection(10, employees, locations, { ...emptyEmployeeLocationScope, ...patch })
const ids = rows => rows.map(row => row.id)

test('blank geography includes all eligible client employees and unassigned work locations', () => {
  const result = select({})
  assert.deepEqual(ids(result.selectedEmployees), [1, 2, 3, 4])
  assert.deepEqual(result.stateOptions, [{ value: 'assam', label: 'Assam' }, { value: 'delhi', label: 'Delhi' }])
  assert.deepEqual(ids(result.matchingLocations), [21, 22, 23])
})

test('State and Work Location cascade to matching employees, preserving explicit employee choices', () => {
  const state = select({ state: 'delhi' })
  assert.deepEqual(ids(state.matchingLocations), [21, 22])
  assert.deepEqual(ids(state.selectedEmployees), [1, 2])
  assert.deepEqual(ids(select({ state: 'delhi', locationIds: [22] }).matchingEmployees), [2])
  assert.deepEqual(ids(select({ locationIds: [21, 23] }).selectedEmployees), [1, 3])
  assert.deepEqual(ids(select({ state: 'delhi', employeeIds: [2, 3, 5] }).selectedEmployees), [2])
  assert.deepEqual(select({ employeeIds: [] }).selectedEmployees, [])
})

test('foreign, removed or inconsistent geography never expands to all employees', () => {
  for (const patch of [{ state: 'punjab' }, { locationIds: [24] }, { state: 'delhi', locationIds: [21, 23] }, { locationIds: [999] }]) {
    assert.deepEqual(select(patch).matchingEmployees, [])
  }
  assert.deepEqual(employeeLocationSelection(0, employees, locations, emptyEmployeeLocationScope).selectedEmployees, [])
})
