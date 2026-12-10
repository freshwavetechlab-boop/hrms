import { clientChoice } from './ClientOption'
import { ClockCircleOutlined } from '@ant-design/icons'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Card as AntCard, Checkbox as AntCheckbox, Col, Divider, Drawer, Form, Input, Row, Select, Space, Tag } from 'antd'
import { getClients, getEmployees } from '../services/payrollService'
import { workWeekOptions, workWeekOptionsFromDrops } from '../data/payrollDefaults'
import { getDropdowns, getWorkLocations } from '../services/settingsService'
import { deleteAttendanceGroup, getAttendanceGroups, getAttendanceShifts, saveAttendanceGroupBatch } from '../services/leaveAttendanceService'
import type { AttendanceGroup, AttendanceShift, AttendanceWorkWeek, Client, Drop, Employee, WorkLocation } from '../types/payroll'
import RecruitmentRecordList from './RecruitmentRecordList'
import SearchSelect, { selectOptions } from './SearchSelect'
import AttendancePolicyShiftFields from './AttendancePolicyShiftFields'
import AttendancePayrollScheduleEditor from './AttendancePayrollScheduleEditor'
import AttendancePolicySettings, { type DefaultAttendancePolicy } from './AttendancePolicySettings'
import AttendanceSalaryPeriodFields from './AttendanceSalaryPeriodFields'
import { useAuthSession } from './AuthGate'
import { attendanceSchedulePolicyKey, fetchAttendancePayrollSchedule, type AttendancePayrollSchedule } from '../services/attendancePayrollScheduleService'
import { matchesAttendancePolicyValue, soleClientAttendancePolicy } from '../utils/attendancePolicyScope'
import { isSelectedClientUser } from '../utils/clientAccess'
import { attendanceCycleIssue, attendanceCyclePreview, currentAttendanceMonth } from '../utils/attendanceCycle'
import { useAttendanceReviewDefault } from '../hooks/useAttendanceReviewDefault'
import { defaultPayrollPolicyKey } from '../utils/payrollAttendanceNavigation'
import { defaultSkillCategories } from '../utils/employeeTemplateDownload'

type AttendancePolicyForm = AttendanceGroup & { workLocationIds: number[]; departments: string[]; designations: string[] }
type AttendancePolicyRow = AttendanceGroup & { rows: AttendanceGroup[]; locationCount: number; departmentCount: number; designationCount: number }
type PolicyListRow = (AttendancePolicyRow & { kind: 'scoped' }) | {
  kind: 'default'; id: string; clientId: number; name: string; clientName: string; workLocationName: string
  workWeek: string; attendanceCycleStartDay: number; attendanceCycleEndDay: number; policy: DefaultAttendancePolicy
}

