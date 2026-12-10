import { ApartmentOutlined, PushpinOutlined, ReloadOutlined, TeamOutlined } from '@ant-design/icons'
import { Alert, Button, Tag } from 'antd'
import { clientChoice } from '../components/ClientOption'
import { usePayrollAgenticPage, usePayrollNativeTool } from '../components/agentic/PayrollAgenticBridge'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PayrollLocationAttendance from '../components/PayrollLocationAttendance'
import SearchSelect from '../components/SearchSelect'
import { useToast, type ToastType } from '../components/ToastProvider'
import { getClientsResult } from '../services/payrollService'
import { useAttendanceReviewDefault } from '../hooks/useAttendanceReviewDefault'
import { getAttendanceGroupsResult, getDefaultPayrollAttendancePolicyResult, type DefaultPayrollAttendancePolicy } from '../services/leaveAttendanceService'
import type { AttendanceGroup, Client } from '../types/payroll'
import { useAuthSession } from '../components/AuthGate'
import { useClientMetadata } from '../hooks/useClientMetadata'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { soleClientAttendancePolicy } from '../utils/attendancePolicyScope'
import { attendancePayrollUrl, defaultPayrollPolicyKey } from '../utils/payrollAttendanceNavigation'
import type { AttendancePayrollNavigate } from '../components/AttendancePayrollNavigation'
import '../components/PayrollLocationFlow.css'

type AttendanceRouteState = { clientId?: number; period?: string; groupIds?: number[]; employeeIds?: number[]; workLocationId?: number; policyBatchId?: string } | null
type AttendancePolicies = { clientId: number; groups?: AttendanceGroup[]; defaultPolicy?: DefaultPayrollAttendancePolicy | null; groupsError: string; defaultError: string }

const idsFrom = (value?: string | null) => Array.from(new Set((value || '').split(',').map(item => Number(item)).filter(id => Number.isFinite(id) && id > 0)))
const idsFromState = (value: unknown) => Array.isArray(value) ? Array.from(new Set(value.map(item => Number(item)).filter(id => Number.isFinite(id) && id > 0))) : []
const validPeriod = (value?: string | null) => value && /^\d{4}-\d{2}$/.test(value) ? value : ''
const policyBatchKey = (group: AttendanceGroup) => group.policyBatchId?.trim() || `group:${group.id}`
const policyBatchName = (groups: AttendanceGroup[]) => {
  const name = groups[0]?.name || 'Attendance policy'
  return name.replace(/\s+-\s+.+$/i, '').trim() || name
}
const defaultPolicyLabel = 'Default attendance policy'

