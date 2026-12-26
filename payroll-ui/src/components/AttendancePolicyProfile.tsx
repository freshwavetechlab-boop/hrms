import { useEffect, useState } from 'react'
import { CalendarOutlined, CheckCircleFilled } from '@ant-design/icons'
import { Alert, Button, Checkbox, Drawer, Input, InputNumber, Radio, Select, Skeleton, Space, Table, Tag } from 'antd'
import type { Employee, SalaryDivisorPolicy } from '../types/payroll'
import { getJsonResult, postJson } from '../services/apiClient'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { attendanceCycleDayOptions, attendanceCycleEndOptions, attendanceCyclePreview, currentAttendanceMonth, suggestedAttendanceCycleEnd } from '../utils/attendanceCycle'
import './SalaryProfileDrawer.css'
import './AttendancePolicyProfile.css'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { useWindowsMode } from '../theme/workspaceMode'
import { EmployeeProfileHeader } from './EmployeeProfileHeader'

const endpoint = '/api/leave-attendance/attendance-policy/employees'
type Mode = SalaryDivisorPolicy['mode'] | 'Default'
type Choice = { mode: Mode; fixedDays: number | null }
type Cycle = { startDay: number | null; endDay: number | null }
type Row = Choice & {
  defaultAllowPayableAbovePayrollDays: boolean; allowPayableAbovePayrollDays?: boolean | null
  payableHistory?: { effectiveMonth: string; allowPayableAbovePayrollDays?: boolean | null }[]
  id: number; code: string; name: string; category?: string; location?: string
  cycleDays: number | null; days: number | null; inheritedMode: Mode; inheritedDays: number | null
  manual: number | null; issue: string; history: (Choice & { effectiveMonth: string })[]
  defaultStartDay: number | null; defaultEndDay: number | null
  cycleStartDay: number | null; cycleEndDay: number | null; cycleHistory: (Cycle & { effectiveMonth: string })[]
}
type Response = { clientId: number; month: string; rows: Row[] }
const follow: Choice = { mode: 'Default', fixedDays: null }
const labels = { Default: 'Default policy', ActualCycle: 'Actual cycle days', FixedDays: 'Fixed days', ScheduledWorkingDays: 'Scheduled working days' }
const monthLabel = (value: string) => new Date(value + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })

export default function AttendancePolicyProfile({ employee, canEdit, onClose }: {
  employee: Employee; canEdit: boolean; onClose: () => void
}) {
  const windows = useWindowsMode()
  return <Drawer open placement="right" width="min(540px, 100vw)" className={`salary-profile-drawer${windows ? ' employee-profile-windows' : ''}`} onClose={onClose}
    title={<span className="salary-profile-title"><WorkspaceIcon icon="calendarCheck"><CalendarOutlined /></WorkspaceIcon>Attendance Policy Profile</span>}>
    <EmployeeProfileHeader employee={employee} />
    <EmployeeDivisors clientId={employee.clientId} employeeId={employee.id} canEdit={canEdit && employee.isActive} />
  </Drawer>
}

