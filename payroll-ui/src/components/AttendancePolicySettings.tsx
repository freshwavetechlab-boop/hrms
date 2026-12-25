import { useEffect, useState } from 'react'
import { ClockCircleOutlined, SettingOutlined } from '@ant-design/icons'
import { Alert, Button, Checkbox, Col, Drawer, Form, Input, InputNumber, Radio, Row, Select, Space, Tabs } from 'antd'
import { getJsonResult, postJson } from '../services/apiClient'
import type { AttendanceSettings, SalaryDivisorPolicy, WorkLocation } from '../types/payroll'
import { attendanceCycleIssue, currentAttendanceMonth } from '../utils/attendanceCycle'
import { validateAttendanceRules } from '../utils/attendanceRules'
import AttendanceSettingsForm, { AttendanceRuleExtensions, AttendanceRuleFields } from './AttendanceSettingsForm'
import AttendanceShiftsManager from './AttendanceShiftsManager'
import { EmployeeDivisors } from './AttendancePolicyProfile'
import ClLwpPolicySimulator from './ClLwpPolicySimulator'
import SearchSelect, { selectOptions } from './SearchSelect'
import AttendanceSalaryPeriodFields from './AttendanceSalaryPeriodFields'
import { PageHeaderPortal } from './layout/AppPageHeader'
import './AttendancePolicySettings.css'

type DefaultPolicyTimes = { from: string; to: string }
export type DefaultAttendancePolicy = DefaultPolicyTimes & { clientId: number; isConfigured: boolean; workWeek?: string; attendanceCycleStartDay?: number; attendanceCycleEndDay?: number; attendanceCutoffDay?: number | null; attendanceRules?: AttendanceSettings; salaryDivisorPolicies?: SalaryDivisorPolicy[] }
type Props = {
  clientId: number; clientName: string; policyName: string; canManageSettings: boolean; canManageGroups: boolean
  initialAdvancedTab?: 'rules' | 'shifts'; onAddPolicy: () => void; onSaved: (message: string) => void
  policy?: DefaultAttendancePolicy; onPolicyChange: (policy: DefaultAttendancePolicy) => void
  defaultOpen: boolean; onDefaultOpenChange: (open: boolean) => void; workWeeks: string[]
  categoryOptions: string[]; locations: WorkLocation[]
  showDefaultAction: boolean
}

