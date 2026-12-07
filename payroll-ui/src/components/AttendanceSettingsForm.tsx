import { useEffect, useState } from 'react'
import { Alert, Button, Card as AntCard, Checkbox as AntCheckbox, Col, Divider, Form, Input, InputNumber, Row, Space } from 'antd'
import { getAttendanceSettings, saveAttendanceSettings } from '../services/leaveAttendanceService'
import type { AttendanceSettings } from '../types/payroll'
import { validateAttendanceRules } from '../utils/attendanceRules'
import SearchSelect, { selectOptions } from './SearchSelect'
import AttendanceConfigurationGaps from './AttendanceConfigurationGaps'
import AttendanceShiftSelect from './AttendanceShiftSelect'
import WeeklyOffPolicyVersions from './WeeklyOffPolicyVersions'

const graceFields = [
  { key: 'lateGraceMinutes', label: 'Late-coming grace' },
  { key: 'earlyGraceMinutes', label: 'Early-going grace' },
] as const
const requestLimits = [
  { key: 'monthlyMissPunchLimit', label: 'Monthly miss-punch limit' },
  { key: 'monthlyOdLimit', label: 'Monthly OD limit' },
] as const
const emptyRules = { lateGraceMinutes: null, earlyGraceMinutes: null, monthlyMissPunchLimit: null, monthlyOdLimit: null }

const initial: AttendanceSettings = { id: 0, clientId: 0, checkInTime: '09:00:00', checkOutTime: '18:00:00', workingHoursCalculation: 'First check-in and last check-out', minimumHoursForHalfDay: 4, minimumHoursForFullDay: 8, maximumHoursAllowedForFullDay: 12, allowRegularizationRequests: true, regularizationWindow: 'Anytime', pastDaysAllowed: 7, restrictRegularizationRequestsPerMonth: false, maxRegularizationRequestsPerMonth: 3 }

export default function AttendanceSettingsForm({ clientId, onSaved, embedded = false }: { clientId: number; onSaved: (message: string) => void; embedded?: boolean }) {
  const [form, setForm] = useState<AttendanceSettings>(initial), [errors, setErrors] = useState<string[]>([]), [saving, setSaving] = useState(false)
  useEffect(() => { let active = true; void getAttendanceSettings(clientId).then(data => { if (active) setForm(normalizeTimes(data)) }); return () => { active = false } }, [clientId])
  const set = <K extends keyof AttendanceSettings>(key: K, value: AttendanceSettings[K]) => { setErrors([]); setForm(current => ({ ...current, [key]: value })) }
  const validate = () => {
    const next: string[] = []
    if (!form.checkInTime || !form.checkOutTime) next.push('Check-in and check-out time are required.')
    if (form.checkOutTime === form.checkInTime) next.push('Check-in and check-out times must be different.')
    next.push(...validateAttendanceRules(form))
    setErrors(next)
    return next.length === 0
  }
  const save = async () => {
    if (!validate()) return
    setSaving(true)
    const response = await saveAttendanceSettings({ ...form, clientId })
    setSaving(false)
    if (response.ok) { setForm(normalizeTimes(response.data)); onSaved('Attendance settings saved.') } else setErrors([response.error || 'Unable to save attendance settings.'])
  }
  return <AntCard className="attendance-settings settings-panel settings-form-panel" size="small" title={embedded ? undefined : 'Attendance Management'}>
    <Form className="settings-quick-form" component={false} layout="vertical" requiredMark={false}>
      {errors.length > 0 && <Alert type="error" showIcon message={errors.join(' ')} />}
      {!embedded && <>
      <Form.Item label="Default shift" extra="An employee's assigned policy shift takes priority. Leave blank to keep existing attendance rules."><AttendanceShiftSelect defaultShift clientId={clientId} value={form.shiftId} onChange={value => set('shiftId', value)} /></Form.Item>
      {form.shiftId && <Alert type="info" showIcon message="Configured shifts provide the times, grace, break and hours thresholds. The rules below apply when no active shift is available." />}
      <Divider orientation="left">Work Shift Time</Divider>
      <Row gutter={12}>
        <Col xs={24} md={12}><Form.Item label="Check-in time" required><Input type="time" value={timeValue(form.checkInTime)} onChange={event => set('checkInTime', `${event.target.value}:00`)} /></Form.Item></Col>
        <Col xs={24} md={12}><Form.Item label="Check-out time" required><Input type="time" value={timeValue(form.checkOutTime)} onChange={event => set('checkOutTime', `${event.target.value}:00`)} /></Form.Item></Col>
      </Row>
      {form.checkOutTime < form.checkInTime && <Alert type="info" message="Overnight shift: punch out belongs to the shift's start date." />}
      </>}
      <AttendanceRuleFields form={form} set={set} embedded={embedded} />
      <Divider />
      <Row justify="end"><Space><Button type="primary" disabled={form.clientId !== clientId} loading={saving} onClick={() => void save()}>Save attendance settings</Button></Space></Row>
    </Form>
    <AttendanceRuleExtensions key={clientId} clientId={clientId} onSaved={onSaved} />
  </AntCard>
}