export default function PayrollAttendancePage() {
  const assistant = usePayrollNativeTool()
  const session = useAuthSession()
  const clientMetadata = useClientMetadata()
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = scopedClientId > 0 && !session?.user.permissions.includes('settings.manage')
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = location.state as AttendanceRouteState
  const routeContext = useMemo(() => {
    const params = new URLSearchParams(location.search)
    const stateGroupIds = idsFromState(routeState?.groupIds)
    const stateEmployeeIds = idsFromState(routeState?.employeeIds)
    return {
      clientId: assistant?.clientId || Number(routeState?.clientId || params.get('clientId') || 0) || 0,
      period: assistant?.period || validPeriod(routeState?.period || params.get('period')),
      policyBatchId: assistant ? '' : (routeState?.policyBatchId || params.get('policyBatchId') || '').trim(),
      groupIds: assistant ? [] : stateGroupIds.length ? stateGroupIds : idsFrom(params.get('groupIds')),
      employeeIds: assistant ? assistant.employeeIds : Array.isArray(routeState?.employeeIds) ? stateEmployeeIds : params.has('employeeIds') ? idsFrom(params.get('employeeIds')) : undefined,
      workLocationId: assistant ? undefined : routeState?.workLocationId ?? (params.has('workLocationId') ? Number(params.get('workLocationId')) || 0 : undefined)
    }
  }, [location.search, routeState, assistant?.clientId, assistant?.period, assistant?.employeeIds])
  const [clients, setClients] = useState<Client[]>([])
  const [clientError, setClientError] = useState(''), [clientReload, setClientReload] = useState(0), [clientsLoading, setClientsLoading] = useState(true)
  const [clientId, setClientId] = useState(0)
  const [reviewChoice, setReviewScope] = useState('')
  const [requestedBatchId, setRequestedBatchId] = useState('')
  const [focusedEmployeeIds, setFocusedEmployeeIds] = useState<number[]>()
  const [policies, setPolicies] = useState<AttendancePolicies | null>(null)
  const [policiesReload, setPoliciesReload] = useState(0)
  const reviewDefault = useAttendanceReviewDefault(clientId)
  const currentPolicies = policies?.clientId === clientId ? policies : null
  const groups = currentPolicies?.groups ?? []
  const defaultPolicy = currentPolicies?.defaultPolicy ?? null
  const defaultKey = defaultPayrollPolicyKey(clientId)
  const groupsError = currentPolicies?.groupsError ?? ''
  const defaultError = currentPolicies?.defaultError ?? ''
  const hasCategoryDivisors = defaultPolicy?.salaryDivisorPolicies?.some(version => version.categoryRules.length)
  const primaryPolicy = hasCategoryDivisors
    ? soleClientAttendancePolicy(groups, clientMetadata.get(clientId)?.activeEmployeeCount)
    : undefined
  const savedKey = reviewDefault.policyKey
  const savedPolicyAvailable = savedKey === defaultKey ? !defaultError
    : savedKey?.startsWith('group:') ? groups.some(group => `group:${group.id}` === savedKey)
      : savedKey?.startsWith('batch:') && groups.some(group => `batch:${policyBatchKey(group)}` === savedKey)
  const scopedFallback = groups.length === 1 ? `group:${groups[0].id}` : groups.length ? 'all' : ''
  const reviewScope = reviewChoice || (savedPolicyAvailable && !(primaryPolicy && savedKey === defaultKey) ? savedKey || '' : '')
    || scopedFallback || (!groupsError && defaultPolicy ? defaultKey : '')
  const loadingPolicies = (!reviewChoice && reviewDefault.loading) || (reviewScope.startsWith('default:')
    ? currentPolicies?.defaultPolicy === undefined
    : !currentPolicies?.groups || (!groupsError && groups.length <= 1 && currentPolicies.defaultPolicy === undefined))
  const toast = useToast()

  useEffect(() => {
    let activeRequest = true
    setClientError(''); setClientsLoading(true)
    void getClientsResult(true, false, { loader: false, forceRefresh: clientReload > 0 }).then((result) => {
      if (!activeRequest) return
      if (!result.ok) throw Error(result.error || 'Clients could not be loaded.')
      const rows = result.data
      const active = rows.filter(row => row.isActive)
      setClients(active)
      setClientId(current => {
        if (current && active.some(client => client.id === current)) return current
        if (clientScoped) return scopedClientId
        return routeContext.clientId && active.some(client => client.id === routeContext.clientId) ? routeContext.clientId : 0
      })
    }).catch(error => { if (activeRequest) setClientError(error instanceof Error ? error.message : 'Clients could not be loaded.') }).finally(() => { if (activeRequest) setClientsLoading(false) })
    return () => { activeRequest = false }
  }, [clientScoped, routeContext.clientId, scopedClientId, clientReload])

  useEffect(() => {
    if (!routeContext.clientId && !routeContext.period && !routeContext.policyBatchId && !routeContext.groupIds.length && !routeContext.employeeIds) return
    if (clientScoped) setClientId(scopedClientId)
    else if (routeContext.clientId) setClientId(routeContext.clientId)
    setFocusedEmployeeIds(routeContext.employeeIds)
    setRequestedBatchId(routeContext.policyBatchId)
    if (routeContext.policyBatchId.startsWith('default:')) {
      setReviewScope(routeContext.groupIds.length ? `batch:${routeContext.policyBatchId}` : routeContext.policyBatchId)
    } else {
      setReviewScope(routeContext.groupIds.length ? `groups:${routeContext.groupIds.join(',')}` : routeContext.policyBatchId ? `batch:${routeContext.policyBatchId}` : '')
    }
  }, [clientScoped, location.key, routeContext.clientId, routeContext.period, routeContext.policyBatchId, routeContext.groupIds, routeContext.employeeIds, scopedClientId])

  useEffect(() => {
    if (!clientId) return
    let activeRequest = true
    setPolicies({ clientId, groupsError: '', defaultError: '' })
    void getAttendanceGroupsResult(clientId).catch(() => null).then(scoped => {
      if (!activeRequest) return
      const scopedLoaded = scoped?.ok && Array.isArray(scoped.data)
      const active = scopedLoaded ? scoped.data.filter(row => row.clientId === clientId && row.isActive) : []
      setPolicies(current => current?.clientId === clientId ? { ...current, groups: active,
        groupsError: scopedLoaded ? '' : scoped?.error || 'Attendance policies could not be loaded. Refresh to try again.' } : current)
      setReviewScope(current => {
        const requestedIds = current.startsWith('groups:') ? idsFrom(current.slice(7)) : []
        if (requestedIds.some(id => !active.some(group => group.id === id))) return current
        if (requestedIds.length > 1) return `groups:${requestedIds.join(',')}`
        if (requestedIds.length === 1) return `group:${requestedIds[0]}`
        if (current.startsWith('groups:')) return current
        if (current === 'all' && active.length) return current
        if (current.startsWith('batch:') || current.startsWith('default:')) return current
        if (active.some(group => `group:${group.id}` === current)) return current
        return ''
      })
    })
    void getDefaultPayrollAttendancePolicyResult(clientId).catch(() => null).then(result => {
      if (!activeRequest) return
      const configuration = result?.ok && result.data?.clientId === clientId ? result.data : null
      setPolicies(current => current?.clientId === clientId ? { ...current, defaultPolicy: configuration,
        defaultError: configuration ? '' : result?.error || 'The default attendance policy could not be loaded.' } : current)
    })
    return () => { activeRequest = false }
  }, [clientId, policiesReload])

  const selectedDefault = reviewScope === defaultKey ? defaultPolicy : null

  const selectedGroups = useMemo(() => {
    if (reviewScope === 'all') return groups
    if (reviewScope.startsWith('batch:')) {
      const key = reviewScope.slice(6)
      return groups.filter(group => policyBatchKey(group) === key)
    }
    if (reviewScope.startsWith('groups:')) {
      const ids = idsFrom(reviewScope.slice(7))
      if (ids.some(id => !groups.some(group => group.id === id))) return []
      return groups.filter(group => ids.includes(group.id))
    }
    const group = groups.find(row => `group:${row.id}` === reviewScope)
    return group ? [group] : []
  }, [groups, reviewScope])
  const mixedAttendanceModes = new Set(selectedGroups.map(group => group.attendanceMode || 'Legacy')).size > 1
  const selectedGroup = useMemo(() => {
    if (selectedDefault) {
      return {
        id: 0, clientId, clientName: '', policyBatchId: defaultKey, name: defaultPolicyLabel,
        attendanceMode: 'Monthly' as const, workLocationId: 0, workLocationName: 'All locations', department: '', designation: '',
        workWeek: selectedDefault.workWeek, attendanceCycleStartDay: selectedDefault.attendanceCycleStartDay,
        attendanceCycleEndDay: selectedDefault.attendanceCycleEndDay, payrollReportGenerationDay: selectedDefault.payrollReportGenerationDay ?? selectedDefault.attendanceCycleEndDay,
        isActive: true, employeeIds: focusedEmployeeIds ?? [], employeeCount: focusedEmployeeIds?.length ?? 0, employeeNames: ''
      }
    }
    if (!selectedGroups.length || mixedAttendanceModes) return null
    const focusedIds = focusedEmployeeIds?.filter(id => selectedGroups.some(group => group.employeeIds.includes(id)))
    if (selectedGroups.length === 1 && !focusedEmployeeIds) return selectedGroups[0]
    const employeeIds = focusedIds ?? Array.from(new Set(selectedGroups.flatMap(group => group.employeeIds)))
    const base = selectedGroups[0]
    return {
      ...base,
      id: 0,
      name: reviewScope === 'all' ? 'All attendance policies' : selectedGroups.length === 1 ? base.name : `${selectedGroups.length} selected policies`,
      workLocationId: selectedGroups.length === 1 ? base.workLocationId : 0,
      workLocationName: selectedGroups.length === 1 ? base.workLocationName : 'Selected locations',
      workWeek: selectedGroups.length === 1 ? base.workWeek : '',
      employeeIds,
      employeeCount: employeeIds.length,
      employeeNames: ''
    }
  }, [clientId, defaultKey, selectedDefault, focusedEmployeeIds, reviewScope, selectedGroups, mixedAttendanceModes])
  const reviewScopeOptions = useMemo(() => {
    if (primaryPolicy && selectedGroups.some(group => group.id === primaryPolicy.id)) {
      return [{ value: reviewScope, label: primaryPolicy.name }]
    }
    const batchOptions = Array.from(groups.reduce((map, group) => {
      const key = policyBatchKey(group)
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(group)
      return map
    }, new Map<string, AttendanceGroup[]>()).entries())
      .filter(([key, rows]) => rows.length > 1 || reviewScope === `batch:${key}`)
      .map(([key, rows]) => ({ value: `batch:${key}`, label: `${policyBatchName(rows)} - ${Array.from(new Set(rows.flatMap(row => row.employeeIds))).length} employees` }))
    const allEmployeeCount = Array.from(new Set(groups.flatMap(group => group.employeeIds))).length
    const options = [
      ...(groups.length ? [{ value: 'all', label: `All scoped attendance policies - ${allEmployeeCount} employees` }] : []),
      ...batchOptions,
      ...groups.map(group => ({ value: `group:${group.id}`, label: `${group.name} - ${group.workLocationName || 'Location'}` })),
      ...(defaultPolicy ? [{ value: defaultKey, label: defaultPolicyLabel }] : [])
    ]
    return reviewScope.startsWith('groups:') && selectedGroups.length ? [{ value: reviewScope, label: selectedGroups.length === 1 ? `${selectedGroups[0].name} - ${selectedGroups[0].workLocationName || 'Location'}` : `${selectedGroups.length} selected policies` }, ...options] : options
  }, [groups, reviewScope, selectedGroups, defaultKey, defaultPolicy, primaryPolicy])

  const changeClient = (id: number) => {
    if (id === clientId) return
    setPolicies(null)
    setClientId(id); setReviewScope(''); setRequestedBatchId(''); setFocusedEmployeeIds(undefined)
  }
  const headerClient = <PageHeaderPortal slot="attendance-review-client-controls">
    {!clientScoped && !assistant && <label className="attendance-review-client"><span><TeamOutlined /> Client</span><SearchSelect testId="attendance-client-select" value={clientId || ''} placeholder="Select client" onChange={value => changeClient(Number(value))} options={clients.map(clientChoice)} /></label>}
  </PageHeaderPortal>
  const selectedSingle = selectedGroups.length === 1 ? selectedGroups[0] : undefined
  const singleBatch = selectedSingle?.policyBatchId?.trim()
  const saveKey = !mixedAttendanceModes && (selectedDefault ? defaultKey : selectedGroups.length > 0 && reviewScope.startsWith('batch:') ? reviewScope
    : selectedSingle && reviewScope.startsWith('group:')
      ? singleBatch && groups.filter(group => policyBatchKey(group) === singleBatch).length === 1 ? `batch:${singleBatch}` : reviewScope
      : '')
  const isSavedDefault = !!savedKey && (savedKey === reviewScope || savedKey === saveKey)
  const showDefaultControls = !assistant && !loadingPolicies && reviewDefault.canSave
  const updateReviewDefault = async () => {
    if (!saveKey || reviewDefault.saving) return
    // Keep the open review on this policy even when clearing its future default.
    setReviewScope(reviewScope)
    if (await reviewDefault.save(isSavedDefault ? null : saveKey)) {
      toast(isSavedDefault ? 'Attendance Review default cleared.' : 'Default policy saved for this client’s Attendance Review.', 'success')
    }
  }
  const clientControl = <div className="attendance-review-field attendance-review-policy">
    <span><ApartmentOutlined /> Attendance policy {isSavedDefault && <Tag color="green">Saved default</Tag>}</span>
    <div className="attendance-review-policy-picker">
      <SearchSelect testId="attendance-policy-select" ariaLabel="Attendance policy" value={reviewScopeOptions.some(option => option.value === reviewScope) ? reviewScope : ''} placeholder={!clientId ? 'Select client first' : loadingPolicies ? 'Loading policies...' : 'Select attendance policy'} disabled={!clientId || !reviewScopeOptions.length || reviewDefault.saving} onChange={value => { setReviewScope(value); setRequestedBatchId(''); setFocusedEmployeeIds(undefined) }} options={reviewScopeOptions} />
      {showDefaultControls && saveKey && <Button size="small" icon={isSavedDefault ? undefined : <PushpinOutlined />} loading={reviewDefault.saving} onClick={() => void updateReviewDefault()}>{isSavedDefault ? 'Clear default' : 'Set as default'}</Button>}
    </div>
    {reviewDefault.error && <small className="attendance-review-default-error" role="status">{reviewDefault.error} <button type="button" onClick={reviewDefault.reload}>Reload setting</button></small>}
  </div>
  usePayrollAgenticPage({ clientId, task: 'attendance', period: routeContext.period, onClientChange: changeClient })
  const selectedGroupIds = selectedGroups.map(group => group.id)
  const policyBatchId = selectedDefault ? defaultKey : reviewScope.startsWith('batch:') ? reviewScope.slice(6)
    : routeContext.clientId === clientId && routeContext.groupIds.length === selectedGroupIds.length && selectedGroupIds.every(id => routeContext.groupIds.includes(id)) ? requestedBatchId : ''
  const onPayrollNavigate: AttendancePayrollNavigate = (step, scope) => {
    if (assistant) { if (step === 'employees') assistant.done(); else void assistant.open({ kind: 'payroll', clientId, period: scope.month, employeeIds: scope.employeeIds || selectedGroup?.employeeIds || [] }); return }
    navigate(attendancePayrollUrl({ clientId, period: scope.month,
      groupIds: selectedGroupIds, employeeIds: scope.employeeIds || selectedGroup?.employeeIds || [], workLocationId: scope.workLocationId, policyBatchId }, step))
  }

  if (clientError || clientsLoading) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    {clientError ? <Alert type="error" showIcon message="Clients could not be loaded" description={clientError} action={<Button icon={<ReloadOutlined />} onClick={() => setClientReload(value => value + 1)}>Retry clients</Button>} /> : <p role="status">Loading authorized clients…</p>}
  </section>

  if (!clientId) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    <div className="card attendance-policy-empty attendance-client-empty">
      <div className="attendance-empty-copy"><h3>Select a client to continue</h3><p>{groupsError || 'Choose a client above to load its attendance policies and employees.'}</p></div>
    </div>
  </section>

  if (loadingPolicies) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    <div className="card attendance-policy-empty">
      <div className="attendance-empty-copy" role="status"><h3>Loading attendance policies</h3><p>Please wait while the selected client configuration is loaded.</p></div>
    </div>
  </section>

  if (!selectedGroup) return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PageHeaderPortal slot="attendance-review-page-controls"><div className="attendance-review-toolbar">{clientControl}</div></PageHeaderPortal>
    <div className="card attendance-policy-empty">
      <div className="attendance-empty-copy"><h3>{groupsError ? 'Unable to load attendance policies' : mixedAttendanceModes ? 'Select one attendance input mode' : 'Selected attendance policy is unavailable'}</h3><p>{groupsError || (mixedAttendanceModes ? 'These policies use different monthly and date-wise attendance inputs. Select a specific policy above to review and save its employees.' : reviewScope === defaultKey && defaultError || !groups.length && defaultError || 'Choose an available attendance policy above to continue.')}</p>
        {(groupsError || defaultError) && <Button icon={<ReloadOutlined />} onClick={() => setPoliciesReload(value => value + 1)}>Retry policies</Button>}</div>
    </div>
  </section>

  return <section className="pay-runs payroll-attendance-page">
    {headerClient}
    <PayrollLocationAttendance key={`${clientId}:${reviewScope}`} clientId={clientId} group={selectedGroup} groupIds={selectedGroupIds}
      policyBatchId={policyBatchId} focusedEmployeeIds={selectedDefault ? focusedEmployeeIds : undefined}
      preferMonthlyInputs={!!hasCategoryDivisors && groups.length === 1 && !!selectedGroupIds.length}
      reviewMonth={routeContext.period} initialLocationId={routeContext.clientId === clientId ? routeContext.workLocationId : undefined} clientControl={clientControl} onPayrollNavigate={onPayrollNavigate} onMessage={(message, type: ToastType = 'success') => toast(message, type)} />
  </section>
}