const endpoint = '/api/leave-attendance/attendance-policy/default'
const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export default function AttendancePolicySettings({ clientId, clientName, policyName, canManageSettings, canManageGroups, initialAdvancedTab, onAddPolicy, onSaved,
  policy, onPolicyChange, defaultOpen, onDefaultOpenChange, workWeeks, categoryOptions, locations, showDefaultAction }: Props) {
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(initialAdvancedTab && canManageSettings))

  useEffect(() => {
    if (!clientId || !canManageSettings) return
    const controller = new AbortController()
    void getJsonResult<DefaultAttendancePolicy | null>(`${endpoint}?clientId=${clientId}`, null, { cache: 'no-store', loader: false, signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return
      if (response.ok && response.data?.clientId === clientId) onPolicyChange(response.data)
      else setLoadError(response.error || 'Unable to load the default attendance policy.')
    })
    return () => controller.abort()
  }, [clientId, canManageSettings, onPolicyChange, reload])

  const attendanceRules = <><AttendanceSettingsForm clientId={clientId} onSaved={message => {
    onSaved(message)
    setReload(current => current + 1)
  }} embedded /><ClLwpPolicySimulator clientId={clientId} embedded /></>

  return <>
    <PageHeaderPortal slot="attendance-settings-page-controls">
      <Space wrap>
        {canManageSettings && <>
          <Button icon={<SettingOutlined />} onClick={() => setAdvancedOpen(true)}>Advanced settings</Button>
          {showDefaultAction && <Button type="primary" icon={<ClockCircleOutlined />} disabled={!policy} onClick={() => onDefaultOpenChange(true)}>Default policy</Button>}
        </>}
        {!canManageSettings && canManageGroups && <Button type="primary" disabled={!clientId} onClick={onAddPolicy}>Add scoped policy</Button>}
      </Space>
    </PageHeaderPortal>
    {loadError && <Alert type="error" showIcon message={loadError} action={<Button size="small" onClick={() => { setLoadError(''); setReload(current => current + 1) }}>Retry</Button>} />}
    {canManageSettings && defaultOpen && policy && <DefaultPolicyEditor key={clientId} policy={policy} policyName={policyName} workWeeks={workWeeks}
      onRulesSaved={onSaved} categoryOptions={categoryOptions} locations={locations}
      onClose={() => onDefaultOpenChange(false)} onSave={saved => {
        onPolicyChange(saved)
        onDefaultOpenChange(false)
        onSaved('Default attendance policy saved.')
      }} />}
    <Drawer rootClassName="attendance-policy-advanced-root" className="settings-master-drawer attendance-policy-advanced-drawer" destroyOnClose
      title="Advanced attendance settings"
      width="min(1200px, 100vw)" open={advancedOpen && canManageSettings} onClose={() => setAdvancedOpen(false)}>
      {advancedOpen && canManageSettings && <Tabs defaultActiveKey={initialAdvancedTab ?? 'rules'} items={[
        { key: 'rules', label: 'Attendance rules', children: attendanceRules },
        { key: 'employees', label: 'Employee divisors', children: <EmployeeDivisors key={clientId} clientId={clientId} /> },
        { key: 'shifts', label: 'Shifts & rosters', children: <AttendanceShiftsManager clientId={clientId} clientName={clientName} embedded /> },
        ...(canManageGroups ? [{ key: 'scope', label: 'Scoped policies', children: <Space direction="vertical" align="start"><p>Set an exception for selected employees, locations, departments or designations.</p><Button type="primary" onClick={() => { setAdvancedOpen(false); onAddPolicy() }}>Add scoped policy</Button></Space> }] : []),
      ]} />}
    </Drawer>
  </>
}