export function AttendanceRuleFields({ form, set, embedded }: { form: AttendanceSettings; set: <K extends keyof AttendanceSettings>(key: K, value: AttendanceSettings[K]) => void; embedded: boolean }) {
  return <>
      <Divider orientation="left">Working Hours Calculation</Divider>
      <Row gutter={12}><Col xs={24} md={14}><Form.Item label="Calculation method"><SearchSelect value={form.workingHoursCalculation} onChange={value => set('workingHoursCalculation', value as AttendanceSettings['workingHoursCalculation'])} options={selectOptions(['First check-in and last check-out', 'Every valid check-in and check-out'])} /></Form.Item></Col></Row>
      <Divider orientation="left">Workday Duration</Divider>
      <Row gutter={12}>
        <Col xs={24} md={12}><Form.Item label="Maximum hours allowed for full-day"><InputNumber step={0.25} value={form.maximumHoursAllowedForFullDay} onChange={value => set('maximumHoursAllowedForFullDay', Number(value || 0))} style={{ width: '100%' }} /></Form.Item></Col>
      </Row>
      <details open={embedded ? undefined : true} className="attendance-policy-legacy-duration">
        <summary>Legacy fallback durations</summary>
        <Row gutter={12}>
          <Col xs={24} md={12}><Form.Item label="Minimum hours for half-day"><InputNumber step={0.25} value={form.minimumHoursForHalfDay} onChange={value => set('minimumHoursForHalfDay', Number(value || 0))} style={{ width: '100%' }} /></Form.Item></Col>
          <Col xs={24} md={12}><Form.Item label="Minimum hours for full-day"><InputNumber step={0.25} value={form.minimumHoursForFullDay} onChange={value => set('minimumHoursForFullDay', Number(value || 0))} style={{ width: '100%' }} /></Form.Item></Col>
        </Row>
        {embedded && <p>The default shift derives these durations from its From and To times.</p>}
      </details>
      <Divider orientation="left">Grace minutes</Divider>
      <Row gutter={12}>
        {graceFields.map(({ key, label }) => <Col key={key} xs={24} md={12}>
          <Form.Item label={label} extra="Leave blank to use the applicable shift rule.">
            <InputNumber aria-label={label} min={0} max={1440} precision={0} value={form.rules?.[key]}
              placeholder="Use default" style={{ width: '100%' }}
              onChange={value => set('rules', { ...emptyRules, ...form.rules, [key]: value })} />
          </Form.Item>
        </Col>)}
      </Row>
      <Divider orientation="left">Regularization Settings</Divider>
      <Form.Item extra="Shows Half Day in Attendance Review for this client: 0.5 payable day and 0.5 LOP. Paid leave is adjusted through leave approval.">
        <AntCheckbox checked={form.rules?.allowManualHalfDay ?? false} onChange={event => set('rules', { ...emptyRules, ...form.rules, allowManualHalfDay: event.target.checked })}>Allow manual half-day attendance</AntCheckbox>
      </Form.Item>
      <Row gutter={12}>
        <Check label="Allow regularization requests" value={form.allowRegularizationRequests} set={value => set('allowRegularizationRequests', value)} />
        <Col xs={24} md={12}><Form.Item label="Request window"><SearchSelect disabled={!form.allowRegularizationRequests} value={form.regularizationWindow} onChange={value => set('regularizationWindow', value as AttendanceSettings['regularizationWindow'])} options={selectOptions(['Anytime', 'Limited by past days'])} /></Form.Item></Col>
        {form.regularizationWindow === 'Limited by past days' && <Col xs={24} md={12}><Form.Item label="Number of past days allowed"><InputNumber disabled={!form.allowRegularizationRequests} value={form.pastDaysAllowed} onChange={value => set('pastDaysAllowed', Number(value || 0))} style={{ width: '100%' }} /></Form.Item></Col>}
        {requestLimits.map(({ key, label }) => <Col key={key} xs={24} md={12}>
          <Form.Item label={label} extra="Leave blank for no limit on this request type. Enter 0 to disable it.">
            <InputNumber aria-label={label} min={0} max={31} precision={0} value={form.rules?.[key]}
              disabled={!form.allowRegularizationRequests} placeholder="No limit" style={{ width: '100%' }}
              onChange={value => set('rules', { ...emptyRules, ...form.rules, [key]: value })} />
          </Form.Item>
        </Col>)}
        <Check label="Set a combined monthly limit for Miss Punch and OD" value={form.restrictRegularizationRequestsPerMonth} set={value => set('restrictRegularizationRequestsPerMonth', value)} />
        {form.restrictRegularizationRequestsPerMonth && <Col xs={24} md={12}><Form.Item label="Max requests per month"><InputNumber disabled={!form.allowRegularizationRequests} value={form.maxRegularizationRequestsPerMonth} onChange={value => set('maxRegularizationRequestsPerMonth', Number(value || 0))} style={{ width: '100%' }} /></Form.Item></Col>}
      </Row>
  </>
}

export function AttendanceRuleExtensions({ clientId, onSaved }: { clientId: number; onSaved: (message: string) => void }) {
  return <>
    <WeeklyOffPolicyVersions clientId={clientId} onSaved={onSaved} />
    <AttendanceConfigurationGaps clientId={clientId} />
  </>
}

function Check({ label, value, set }: { label: string; value: boolean; set: (value: boolean) => void }) {
  return <Col xs={24} md={12}><Form.Item><AntCheckbox checked={value} onChange={event => set(event.target.checked)}>{label}</AntCheckbox></Form.Item></Col>
}

function timeValue(value: string) { return value?.slice(0, 5) || '' }
function normalizeTimes(settings: AttendanceSettings) {
  return { ...initial, ...settings, checkInTime: settings.checkInTime?.slice(0, 8) || initial.checkInTime, checkOutTime: settings.checkOutTime?.slice(0, 8) || initial.checkOutTime }
}
