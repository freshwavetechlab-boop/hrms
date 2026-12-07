import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/employeeOrgHierarchy.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
const helpers = {}
new Function('exports', compiled.outputText)(helpers)
const { buildEmployeeOrgHierarchy, employeeOrgManagerName, orgTeamsAtLocation, orgWorkLocationOptions } = helpers
const employee = (id, fields = {}) => ({ id, employeeCode: `EMP${id}`, firstName: `Person ${id}`, lastName: '', clientId: 11, isActive: true, ...fields })
const login = (userId, label, personId) => ({ reportingManagerUserId: userId, reportingManagerName: label, reportingManagerPhotoUserId: userId, reportingManagerPhotoEmployeeId: personId })
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children)])

test('a client roster of 830 employees groups by 23 distinct manager logins without counting logins as employees', () => {
  const rows = Array.from({ length: 830 }, (_, i) => employee(i + 1, login(1 + i % 23, 'Same manager display name')))
  const roots = buildEmployeeOrgHierarchy(11, rows)
  assert.equal(roots.length, 23)
  assert.ok(roots.every(group => group.kind === 'manager' && group.children.length >= 36))
  assert.equal(new Set(roots.map(group => group.key)).size, 23)
  assert.equal(new Set(flatten(roots).filter(node => node.employee).map(node => node.employee.id)).size, 830)
})

test('linked and legacy managers share their actual employee node; stale logins and other clients cannot supply a manager name', () => {
  const manager = employee(1)
  const report = employee(2, login(46, 'Person 1', 1))
  const legacy = employee(3, { reportingManagerId: 1 })
  const stale = employee(4, { reportingManagerId: 1, reportingManagerUserId: 500, reportingManagerName: 'Out of scope' })
  const external = employee(5, { clientId: 12 })
  const unassigned = employee(6)
  const inactive = employee(7, { isActive: false })
  const linkedToInactive = employee(8, login(81, 'Manager account', 7))
  const rows = [manager, report, legacy, stale, external, unassigned, inactive, linkedToInactive]
  const roots = buildEmployeeOrgHierarchy(11, rows)
  assert.deepEqual(roots.find(node => node.employee?.id === 1).children.map(node => node.employee.id), [2, 3])
  assert.equal(roots.find(node => node.key === 'unassigned').children[0].employee.id, 6)
  assert.equal(roots.find(node => node.key === 'unavailable').children[0].employee.id, 4)
  assert.equal(roots.find(node => node.key === 'login:81').children[0].employee.id, 8)
  assert.equal(employeeOrgManagerName(stale, rows), 'Reporting manager unavailable')
  assert.equal(employeeOrgManagerName(report, rows), 'Person 1')
  assert.equal(employeeOrgManagerName(legacy, rows), 'Person 1')
  assert.equal(flatten(roots).filter(node => node.employee).length, 6)
})

test('self managers and imported reporting loops retain each employee exactly once', () => {
  const rows = [employee(1, login(46, 'Self manager', 1)), employee(2, { reportingManagerId: 3 }), employee(3, { reportingManagerId: 2 }), employee(4, { reportingManagerId: 3 })]
  const nodes = flatten(buildEmployeeOrgHierarchy(11, rows))
  assert.deepEqual(nodes.map(node => node.employee?.id).sort(), [1, 2, 3, 4])
})

test('work location keeps linking managers, counts just matching people and supports empty team intersections', () => {
  const rows = [
    employee(1, { ...login(55, 'Team A'), workLocationId: 10 }),
    employee(2, { reportingManagerId: 1, workLocationId: 11 }),
    employee(3, { reportingManagerId: 1, workLocationId: 0 }),
    employee(4, { ...login(56, 'Team B'), workLocationId: 10 }),
    employee(5, { ...login(56, 'Team B'), workLocationId: 11, isActive: false }),
  ]
  const roots = buildEmployeeOrgHierarchy(11, rows)
  const filtered = orgTeamsAtLocation(roots, 11)
  assert.deepEqual(filtered.map(team => team.count), [1, 0])
  assert.deepEqual(flatten([filtered[0].root]).map(node => node.key), ['login:55', 'employee:1', 'employee:2'])
  const unassigned = orgTeamsAtLocation(roots, 0)
  assert.deepEqual(unassigned.map(team => team.count), [1, 0])
  assert.deepEqual(flatten([unassigned[0].root]).map(node => node.key), ['login:55', 'employee:1', 'employee:3'])
  const all = orgTeamsAtLocation(roots, null)
  assert.deepEqual(all.map(team => team.count), [3, 1])
  assert.equal(all[0].root, roots[0])
})

test('work location options use client-scoped names and active roster counts including unassigned and still-used old locations', () => {
  const rows = [employee(1, { workLocationId: 101 }), employee(2, { workLocationId: 103 }), employee(3, { workLocationId: 0 }),
    employee(4, { clientId: 12, workLocationId: 202 }), employee(5, { workLocationId: 104, isActive: false })]
  const loc = (id, name, clientId = 11, isActive = true) => ({ id, name, clientId, isActive })
  const options = orgWorkLocationOptions(11, rows, [
    loc(101, 'North'), loc(102, 'South'), loc(103, 'Old', 11, false), loc(104, 'Closed', 11, false), loc(202, 'Other client', 12),
  ])
  assert.deepEqual(options.map(option => option.label), ['All work locations', 'North (1)', 'Old (1)', 'South (0)', 'Unassigned (1)'])
})