function DefaultPolicyEditor({ policy, policyName, workWeeks, onRulesSaved, onClose, onSave, categoryOptions, locations }: {
  policy: DefaultAttendancePolicy; policyName: string; workWeeks: string[]; onRulesSaved: (message: string) => void; onClose: () => void; onSave: (policy: DefaultAttendancePolicy) => void
  categoryOptions: string[]; locations: WorkLocation[]
}) {
  const [times, setTimes] = useState({ from: policy.from.slice(0, 5), to: policy.to.slice(0, 5) })
  const initialWorkWeek = policy.workWeek || 'Sunday off'
  const [workWeek, setWorkWeek] = useState(initialWorkWeek)
  const [rulesDraft, setRulesDraft] = useState<AttendanceSettings>()
  const rules = rulesDraft ?? policy.attendanceRules
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const savedCycleStart = policy.attendanceCycleStartDay || 1
  const savedCycleEnd = policy.attendanceCycleEndDay || 31
  const savedCutoff = policy.attendanceCutoffDay ?? null
  const [{ cycleStart, cycleEnd }, setCycle] = useState({ cycleStart: savedCycleStart, cycleEnd: savedCycleEnd })
  const [cutoffDay, setCutoffDay] = useState(savedCutoff)
  const [previewMonth, setPreviewMonth] = useState(currentAttendanceMonth)
  const cycleIssue = attendanceCycleIssue(cycleStart, cycleEnd)
  const versions = policy.salaryDivisorPolicies ?? []
  const [divisor, setDivisor] = useState<SalaryDivisorPolicy>(() => [...versions].sort((a, b) => b.effectiveMonth.localeCompare(a.effectiveMonth))[0]
    ?? { effectiveMonth: currentAttendanceMonth(), mode: 'ActualCycle', fixedDays: null, categoryRules: [] })
  const [divisorChanged, setDivisorChanged] = useState(false)
  const changeDivisor = (changes: Partial<SalaryDivisorPolicy>) => {
    setDivisor(current => ({ ...current, ...changes }))
    setDivisorChanged(true)
    setError('')
  }
  const changeCategoryRule = (index: number, changes: Partial<SalaryDivisorPolicy['categoryRules'][number]>) =>
    changeDivisor({ categoryRules: divisor.categoryRules.map((rule, position) => position === index ? { ...rule, ...changes } : rule) })

  const change = (key: keyof DefaultPolicyTimes, value: string) => {
    setTimes(current => ({ ...current, [key]: value }))
    setError('')
  }
  const changeRule = <K extends keyof AttendanceSettings>(key: K, value: AttendanceSettings[K]) => {
    if (!rules) return
    setRulesDraft(current => ({ ...(current ?? rules), [key]: value }))
    setError('')
  }
  const save = async () => {
    if (saving) return
    if (!validTime.test(times.from) || !validTime.test(times.to)) return setError('Enter a valid From and To time.')
    if (times.from === times.to) return setError('From and To times must be different.')
    if (!workWeek.trim()) return setError('Select a weekly off pattern.')
    if (cycleIssue) return setError(cycleIssue)
    const ruleErrors = rulesDraft ? validateAttendanceRules(rulesDraft) : []
    if (ruleErrors.length) return setError(ruleErrors.join(' '))
    setSaving(true)
    try {
      const changedCycle = cycleStart !== savedCycleStart || cycleEnd !== savedCycleEnd
      const changedCutoff = cutoffDay !== savedCutoff
      const request = { ...times, clientId: policy.clientId, ...(workWeek !== initialWorkWeek ? { workWeek } : {}),
        ...(changedCycle ? { attendanceCycleStartDay: cycleStart, attendanceCycleEndDay: cycleEnd } : {}),
        ...(changedCutoff ? { attendanceCutoffDay: cutoffDay } : {}), ...(rulesDraft ? { attendanceRules: rulesDraft } : {}),
        ...(divisorChanged ? { salaryDivisorPolicy: divisor } : {}) }
      const response = await postJson<typeof request, DefaultAttendancePolicy | null>(endpoint, request, null, { loader: false, toast: false })
      if (!response.ok || response.data?.clientId !== policy.clientId) return setError(response.error || 'Unable to save the default attendance policy.')
      if (request.workWeek && response.data.workWeek !== request.workWeek) return setError('The weekly off pattern could not be saved. Review the selection and try again.')
      if (changedCycle && (response.data.attendanceCycleStartDay !== cycleStart || response.data.attendanceCycleEndDay !== cycleEnd))
        return setError('The attendance cycle could not be saved. Review the selected days and try again.')
      if (changedCutoff && (response.data.attendanceCutoffDay ?? null) !== cutoffDay)
        return setError('The attendance cutoff could not be confirmed. Try saving again.')
      onSave(response.data)
    } finally {
      setSaving(false)
    }
  }

  return <Drawer className="settings-master-drawer" title={policyName} width={policy.isConfigured ? 'min(960px, 100vw)' : 'min(480px, 96vw)'} open
      closable={!saving} onClose={() => !saving && onClose()} footer={<Space><Button disabled={saving} onClick={onClose}>Cancel</Button><Button type="primary" loading={saving} onClick={() => void save()}>Save policy</Button></Space>}>
      <Form className="settings-quick-form attendance-policy-default-form" component={false} layout="vertical" disabled={saving} requiredMark={false}>
        {error && <Alert type="error" showIcon message={error} />}
        <Row gutter={12}>
          <Col xs={24} sm={12}><Form.Item label="From" htmlFor="default-attendance-from"><Input id="default-attendance-from" type="time" value={times.from} onChange={event => change('from', event.target.value)} /></Form.Item></Col>
          <Col xs={24} sm={12}><Form.Item label="To" htmlFor="default-attendance-to"><Input id="default-attendance-to" type="time" value={times.to} onChange={event => change('to', event.target.value)} /></Form.Item></Col>
        </Row>
        {validTime.test(times.from) && validTime.test(times.to) && times.to < times.from && <Alert type="info" message="Overnight shift. The To time is on the next day." />}
        <Form.Item label="Weekly off pattern">
          <SearchSelect value={workWeek} options={selectOptions(workWeeks)} disabled={saving} testId="default-policy-work-week"
            onChange={value => { setWorkWeek(value); setError('') }} />
        </Form.Item>
        <AttendanceSalaryPeriodFields startDay={cycleStart} endDay={cycleEnd} previewMonth={previewMonth} cutoffDay={cutoffDay} disabled={saving}
          onCycleChange={(start, end) => { setCycle({ cycleStart: start, cycleEnd: end }); setError('') }}
          onPreviewMonthChange={setPreviewMonth} onCutoffChange={day => { setCutoffDay(day); setError('') }} />
        <p>Applies to employees who use the client’s default policy.</p>
        <section aria-label="Salary divisor">
          <Form.Item label="Salary divisor" extra="Category rules apply by default. Use Advanced settings → Employee divisors for individual exceptions.">
            <Radio.Group value={divisor.mode} onChange={event => changeDivisor({
              mode: event.target.value, fixedDays: event.target.value === 'FixedDays' ? divisor.fixedDays ?? 30 : null,
            })}>
              <Space wrap>
                <Radio value="ActualCycle">Actual cycle days</Radio>
                <Radio value="FixedDays">Fixed days</Radio>
                <Radio value="ScheduledWorkingDays">Scheduled working days</Radio>
              </Space>
            </Radio.Group>
          </Form.Item>
          <Row gutter={12}>
            <Col xs={24} sm={12}><Form.Item label="Effective payroll month">
              <Input aria-label="Effective payroll month" type="month" value={divisor.effectiveMonth}
                onChange={event => changeDivisor(versions.find(version => version.effectiveMonth === event.target.value) ?? { effectiveMonth: event.target.value })} />
            </Form.Item></Col>
            {divisor.mode === 'FixedDays' && <Col xs={24} sm={12}><Form.Item label="Fixed payroll days">
              <InputNumber aria-label="Fixed payroll days" min={1} max={31} precision={0} value={divisor.fixedDays} onChange={fixedDays => changeDivisor({ fixedDays })} />
            </Form.Item></Col>}
          </Row>
          <Form.Item extra="Extra payable days count towards wages. Excel uploads keep these days out of overtime.">
            <Checkbox checked={divisor.allowPayableAbovePayrollDays ?? false}
              onChange={e => changeDivisor({ allowPayableAbovePayrollDays: e.target.checked })}>Allow Payable Days Above Payroll Days</Checkbox>
          </Form.Item>
          {divisor.categoryRules.map((rule, index) => <Row gutter={8} key={index}>
            <Col xs={24} sm={8}><Form.Item label="Employee category">
              <SearchSelect value={rule.category || undefined} options={selectOptions([...new Set([...categoryOptions, rule.category].filter(Boolean))])}
                onChange={category => changeCategoryRule(index, { category })} />
            </Form.Item></Col>
            <Col xs={24} sm={8}><Form.Item label="Work location">
              <Select showSearch optionFilterProp="label" aria-label="Work location" value={rule.workLocationId ?? 0}
                options={[{ value: 0, label: 'All locations' }, ...locations.map(location => ({ value: location.id, label: location.name }))]}
                onChange={value => changeCategoryRule(index, { workLocationId: value || null })} />
            </Form.Item></Col>
            <Col xs={12} sm={4}><Form.Item label="Payroll days">
              <InputNumber aria-label="Category payroll days" min={1} max={31} precision={0} value={rule.fixedDays || null}
                onChange={value => changeCategoryRule(index, { fixedDays: value ?? 0 })} />
            </Form.Item></Col>
            <Col xs={12} sm={4}><Form.Item label=" ">
              <Button type="text" danger onClick={() => changeDivisor({ categoryRules: divisor.categoryRules.filter((_, position) => position !== index) })}>Remove</Button>
            </Form.Item></Col>
          </Row>)}
          <Form.Item><Button onClick={() => changeDivisor({ categoryRules: [...divisor.categoryRules, { category: '', workLocationId: null, fixedDays: 26 }] })}>Add category rule</Button></Form.Item>
        </section>
        {policy.isConfigured && rules && <AttendanceRuleFields form={rules} set={changeRule} embedded />}
      </Form>
      {policy.isConfigured && <>
        <AttendanceRuleExtensions clientId={policy.clientId} onSaved={onRulesSaved} />
        <ClLwpPolicySimulator clientId={policy.clientId} embedded />
      </>}
  </Drawer>
}