export function EmployeeDivisors({ clientId, employeeId, canEdit = true }: {
  clientId: number; employeeId?: number; canEdit?: boolean
}) {
  const [month, setMonth] = useState(currentAttendanceMonth)
  const [rows, setRows] = useState<Row[]>()
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState('')
  const [choice, setChoice] = useState<Choice>(follow)
  const [cycle, setCycle] = useState<Cycle | null>(null)
  const [payableRule, setPayableRule] = useState<boolean | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [search, setSearch] = useState('')
  const single = employeeId !== undefined
  const row = single ? rows?.[0] : undefined
  const change = (next: Choice) => { setChoice(next); setSaved(''); setError('') }
  const changeCycle = (next: Cycle | null) => { setCycle(next); setSaved(''); setError('') }
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month)

  useEffect(() => {
    setRows(undefined)
    setSelected([])
    setError('')
    if (!validMonth) return
    const controller = new AbortController()
    const url = endpoint + '?clientId=' + clientId + '&month=' + month + (single ? '&employeeId=' + employeeId : '')
    void getJsonResult<Response | null>(url, null, { cache: 'no-store', loader: false, toast: false, signal: controller.signal }).then(({ ok, data, error }) => {
      if (controller.signal.aborted) return
      if (!ok || data?.clientId !== clientId || data.month !== month || single && data.rows[0]?.id !== employeeId) {
        setError(error || 'Could not load this attendance policy.')
        return
      }
      setRows(data.rows)
      const current = single ? data.rows[0] : follow
      setChoice({ mode: current.mode, fixedDays: current.fixedDays })
      const profile = single ? data.rows[0] : undefined
      setPayableRule(profile?.allowPayableAbovePayrollDays ?? null)
      setCycle(profile?.cycleStartDay ? { startDay: profile.cycleStartDay, endDay: profile.cycleEndDay } : null)
    })
    return () => controller.abort()
  }, [clientId, employeeId, month, single, reload, validMonth])

  const ids = row ? [row.id] : selected
  const updateDivisor = !row || row.mode !== choice.mode || row.fixedDays !== choice.fixedDays
  const cycleStartDay = cycle?.startDay ?? null
  const cycleEndDay = cycle?.endDay ?? null
  const updateCycle = !!row && ((row.cycleStartDay ?? null) !== cycleStartDay || (row.cycleEndDay ?? null) !== cycleEndDay)
  const start = cycleStartDay ?? row?.defaultStartDay ?? null
  const end = cycleEndDay ?? row?.defaultEndDay ?? null
  const preview = attendanceCyclePreview(month, start ?? 0, end ?? 0)
  const updatePayableRule = !!row && (row.allowPayableAbovePayrollDays ?? null) !== payableRule
  const changed = (updateDivisor || updateCycle || updatePayableRule) && (!row || preview.days > 0)
  const history = row ? [...row.history.map(p => ({ month: p.effectiveMonth, key: 'days', label: labels[p.mode] + (p.fixedDays ? ' · ' + p.fixedDays : '') })),
    ...(row.payableHistory ?? []).map(p => ({ month: p.effectiveMonth, key: 'payable', label: 'Extra payable days · ' + (p.allowPayableAbovePayrollDays == null ? 'Default' : p.allowPayableAbovePayrollDays ? 'On' : 'Off') })),
    ...(row.cycleHistory ?? []).map(p => ({ month: p.effectiveMonth, key: 'cycle', label: p.startDay ? 'Cycle · ' + p.startDay + ' – ' + p.endDay : 'Default cycle' }))]
    .sort((a, b) => b.month.localeCompare(a.month)) : []
  const save = async () => {
    if (!canEdit || !rows || saving || !ids.length || !changed) return
    setSaving(true)
    setSaved('')
    setError('')
    const body = { clientId, employeeIds: ids, effectiveMonth: month, ...choice, updateDivisor, updateCycle, cycleStartDay, cycleEndDay,
      updatePayableRule, allowPayableAbovePayrollDays: payableRule }
    try {
      const response = await postJson<typeof body, { saved: number } | null>(endpoint, body, null, { loader: false, toast: false })
      if (!response.ok || response.data?.saved !== ids.length) return setError(response.error || 'Could not save the attendance policy.')
      setSaved('Saved for ' + ids.length + (ids.length === 1 ? ' employee' : ' employees') + ' from ' + monthLabel(month) + '.')
      setReload(n => n + 1)
      notifyEmployeeMasterSaved(clientId, { payrollEligibilityChanged: true, attendancePolicyChanged: true })
    } finally { setSaving(false) }
  }

  const inherited = choice.mode === 'Default'
  const filtered = rows?.filter(r => [r.name, r.code, r.category, r.location].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  return <div className="employee-divisors">
    <label className="divisor-month">Effective payroll month
      <Input type="month" value={month} disabled={saving} onChange={e => { setRows(undefined); setMonth(e.target.value); setSaved('') }} />
    </label>
    {error && <Alert type="error" showIcon message={error} action={!rows ? <Button size="small" onClick={() => setReload(n => n + 1)}>Retry</Button> : undefined} />}
    {saved && <Alert type="success" showIcon message={saved} />}
    {!rows && validMonth && !error && <Skeleton active paragraph={{ rows: 4 }} />}
    {row && <article className="salary-period" data-status="Active">
      <div className="salary-period-tags"><span><CheckCircleFilled />{row.mode === 'Default' && !row.cycleStartDay ? labels.Default : 'Employee policy'}</span>
        {row.category && <span>{row.category}</span>}{row.location && <span>{row.location}</span>}</div>
      <div className="salary-period-dates"><WorkspaceIcon icon="calendar"><CalendarOutlined /></WorkspaceIcon>{monthLabel(month)} · {labels[row.mode === 'Default' ? row.inheritedMode : row.mode]}</div>
      {row.cycleDays != null && <p>{attendanceCyclePreview(month, row.cycleStartDay ?? row.defaultStartDay ?? 0, row.cycleEndDay ?? row.defaultEndDay ?? 0).label}</p>}
      <dl><div><dt>Payroll days</dt><dd>{row.manual ?? (row.days || '—')}</dd></div>
        <div><dt>Cycle days</dt><dd>{row.cycleDays ?? '—'}</dd></div>
        <div><dt>Default days</dt><dd>{row.inheritedDays || '—'}</dd></div></dl>
      {row.manual != null && <p>Monthly Attendance overrides this month with {row.manual} days.</p>}
      <p>Extra payable days · {(row.allowPayableAbovePayrollDays ?? row.defaultAllowPayableAbovePayrollDays) ? 'On' : 'Off'}
        {row.allowPayableAbovePayrollDays == null ? ' · Default policy' : ' · Employee override'}</p>
    </article>}
    {row?.issue && <Alert type="warning" showIcon message={row.issue} />}
    {rows && canEdit && <div className="divisor-editor">
      {row && <div className="employee-cycle">
        <Checkbox disabled={saving} checked={!cycle} onChange={e => changeCycle(e.target.checked ? null : {
          startDay: row.cycleStartDay ?? row.defaultStartDay ?? 1, endDay: row.cycleEndDay ?? row.defaultEndDay ?? 31
        })}>Follow default attendance cycle</Checkbox>
        <div className="employee-cycle-days">
          <label>Start day<Select aria-label="Cycle start day" disabled={saving || !cycle} value={start} options={attendanceCycleDayOptions}
            onChange={day => changeCycle({ startDay: day, endDay: suggestedAttendanceCycleEnd(day) })} /></label>
          <label>End day<Select aria-label="Cycle end day" disabled={saving || !cycle} value={end} options={attendanceCycleEndOptions}
            onChange={day => changeCycle({ startDay: start, endDay: day })} /></label>
        </div>
        <small aria-live="polite" className={preview.days ? 'cycle-preview' : 'cycle-error'}>
          {preview.label}{preview.days > 0 && ' · ' + preview.days + ' days'}
        </small>
      </div>}
      <Checkbox disabled={saving} checked={inherited} onChange={e => change(e.target.checked ? follow : {
        mode: 'FixedDays', fixedDays: row?.fixedDays ?? row?.inheritedDays ?? null
      })}>{single ? 'Follow default payroll days' : 'Follow default policy'}</Checkbox>
      {inherited ? <small>Includes applicable category and work location rules.</small> :
        <Radio.Group value={choice.mode} disabled={saving} onChange={e => change({
          mode: e.target.value, fixedDays: e.target.value === 'FixedDays' ? row?.fixedDays ?? null : null
        })}>
          <Space direction="vertical">
            <Radio value="ActualCycle">{labels.ActualCycle}</Radio>
            <Space wrap><Radio value="FixedDays">{labels.FixedDays}</Radio>
              {choice.mode === 'FixedDays' && <InputNumber min={1} max={31} precision={0} disabled={saving} placeholder="1–31"
                aria-label="Fixed payroll days" value={choice.fixedDays} onChange={value => change({ mode: 'FixedDays', fixedDays: value })} />}</Space>
            <Radio value="ScheduledWorkingDays">{labels.ScheduledWorkingDays}</Radio>
          </Space>
        </Radio.Group>}
      {row && <div className="employee-cycle">
        <Checkbox disabled={saving} checked={payableRule ?? row.defaultAllowPayableAbovePayrollDays ?? false}
          onChange={e => { setPayableRule(e.target.checked); setSaved(''); setError('') }}>Allow Payable Days Above Payroll Days</Checkbox>
        <Space wrap><small>Default policy · {row.defaultAllowPayableAbovePayrollDays ? 'On' : 'Off'}</small>
          {payableRule != null && <Button size="small" type="link" disabled={saving}
            onClick={() => { setPayableRule(null); setSaved(''); setError('') }}>Follow default</Button>}</Space>
      </div>}
      <Button type="primary" loading={saving} disabled={!ids.length || !changed || choice.mode === 'FixedDays' && !choice.fixedDays}
        onClick={() => void save()}>{single ? 'Save policy' : 'Apply to selected (' + ids.length + ')'}</Button>
    </div>}
    {!single && rows && <>
      <Input.Search allowClear placeholder="Search code, name, category or location" value={search} onChange={e => setSearch(e.target.value)} />
      <Space wrap>
        <Button size="small" disabled={saving || !filtered?.length} onClick={() => setSelected(filtered?.map(r => r.id) ?? [])}>Select all matching ({filtered?.length})</Button>
        <Button size="small" type="text" disabled={saving || !selected.length} onClick={() => setSelected([])}>Clear selection</Button>
      </Space>
      <Table<Row> rowKey="id" size="small" dataSource={filtered} scroll={{ x: 600 }} pagination={{ pageSize: 10, showSizeChanger: false }}
        rowSelection={{ selectedRowKeys: selected, preserveSelectedRowKeys: true, onChange: keys => setSelected(keys.map(Number)),
          getCheckboxProps: r => ({ disabled: saving, 'aria-label': 'Select ' + r.code }) }}
        columns={[
          { title: 'Employee', render: (_, r) => <>{r.name}<small>{r.code}</small></> },
          { title: 'Category', dataIndex: 'category' }, { title: 'Location', dataIndex: 'location' },
          { title: 'Policy', render: (_, r) => <Tag color={r.mode === 'Default' ? 'green' : 'blue'}>{labels[r.mode]}</Tag> },
          { title: 'Extra payable days', render: (_, r) => (r.allowPayableAbovePayrollDays ?? r.defaultAllowPayableAbovePayrollDays) ? 'On' : 'Off' },
          { title: 'Payroll days', render: (_, r) => r.manual != null ? r.manual + ' (manual)' : r.days || '—' }
        ]} />
    </>}
    {!!history.length && <section><h3><WorkspaceIcon icon="history" />Policy history <span>{history.length}</span></h3>
      <div className="salary-profile-timeline">{history.map(p => <article className="salary-period" key={p.key + p.month}
        data-status={p.month > month ? 'Scheduled' : undefined}>
        <div className="salary-period-tags"><span><WorkspaceIcon icon="calendar"><CalendarOutlined /></WorkspaceIcon>From {monthLabel(p.month)}</span>
          <span>{p.label}</span></div>
      </article>)}</div>
    </section>}
  </div>
}