const emptyGroup: AttendanceGroup = { id: 0, clientId: 0, clientName: '', policyBatchId: '', name: '', workLocationId: 0, workLocationName: '', department: '', designation: '', workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31, payrollReportGenerationDay: 31, isActive: true, employeeIds: [], employeeNames: '', employeeCount: 0 }
const emptyForm: AttendancePolicyForm = { ...emptyGroup, attendanceMode: 'Punch', allowedShiftIds: [], workLocationIds: [], departments: [], designations: [] }
const unique = (items: string[]) => Array.from(new Set(items.map(item => item.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
const scopeOptions = (items: string[]) => unique(items).filter(item => item.toLowerCase() !== 'all')
const matchesScope = matchesAttendancePolicyValue
const fullName = (employee: Employee) => `${employee.firstName} ${employee.lastName}`.trim() || employee.employeeCode
const defaultPolicyName = (client?: Client) => `${client?.code?.trim() || client?.name?.trim() || 'Client'} Attendance Policy`
const formatShift = (from: string, to: string) => `${from.slice(0, 5)}–${to.slice(0, 5)}${to < from ? ' (+1 day)' : ''}`
const formatCycle = (start: number, end: number) => `${start === 1 ? '1st' : `Day ${start}`} to ${end === 31 ? 'month end' : `day ${end}`}`
function newScopedPolicy(clientRows: Client[], employeeRows: Employee[], sourceGroups: AttendanceGroup[], fixedClientId?: number): AttendancePolicyForm {
  const clientId = fixedClientId || clientRows.find(client => client.isActive)?.id || 0
  const assigned = new Set(sourceGroups.filter(group => group.isActive && group.clientId === clientId).flatMap(group => group.employeeIds))
  return {
    ...emptyForm, clientId, name: defaultPolicyName(clientRows.find(client => client.id === clientId)),
    employeeIds: employeeRows.filter(employee => employee.isActive && employee.clientId === clientId && !assigned.has(employee.id)).map(employee => employee.id)
  }
}
export default function AttendanceGroupsManager({ onMessage, fixedClientId, linkedEmployeeId = 0, initialAdvancedTab }: { onMessage: (message: string) => void; fixedClientId?: number; linkedEmployeeId?: number; initialAdvancedTab?: 'rules' | 'shifts' }) {
  const session = useAuthSession()
  const canManageSettings = !!session?.user.permissions.some(permission => permission === 'settings.manage' || permission === 'client.settings.manage')
  const canManageGroups = !!session?.user.permissions.some(permission => permission === 'settings.manage' || permission === 'attendance.manage')
  const schedulerUser = session?.originalUser
  const canManageSchedule = !!schedulerUser?.permissions.includes('settings.manage')
    && !schedulerUser?.clientId && !isSelectedClientUser(schedulerUser)
  const [ready, setReady] = useState(false)
  const [clients, setClients] = useState<Client[]>([])
  const [locations, setLocations] = useState<WorkLocation[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  const [dropdowns, setDropdowns] = useState<Drop[]>([])
  const [groups, setGroups] = useState<AttendanceGroup[]>([])
  const [form, setForm] = useState<AttendancePolicyForm>(emptyForm)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [previewMonth, setPreviewMonth] = useState(currentAttendanceMonth)
  const [savedCutoffDay, setSavedCutoffDay] = useState<number | null>(null)
  const [formRevision, setFormRevision] = useState(0)
  const [employeeQuery, setEmployeeQuery] = useState('')
  const [editingGroupIds, setEditingGroupIds] = useState<number[]>([])
  const [scheduleTarget, setScheduleTarget] = useState<{ clientId: number; policyBatchId?: string } | null>(null)
  const [schedules, setSchedules] = useState<Record<number, AttendancePayrollSchedule | null>>({})
  const [defaultsByClient, setDefaultsByClient] = useState<Record<number, DefaultAttendancePolicy>>({})
  const [shiftsByClient, setShiftsByClient] = useState<Record<number, AttendanceShift[]>>({})
  const [defaultEditorClientId, setDefaultEditorClientId] = useState(0)
  const updateDefaultPolicy = useCallback((policy: DefaultAttendancePolicy) => {
    setDefaultsByClient(current => ({ ...current, [policy.clientId]: policy }))
  }, [])
  const scheduleRevision = useRef(0)
  const savedEmployeeIds = useMemo(() => new Set(groups.filter(group => editingGroupIds.includes(group.id) && group.clientId === form.clientId).flatMap(group => group.employeeIds)), [groups, editingGroupIds, form.clientId])

  const activeEmployees = useMemo(() => employees.filter(employee => employee.isActive), [employees])
  const clientLocations = useMemo(() => locations.filter(location => location.isActive && (!form.clientId || location.clientId === form.clientId)), [locations, form.clientId])
  const locationEmployees = useMemo(() => activeEmployees.filter(employee => employee.clientId === form.clientId && (!form.workLocationIds.length || form.workLocationIds.includes(employee.workLocationId))), [activeEmployees, form.clientId, form.workLocationIds])
  const departments = useMemo(() => scopeOptions([...dropdowns.filter(item => item.type === 'Department' && item.isActive).map(item => item.value), ...locationEmployees.map(employee => employee.department), ...form.departments]), [dropdowns, locationEmployees, form.departments])
  const departmentEmployees = useMemo(() => locationEmployees.filter(employee => matchesScope(form.departments, employee.department)), [locationEmployees, form.departments])
  const designations = useMemo(() => scopeOptions([...dropdowns.filter(item => item.type === 'Designation' && item.isActive).map(item => item.value), ...departmentEmployees.map(employee => employee.designation), ...form.designations]), [dropdowns, departmentEmployees, form.designations])
  const workWeeks = useMemo(() => workWeekOptionsFromDrops(dropdowns, form.workWeek), [dropdowns, form.workWeek])
  const mappedEmployeePolicyById = useMemo(() => {
    const currentBatch = form.policyBatchId || ''
    const mapped = new Map<number, string>()
    groups.filter(group => group.isActive && !editingGroupIds.includes(group.id) && group.id !== form.id && (!currentBatch || (group.policyBatchId || '') !== currentBatch)).forEach(group => group.employeeIds.forEach(employeeId => mapped.set(employeeId, group.name)))
    return mapped
  }, [groups, form.policyBatchId, form.id, editingGroupIds])
  const matchingEmployees = useMemo(() => locationEmployees.filter(employee => matchesScope(form.departments, employee.department) && matchesScope(form.designations, employee.designation) && (!mappedEmployeePolicyById.has(employee.id) || savedEmployeeIds.has(employee.id))), [locationEmployees, form.departments, form.designations, mappedEmployeePolicyById, savedEmployeeIds])
  const visibleMatchingEmployees = useMemo(() => {
    const query = employeeQuery.trim().toLowerCase()
    if (!query) return matchingEmployees
    return matchingEmployees.filter(employee => `${fullName(employee)} ${employee.employeeCode} ${employee.department} ${employee.designation}`.toLowerCase().includes(query))
  }, [employeeQuery, matchingEmployees])
  const matchingIds = useMemo(() => matchingEmployees.map(employee => employee.id), [matchingEmployees])
  const matchingIdSet = useMemo(() => new Set(matchingIds), [matchingIds])
  // A missing reference or changed filter must never silently remove saved members.
  const scopedEmployeeIds = useMemo(() => [...new Set(form.employeeIds)], [form.employeeIds])
  const unavailableEmployeeIds = useMemo(() => scopedEmployeeIds.filter(id => !matchingIdSet.has(id)), [scopedEmployeeIds, matchingIdSet])
  const employeeLabel = (id: number) => { const employee = employees.find(row => row.id === id && row.clientId === form.clientId); return employee ? `${fullName(employee)} (${employee.employeeCode})` : `Employee ID ${id}` }
  const selectedMatchingCount = scopedEmployeeIds.length
  const cyclePreview = attendanceCyclePreview(previewMonth, form.attendanceCycleStartDay, form.attendanceCycleEndDay)

  const employeeIdsFor = (group: AttendancePolicyForm, sourceEmployees = activeEmployees) => sourceEmployees.filter(employee => employee.clientId === group.clientId && (!group.workLocationIds.length || group.workLocationIds.includes(employee.workLocationId)) && matchesScope(group.departments, employee.department) && matchesScope(group.designations, employee.designation) && !mappedEmployeePolicyById.has(employee.id)).map(employee => employee.id)
  useEffect(() => {
    let active = true
    const directory = getClients(true).then(rows => {
      const activeClients = rows.filter(client => client.isActive)
      if (active) setClients(activeClients)
      return activeClients
    })
    void Promise.all([directory, getWorkLocations(), getEmployees(), getAttendanceGroups(), getDropdowns()]).then(([clientRows, locationRows, employeeRows, groupRows, dropdownRows]) => {
      if (!active) return
      const activeLocations = locationRows.filter(location => location.isActive)
      setLocations(activeLocations)
      setEmployees(employeeRows)
      setDropdowns(dropdownRows)
      setGroups(groupRows)
      setForm(current => current.clientId ? current : newScopedPolicy(clientRows, employeeRows, groupRows, fixedClientId))
      setReady(true)
    })
    return () => { active = false }
  }, [fixedClientId])
  const scheduleClientId = fixedClientId || form.clientId
  const reviewDefault = useAttendanceReviewDefault(scheduleClientId)
  const showReviewDefault = reviewDefault.canSave && !linkedEmployeeId
  const currentClient = clients.find(client => client.id === scheduleClientId)
  const defaultPolicy = canManageSettings ? defaultsByClient[scheduleClientId] : undefined
  const defaultWorkWeek = defaultPolicy?.workWeek || 'Sunday off'
  const defaultWorkWeekChoices = useMemo(() => {
    const masterNames = dropdowns.filter(item => item.type === 'Work Week' && item.isActive && (!item.clientId || item.clientId === scheduleClientId)).map(item => item.value)
    const choices = [...workWeekOptions, ...masterNames, defaultWorkWeek].map(value => value.trim()).filter(Boolean)
    return [...new Map(choices.map(value => [value.toLowerCase(), value])).values()].sort((a, b) => a.localeCompare(b))
  }, [defaultWorkWeek, dropdowns, scheduleClientId])
  const policyName = defaultPolicyName(currentClient)
  useEffect(() => {
    if (!scheduleClientId) return
    let active = true
    void getAttendanceShifts(scheduleClientId).then(shifts => {
      if (active) setShiftsByClient(current => ({ ...current, [scheduleClientId]: shifts }))
    })
    return () => { active = false }
  }, [scheduleClientId])
  useEffect(() => {
    if (!canManageSchedule || !scheduleClientId) return
    const controller = new AbortController()
    const revision = scheduleRevision.current
    void fetchAttendancePayrollSchedule(scheduleClientId, controller.signal).then(result => {
      if (!controller.signal.aborted && revision === scheduleRevision.current && result.ok)
        setSchedules(current => ({ ...current, [scheduleClientId]: result.data }))
    }).catch(() => { /* The editor surfaces load errors when opened. */ })
    return () => controller.abort()
  }, [canManageSchedule, scheduleClientId])

  const policyRows = useMemo<AttendancePolicyRow[]>(() => {
    const grouped = new Map<string, AttendancePolicyRow & { locationSet: Set<string>; departmentSet: Set<string>; designationSet: Set<string>; employeeSet: Set<number> }>()
    groups.filter(group => !fixedClientId || group.clientId === fixedClientId).forEach(group => {
      const suffix = ` - ${group.workLocationName} - ${group.department} - ${group.designation}`
      const baseName = group.name.endsWith(suffix) ? group.name.slice(0, -suffix.length) : group.name
      const key = group.policyBatchId || `single-${group.id}`
      if (!grouped.has(key)) grouped.set(key, { ...group, policyBatchId: group.policyBatchId || key, name: baseName, rows: [], locationSet: new Set(), departmentSet: new Set(), designationSet: new Set(), employeeSet: new Set(), locationCount: 0, departmentCount: 0, designationCount: 0 })
      const row = grouped.get(key)!
      row.rows.push(group)
      row.locationSet.add(group.workLocationId ? group.workLocationName : 'All locations')
      row.departmentSet.add(group.department || 'All')
      row.designationSet.add(group.designation || 'All')
      group.employeeIds.forEach(id => row.employeeSet.add(id))
      row.isActive = row.isActive || group.isActive
    })
    return Array.from(grouped.values()).map(row => ({
      ...row,
      workLocationName: Array.from(row.locationSet).join(', ') || '-',
      department: Array.from(row.departmentSet).join(', ') || '-',
      designation: Array.from(row.designationSet).join(', ') || '-',
      employeeIds: Array.from(row.employeeSet),
      employeeCount: row.employeeSet.size,
      locationCount: row.locationSet.size,
      departmentCount: row.departmentSet.size,
      designationCount: row.designationSet.size
    })).filter(row => !linkedEmployeeId || row.employeeIds.some(id => Number(id) === linkedEmployeeId))
  }, [groups, fixedClientId, linkedEmployeeId])

  const listRows: PolicyListRow[] = policyRows.map(row => ({ ...row, kind: 'scoped' }))
  const primaryPolicy = defaultPolicy?.salaryDivisorPolicies?.some(version => version.categoryRules.length)
    ? soleClientAttendancePolicy(groups.filter(group => group.clientId === scheduleClientId),
      activeEmployees.filter(employee => employee.clientId === scheduleClientId).length)
    : undefined
  if (defaultPolicy && !linkedEmployeeId && !primaryPolicy) listRows.unshift({
    kind: 'default', id: `default:${defaultPolicy.clientId}`, clientId: defaultPolicy.clientId, name: policyName,
    clientName: currentClient?.name || `Client ${defaultPolicy.clientId}`, workLocationName: 'All locations',
    workWeek: defaultPolicy.workWeek || 'Sunday off', attendanceCycleStartDay: defaultPolicy.attendanceCycleStartDay || 1,
    attendanceCycleEndDay: defaultPolicy.attendanceCycleEndDay || 31, policy: defaultPolicy
  })
  const shiftTimes = (row: PolicyListRow) => {
    if (row.kind === 'default') return formatShift(row.policy.from, row.policy.to)
    const clientDefault = defaultsByClient[row.clientId]
    return [...new Set(row.rows.map(group => {
      if (group.attendanceMode === 'Monthly') return 'Monthly totals'
      const shift = shiftsByClient[row.clientId]?.find(value => value.id === group.shiftId)
      if (shift?.shiftType === 'Flexible') return 'Flexible shift'
      if (shift?.startTime && shift.endTime) return formatShift(shift.startTime, shift.endTime)
      if (group.shiftId && group.shiftName) return group.shiftName
      if (group.attendanceMode === 'Punch') return 'Employee roster'
      return clientDefault ? formatShift(clientDefault.from, clientDefault.to) : 'Client default'
    }))].join(', ')
  }
  const rowStatus = (row: PolicyListRow) => row.kind === 'default' ? (row.policy.isConfigured ? 'Saved' : 'Standard defaults') : row.isActive ? 'Active' : 'Inactive'
  const rowReviewDefault = (row: PolicyListRow) => {
    if (!showReviewDefault || row.clientId !== scheduleClientId) return null
    if (row.kind === 'default') {
      const key = defaultPayrollPolicyKey(row.clientId)
      return { key, current: reviewDefault.policyKey === key, partOnly: false, canSet: true }
    }
    const activeGroups = row.rows.filter(group => group.isActive)
    if (!activeGroups.length) return null
    const first = activeGroups[0]
    const batch = first.policyBatchId?.trim()
    const key = batch ? `batch:${batch}` : `group:${first.id}`
    const current = reviewDefault.policyKey === key || activeGroups.some(group => reviewDefault.policyKey === `group:${group.id}`)
    const partOnly = current && reviewDefault.policyKey !== key && activeGroups.length > 1
    const canSet = new Set(activeGroups.map(group => group.attendanceMode || 'Legacy')).size === 1
    return { key, current, partOnly, canSet }
  }
  const policyTags = (row: PolicyListRow) => {
    const review = rowReviewDefault(row)
    return <>{row.kind === 'default' && <Tag color="blue">Default</Tag>}
      {review?.current && <Tag color="geekblue">{review.partOnly ? 'Review default · one group' : 'Review default'}</Tag>}</>
  }
  const saveReviewDefault = async (key: string | null) => {
    if (await reviewDefault.save(key)) onMessage(key ? 'Attendance Review default saved.' : 'Attendance Review default cleared.')
  }
  const reviewActions = (row: PolicyListRow) => {
    const review = rowReviewDefault(row)
    if (!review) return null
    const disabled = reviewDefault.loading || reviewDefault.saving
    return <>
      {review.canSet && (!review.current || review.partOnly) && <Button htmlType="button" size="small" disabled={disabled}
        onClick={() => void saveReviewDefault(review.key)}>{review.partOnly ? 'Use whole policy' : 'Set as review default'}</Button>}
      {review.current && <Button htmlType="button" size="small" disabled={disabled} onClick={() => void saveReviewDefault(null)}>Clear review default</Button>}
    </>
  }

  const reset = () => {
    setErrors([]); setEmployeeQuery(''); setEditingGroupIds([]); setSavedCutoffDay(null); setFormRevision(current => current + 1)
    setForm(newScopedPolicy(clients, activeEmployees, groups, fixedClientId))
  }
  const openNew = () => { reset(); setDrawerOpen(true) }
  const applyScope = (patch: Partial<AttendancePolicyForm>) => {
    setErrors([])
    if (patch.clientId !== undefined && patch.clientId !== form.clientId) { setEditingGroupIds([]); setSavedCutoffDay(null) }
    setForm(current => {
      const changingClient = patch.clientId !== undefined && patch.clientId !== current.clientId
      const next = { ...current, ...patch, ...(changingClient ? { shiftId: null, allowedShiftIds: [], policyBatchId: undefined, attendanceCutoffDay: null, name: defaultPolicyName(clients.find(client => client.id === patch.clientId)) } : {}) }
      const scopedEmployees = activeEmployees.filter(employee => employee.clientId === next.clientId && (!next.workLocationIds.length || next.workLocationIds.includes(employee.workLocationId)))
      const keepDepartments = (items: string[]) => {
        const available = scopedEmployees.map(employee => employee.department).filter(Boolean)
        const kept = items.filter(item => available.length > 0 && matchesScope(available, item))
        return kept.length ? kept : items
      }
      const keepDesignations = (items: string[], departmentsForScope: string[]) => {
        const available = scopedEmployees.filter(employee => matchesScope(departmentsForScope, employee.department)).map(employee => employee.designation).filter(Boolean)
        const kept = items.filter(item => available.length > 0 && matchesScope(available, item))
        return kept.length ? kept : items
      }
      const normalized = patch.workLocationIds !== undefined ? (() => {
        if (!next.workLocationIds.length) return { ...next, workLocationId: 0, department: '', designation: '', departments: [], designations: [] }
        const departments = keepDepartments(next.departments)
        const designations = keepDesignations(next.designations, departments)
        return { ...next, workLocationId: patch.workLocationIds[0] || 0, department: departments[0] || '', designation: designations[0] || '', departments, designations }
      })() : patch.clientId ? { ...next, workLocationId: 0, workLocationIds: [], department: '', designation: '', departments: [], designations: [] } : patch.departments !== undefined ? (() => {
        if (!patch.departments.length) return { ...next, department: '', designation: '', departments: [], designations: [] }
        const designations = keepDesignations(next.designations, patch.departments)
        return { ...next, department: patch.departments[0] || '', designation: designations[0] || '', designations }
      })() : patch.designations !== undefined ? { ...next, designation: patch.designations[0] || '' } : next
      const retained = normalized.clientId === current.clientId ? current.employeeIds.filter(id => savedEmployeeIds.has(id)) : []
      return { ...normalized, employeeIds: [...new Set([...employeeIdsFor(normalized), ...retained])] }
    })
  }
  const set = <K extends keyof AttendancePolicyForm>(key: K, value: AttendancePolicyForm[K]) => { setErrors([]); setForm(current => ({ ...current, [key]: value })) }
  const setCycle = (start: number, end: number) => {
    setErrors([])
    setForm(current => ({ ...current, attendanceCycleStartDay: start, attendanceCycleEndDay: end }))
  }
  const toggleEmployee = (id: number) => set('employeeIds', form.employeeIds.includes(id) ? form.employeeIds.filter(item => item !== id) : [...form.employeeIds, id])
  const validate = () => {
    const next: string[] = []
    if (!form.name.trim()) next.push('Policy name is required.')
    if (!form.clientId) next.push('Select a client.')
    if (!form.workWeek) next.push('Select a weekly off pattern.')
    const cycleIssue = attendanceCycleIssue(form.attendanceCycleStartDay, form.attendanceCycleEndDay)
    if (cycleIssue) next.push(cycleIssue)
    if (!scopedEmployeeIds.length) next.push('Select at least one employee for the selected client and filters.')
    if (unavailableEmployeeIds.length) next.push(`Review ${unavailableEmployeeIds.length} selected employee(s) unavailable in the current scope: ${unavailableEmployeeIds.map(employeeLabel).join(', ')}. Restore the scope or explicitly remove these assignments; none have been removed automatically.`)
    if (form.attendanceMode === 'Punch' && !form.allowedShiftIds?.length) next.push('Select at least one allowed shift for punch-based attendance.')
    if (form.attendanceMode === 'Punch' && form.shiftId && !form.allowedShiftIds?.includes(form.shiftId)) next.push('Default shift must belong to the allowed list.')
    setErrors(next)
    if (next.length) onMessage(next.join(' '))
    return next.length === 0
  }

  const save = async () => {
    if (!validate()) return
    setSaving(true)
    const cutoffDay = form.attendanceCutoffDay ?? null
    const changedCutoff = cutoffDay !== savedCutoffDay
    const cycleUnchanged = savedFormPolicy && savedFormPolicy.attendanceCycleStartDay === form.attendanceCycleStartDay
      && savedFormPolicy.attendanceCycleEndDay === form.attendanceCycleEndDay
    const response = await saveAttendanceGroupBatch({
      policyBatchId: savedFormPolicy ? savedFormPolicy.policyBatchId : form.policyBatchId,
      ...(savedFormPolicy && !savedFormPolicy.policyBatchId?.trim() ? { existingGroupId: savedFormPolicy.id } : {}),
      clientId: form.clientId,
      shiftId: form.shiftId ?? null,
      attendanceMode: form.attendanceMode ?? 'Legacy',
      allowedShiftIds: form.allowedShiftIds ?? [],
      name: form.name,
      workLocationIds: form.workLocationIds,
      departments: form.departments,
      designations: form.designations,
      workWeek: form.workWeek,
      attendanceCycleStartDay: form.attendanceCycleStartDay,
      attendanceCycleEndDay: form.attendanceCycleEndDay,
      payrollReportGenerationDay: cycleUnchanged ? savedFormPolicy.payrollReportGenerationDay : form.attendanceCycleEndDay,
      ...(changedCutoff ? { attendanceCutoffDay: cutoffDay } : {}),
      isActive: form.isActive,
      employeeIds: scopedEmployeeIds
    })
    setSaving(false)
    if (response.ok && changedCutoff && (!response.data.length || response.data.some(group => (group.attendanceCutoffDay ?? null) !== cutoffDay))) {
      onMessage('The attendance cutoff could not be confirmed. Try saving again.')
      return
    }
    if (response.ok) {
      setDrawerOpen(false)
      setGroups(await getAttendanceGroups())
      setErrors([])
      onMessage('Attendance policy saved.')
    } else {
      const error = response.error || 'Unable to save attendance policy.'
      setErrors([error])
      onMessage(error)
    }
  }
  const edit = (group: AttendancePolicyRow) => {
    const rows = group.rows.length ? group.rows : [group]
    setErrors([])
    setEditingGroupIds(rows.map(row => row.id))
    setSavedCutoffDay(group.attendanceCutoffDay ?? null)
    setForm({
      ...emptyForm,
      ...group,
      attendanceMode: group.attendanceMode ?? 'Legacy',
      allowedShiftIds: group.allowedShiftIds ?? (group.shiftId ? [group.shiftId] : []),
      workLocationIds: Array.from(new Set(rows.map(row => row.workLocationId).filter(Boolean))),
      departments: unique(rows.map(row => row.department).filter(item => item && item.toLowerCase() !== 'all')),
      designations: unique(rows.map(row => row.designation).filter(item => item && item.toLowerCase() !== 'all')),
      employeeIds: Array.from(new Set(rows.flatMap(row => row.employeeIds || [])))
    })
    setDrawerOpen(true)
  }
  const remove = async (group: AttendancePolicyRow) => {
    if (!window.confirm(`Delete policy ${group.name}?`)) return
    const rows = group.rows.length ? group.rows : [group]
    const results = await Promise.all(rows.map(row => deleteAttendanceGroup(row.clientId, row.id)))
    if (results.every(response => response.ok)) {
      setGroups(await getAttendanceGroups())
      if (form.id === group.id) reset()
      onMessage('Attendance policy deleted.')
    } else {
      const error = results.find(response => !response.ok)?.error || 'Unable to delete attendance policy.'
      setErrors([error])
      onMessage(error)
    }
  }

  const scheduleStatus = (clientId: number, group?: AttendanceGroup) => {
    const schedule = schedules[clientId]
    if (!schedule || group && (!group.isActive || schedule.policyBatchIds.length > 0 && !schedule.policyBatchIds.includes(attendanceSchedulePolicyKey(group))))
      return 'Schedule job'
    return `${schedule.isActive ? 'Active' : 'Inactive'} · ${schedule.time.slice(0, 5)} IST`
  }
  const scheduleButton = (clientId: number, group?: AttendanceGroup) => {
    const status = scheduleStatus(clientId, group)
    return <Button htmlType="button" size="small" icon={<ClockCircleOutlined />}
      aria-label={`Schedule job${group ? ` for ${group.name}` : ''}${status === 'Schedule job' ? '' : `. ${status}`}`}
      onClick={() => setScheduleTarget({ clientId, policyBatchId: group?.isActive ? attendanceSchedulePolicyKey(group) : undefined })}>{status}</Button>
  }
  const savedFormPolicy = groups.find(group => editingGroupIds.includes(group.id) && group.clientId === form.clientId)

  return <section className="attendance-groups attendance-policy-workspace">
        {scheduleClientId > 0 && <AttendancePolicySettings key={`${scheduleClientId}:${initialAdvancedTab ?? ''}`} clientId={scheduleClientId}
          clientName={currentClient?.name || ''} policyName={primaryPolicy?.name ?? policyName} initialAdvancedTab={initialAdvancedTab}
          showDefaultAction={!primaryPolicy}
          policy={defaultPolicy} onPolicyChange={updateDefaultPolicy} defaultOpen={defaultEditorClientId === scheduleClientId} workWeeks={defaultWorkWeekChoices}
          categoryOptions={unique([...defaultSkillCategories, ...dropdowns.filter(item => item.type === 'Employee Category' && item.isActive && (!item.clientId || item.clientId === scheduleClientId)).map(item => item.value),
            ...employees.filter(employee => employee.clientId === scheduleClientId).map(employee => employee.personalDetails?.skillCategory ?? '')])}
          locations={locations.filter(location => location.clientId === scheduleClientId && location.isActive)}
          onDefaultOpenChange={open => setDefaultEditorClientId(open ? scheduleClientId : 0)}
          canManageSettings={canManageSettings} canManageGroups={canManageGroups && ready} onAddPolicy={openNew} onSaved={onMessage} />}
        {!linkedEmployeeId && (canManageSettings || canManageGroups) && reviewDefault.error && <Alert type="error" showIcon message="Attendance Review default" description={reviewDefault.error}
          action={<Button size="small" loading={reviewDefault.loading} onClick={reviewDefault.reload}>Reload</Button>} />}
        <AntCard className="settings-panel settings-table-panel attendance-group-panel attendance-group-table" size="small" aria-label="Attendance policy master">
          <RecruitmentRecordList rows={listRows} title={row => row.name} subtitle={row => row.workLocationName} filters={[{ key: 'location', label: 'Location', value: row => row.workLocationName }, { key: 'status', label: 'Status', value: rowStatus }]} emptyText={ready ? 'No attendance policies configured.' : 'Loading attendance policies…'} exportFileName="attendance-policies"
            hiddenCardColumns={['payrollSchedule']} cardSummaryColumns={['shiftSchedule', 'workWeek', 'cycle']}
            cardTitlePrefix={policyTags} actionsWidth={showReviewDefault ? 270 : undefined}
            cardExtra={canManageSchedule ? row => row.kind === 'scoped' ? scheduleButton(row.clientId, { ...row.rows[0], name: row.name, isActive: row.isActive }) : undefined : undefined} columns={[
            { key: 'name', label: 'Policy', value: row => row.name, render: row => <Space size={6} wrap><strong>{row.name}</strong>{policyTags(row)}</Space> },
            { key: 'clientName', label: 'Client' },
            { key: 'shiftSchedule', label: 'Shift schedule', value: shiftTimes },
            { key: 'workLocationName', label: 'Location' },
            { key: 'workWeek', label: 'Weekly off' },
            { key: 'cycle', label: 'Attendance cycle', value: row => formatCycle(row.attendanceCycleStartDay, row.attendanceCycleEndDay) },
            ...(canManageSchedule ? [{
              key: 'payrollSchedule', label: 'Schedule job', width: 165,
              value: (row: PolicyListRow) => row.kind === 'scoped' ? scheduleStatus(row.clientId, { ...row.rows[0], isActive: row.isActive }) : '—',
              render: (row: PolicyListRow) => row.kind === 'scoped' ? scheduleButton(row.clientId, { ...row.rows[0], name: row.name, isActive: row.isActive }) : '—',
            }] : []),
            { key: 'department', label: 'Department', value: row => row.kind === 'default' ? 'All departments' : row.department || '—' },
            { key: 'designation', label: 'Designation', value: row => row.kind === 'default' ? 'All designations' : row.designation || '—' },
            { key: 'attendanceMode', label: 'Mode', value: row => row.kind === 'default' ? 'Client default' : row.attendanceMode === 'Punch' ? 'Punch-based' : row.attendanceMode === 'Monthly' ? 'Monthly totals' : 'Legacy' },
            { key: 'employeeCount', label: 'Employees', value: row => row.kind === 'scoped' ? row.employeeCount : '—' },
            { key: 'isActive', label: 'Status', value: rowStatus }
          ]} actions={row => row.kind === 'default'
            ? <Space size={6} wrap><Button htmlType="button" size="small" type="primary" onClick={() => setDefaultEditorClientId(row.clientId)}>Edit</Button>{reviewActions(row)}</Space>
            : <Space size={6} wrap><Button htmlType="button" size="small" type="primary" onClick={() => edit(row)}>Edit</Button>
              {row.id === primaryPolicy?.id && <Button size="small" onClick={() => setDefaultEditorClientId(row.clientId)}>Salary divisor</Button>}
              <Button htmlType="button" size="small" danger onClick={() => void remove(row)}>Delete</Button>{reviewActions(row)}</Space>} />
        </AntCard>
    <Drawer className="settings-master-drawer attendance-policy-master-drawer" title={<div className="settings-drawer-title"><span>Attendance policy</span><h3>{form.id ? 'Edit attendance policy' : 'Add attendance policy'}</h3><p>Define client, location, employee scope, weekly off, cycle, and payroll report day.</p></div>} open={drawerOpen} width={760} onClose={() => setDrawerOpen(false)} destroyOnClose>
      <Form className="attendance-group-form settings-quick-form" component="div" layout="vertical" requiredMark={false}>
        <Form.Item label="Policy name" required><Input value={form.name} onChange={event => set('name', event.target.value)} placeholder="Consultants - RECL Site A" /></Form.Item>
        {!fixedClientId && <Form.Item label="Client" required><SearchSelect value={form.clientId} onChange={value => applyScope({ clientId: Number(value), id: 0 })} options={clients.map(clientChoice)} /></Form.Item>}
        <AttendancePolicyShiftFields value={form} allowLegacy={!!form.id || !!form.policyBatchId} onChange={patch => setForm(current => ({ ...current, ...patch }))} />
        <Form.Item label="Work Location" extra="Leave blank for all work locations."><Select mode="multiple" className="app-search-select attendance-policy-multi" popupClassName="app-search-select-dropdown" showSearch value={form.workLocationIds.map(String)} optionFilterProp="label" onChange={values => applyScope({ workLocationIds: values.map(Number), id: 0 })} options={clientLocations.map(location => ({ value: String(location.id), label: `${location.name} - ${location.city || location.state || 'Location'}` }))} /></Form.Item>
        <Row gutter={12}>
          <Col xs={24} md={12}><Form.Item label="Department" extra="Leave blank for all departments."><Select mode="multiple" className="app-search-select attendance-policy-multi" popupClassName="app-search-select-dropdown" showSearch value={form.departments} optionFilterProp="label" onChange={values => applyScope({ departments: values, id: 0 })} options={departments.map(item => ({ value: item, label: item }))} /></Form.Item></Col>
          <Col xs={24} md={12}><Form.Item label="Designation" extra="Leave blank for all designations."><Select mode="multiple" className="app-search-select attendance-policy-multi" popupClassName="app-search-select-dropdown" showSearch value={form.designations} optionFilterProp="label" onChange={values => applyScope({ designations: values, id: 0 })} options={designations.map(item => ({ value: item, label: item }))} /></Form.Item></Col>
        </Row>
        <Form.Item label="Weekly off pattern" required><SearchSelect value={form.workWeek} onChange={value => set('workWeek', value as AttendanceWorkWeek)} options={selectOptions(workWeeks, 'Select weekly off pattern')} /></Form.Item>
        <AttendanceSalaryPeriodFields key={`${form.clientId}:${formRevision}`} startDay={form.attendanceCycleStartDay} endDay={form.attendanceCycleEndDay}
          previewMonth={previewMonth} cutoffDay={form.attendanceCutoffDay ?? null} disabled={saving}
          onCycleChange={setCycle} onPreviewMonthChange={setPreviewMonth} onCutoffChange={day => set('attendanceCutoffDay', day)} />
        <Form.Item label="Payroll report date" extra={canManageSchedule && form.clientId > 0 ? scheduleButton(form.clientId, savedFormPolicy ? { ...savedFormPolicy, name: form.name } : undefined) : undefined}>
          <Input aria-label="Payroll report date" value={cyclePreview.endLabel} readOnly />
        </Form.Item>
        <Form.Item><AntCheckbox checked={form.isActive} onChange={event => set('isActive', event.target.checked)}>Active</AntCheckbox></Form.Item>
        <AntCard className="attendance-group-panel attendance-group-members" title={`Employees (${selectedMatchingCount}/${matchingEmployees.length})`} size="small" extra={<Space className="attendance-employee-tools" wrap><Input allowClear placeholder="Search employee..." value={employeeQuery} onChange={event => setEmployeeQuery(event.target.value)} /><Button size="small" onClick={() => set('employeeIds', matchingIds)}>Select all</Button><Button size="small" onClick={() => set('employeeIds', [])}>Clear</Button></Space>}>
          {!!unavailableEmployeeIds.length && <Alert type="warning" showIcon message="Saved assignments need review" description={<span>These selected employees are unavailable in the current scope and will not be removed automatically: {unavailableEmployeeIds.map(id => <label key={id} style={{ display: 'block' }}><input type="checkbox" checked onChange={() => toggleEmployee(id)} /> {employeeLabel(id)}</label>)}</span>} />}
          <div className="attendance-employee-picker">{visibleMatchingEmployees.length ? visibleMatchingEmployees.map(employee => <label className={form.employeeIds.includes(employee.id) ? 'selected' : ''} key={employee.id}><input type="checkbox" checked={form.employeeIds.includes(employee.id)} onChange={() => toggleEmployee(employee.id)} /><span>{fullName(employee)}</span><small>{employee.employeeCode} / {employee.department || 'No department'} / {employee.designation || 'No designation'}{mappedEmployeePolicyById.has(employee.id) && savedEmployeeIds.has(employee.id) ? ` / Also assigned to ${mappedEmployeePolicyById.get(employee.id)} — review the assignment` : ''}</small></label>) : <p>No employees match this scope.</p>}</div>
        </AntCard>
        <Divider />
        <div className="attendance-group-actions"><Button htmlType="button" onClick={reset}>Reset</Button><Button htmlType="button" type="primary" loading={saving} onClick={() => void save()}>{form.id ? 'Update policy' : 'Save policy'}</Button></div>
      </Form>
    </Drawer>
    {canManageSchedule && scheduleTarget && <AttendancePayrollScheduleEditor open
      clientId={scheduleTarget.clientId} policyBatchId={scheduleTarget.policyBatchId} onClose={() => setScheduleTarget(null)}
      onSaved={schedule => {
        scheduleRevision.current++
        setSchedules(current => ({ ...current, [schedule.clientId]: schedule }))
      }} />}
  </section>
}
