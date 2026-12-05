import { ClockCircleOutlined } from '@ant-design/icons'
import { Alert, Button, Form, Modal, Radio, Select, Space, Spin, Tag } from 'antd'
import { useEffect, useId, useState } from 'react'
import { clientChoice, clientSelectProps } from './ClientOption'
import { getAttendanceGroupsResult } from '../services/leaveAttendanceService'
import { getClientsResult } from '../services/payrollService'
import { attendanceSchedulePolicyKey, fetchAttendancePayrollSchedule, saveAttendancePayrollSchedule, type AttendancePayrollSchedule } from '../services/attendancePayrollScheduleService'
import type { AttendanceGroup, Client } from '../types/payroll'
import './AttendancePayrollScheduleEditor.css'

type Props = {
  open: boolean
  clientId?: number
  policyBatchId?: string
  onClose: () => void
  onSaved?: (schedule: AttendancePayrollSchedule) => void
}

type Policy = { key: string; name: string; endDay: number }
type ClientDetails = { clientId: number; policies: Policy[]; schedule: AttendancePayrollSchedule | null; name: string }

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  .map((label, index) => ({ label, value: index + 1 }))
const allMonths = months.map(month => month.value)
const pad = (value: number) => String(value).padStart(2, '0')
const clockOptions = (length: number) => Array.from({ length }, (_, index) => ({ label: pad(index), value: pad(index) }))
const hours = clockOptions(24)
const minutes = clockOptions(60)
const timeZone = 'Asia/Kolkata'
const previewDate = new Intl.DateTimeFormat('en-IN', { timeZone, day: '2-digit', month: 'short', year: 'numeric' })
const previewTime = new Intl.DateTimeFormat('en-IN', { timeZone, dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' })

function schedulePolicies(groups: AttendanceGroup[], clientId: number) {
  const policies = new Map<string, Policy>()
  for (const group of groups) {
    if (!group.isActive || group.clientId !== clientId) continue
    const key = attendanceSchedulePolicyKey(group)
    const current = policies.get(key)
    if (current) {
      current.endDay = Math.max(current.endDay, group.attendanceCycleEndDay)
      continue
    }
    const scopeSuffix = ` - ${group.workLocationName} - ${group.department} - ${group.designation}`
    const name = group.name.endsWith(scopeSuffix) ? group.name.slice(0, -scopeSuffix.length) : group.name
    policies.set(key, { key, name, endDay: group.attendanceCycleEndDay })
  }
  return [...policies.values()].sort((left, right) => left.name.localeCompare(right.name))
}

function nextCycleEnd(endDay: number, selectedMonths: number[], time: string) {
  if (selectedMonths.length === 0 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return undefined
  const now = new Date()
  const currentYear = Number(new Intl.DateTimeFormat('en-IN', { timeZone, year: 'numeric' }).format(now))
  for (const year of [currentYear, currentYear + 1]) {
    for (const month of selectedMonths.toSorted((a, b) => a - b)) {
      const day = Math.min(endDay, new Date(Date.UTC(year, month, 0)).getUTCDate())
      const candidate = new Date(`${year}-${pad(month)}-${pad(day)}T${time}:00+05:30`)
      if (candidate > now) return previewDate.format(candidate)
    }
  }
}

export default function AttendancePayrollScheduleEditor(props: Props) {
  return props.open ? <ScheduleDialog key={`${props.clientId ?? 0}/${props.policyBatchId ?? ''}`} {...props} /> : null
}

function ScheduleDialog({ clientId, policyBatchId, onClose, onSaved }: Props) {
  const formId = useId()
  const [selectedClientId, setSelectedClientId] = useState(clientId ?? 0)
  const [clients, setClients] = useState<Client[]>([])
  const [clientLoading, setClientLoading] = useState(!clientId)
  const [clientError, setClientError] = useState('')
  const [directoryVersion, setDirectoryVersion] = useState(0)
  const [details, setDetails] = useState<ClientDetails | null>(null)
  const [loadFailure, setLoadFailure] = useState<{ clientId: number; error: string } | null>(null)
  const [loadVersion, setLoadVersion] = useState(0)
  const [scope, setScope] = useState<'all' | 'selected'>('all')
  const [policyKeys, setPolicyKeys] = useState<string[]>([])
  const [selectedMonths, setSelectedMonths] = useState(allMonths)
  const [time, setTime] = useState('09:00')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    if (clientId) return
    let live = true
    void getClientsResult(true, false, { loader: false }).then(result => {
      if (!live) return
      setClientLoading(false)
      if (!result.ok) {
        setClientError(result.error || 'Could not load clients.')
        return
      }
      const activeClients = result.data.filter(client => client.isActive)
      setClients(activeClients)
      if (activeClients.length === 1) setSelectedClientId(activeClients[0].id)
    })
    return () => { live = false }
  }, [clientId, directoryVersion])

  useEffect(() => {
    if (!selectedClientId) return
    const controller = new AbortController()
    void Promise.all([
      fetchAttendancePayrollSchedule(selectedClientId, controller.signal),
      getAttendanceGroupsResult(selectedClientId)
    ]).then(([scheduleResult, policyResult]) => {
      if (controller.signal.aborted) return
      if (!scheduleResult.ok || !policyResult.ok) {
        setLoadFailure({ clientId: selectedClientId, error: scheduleResult.error || policyResult.error || 'Could not load the payroll schedule.' })
        return
      }
      const schedule = scheduleResult.data
      const groups = policyResult.data.filter(group => group.clientId === selectedClientId)
      const policies = schedulePolicies(groups, selectedClientId)
      const preferredKeys = policyBatchId && policies.some(policy => policy.key === policyBatchId) ? [policyBatchId] : []
      const savedKeys = schedule?.policyBatchIds ?? preferredKeys
      setScope(savedKeys.length ? 'selected' : 'all')
      setPolicyKeys(savedKeys)
      setSelectedMonths(schedule?.months ?? allMonths)
      setTime(schedule?.time ?? '09:00')
      setDetails({ clientId: selectedClientId, policies, schedule, name: groups[0]?.clientName || '' })
    })
    return () => controller.abort()
  }, [selectedClientId, policyBatchId, loadVersion])

  const editorDetails = details?.clientId === selectedClientId ? details : null
  const loadError = loadFailure?.clientId === selectedClientId ? loadFailure.error : ''
  const policies = editorDetails?.policies ?? []
  const scheduledPolicies = scope === 'all' ? policies : policies.filter(policy => policyKeys.includes(policy.key))
  const stalePolicies = scope === 'selected' && policyKeys.some(key => !policies.some(policy => policy.key === key))
  const policyOptions = policies.map(policy => ({ value: policy.key, label: policy.name }))
  const focusedPolicy = policies.find(policy => policy.key === policyBatchId)
  const focusedRunDate = focusedPolicy && nextCycleEnd(focusedPolicy.endDay, selectedMonths, time)
  const endDays = [...new Set(scheduledPolicies.map(policy => policy.endDay))].sort((left, right) => left - right)
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
  const canSave = Boolean(editorDetails && scheduledPolicies.length && selectedMonths.length && !stalePolicies && validTime)
  const [hour, minute] = time.split(':')
  const savedSchedule = editorDetails?.schedule
  const nextRunAt = savedSchedule?.nextRunAt ? new Date(savedSchedule.nextRunAt) : undefined

  const save = async () => {
    if (!canSave || saving) return
    setSaveError('')
    setSaving(true)
    const result = await saveAttendancePayrollSchedule({
      clientId: selectedClientId,
      policyBatchIds: scope === 'selected' ? policyKeys : [],
      months: selectedMonths.toSorted((a, b) => a - b),
      time,
    })
    setSaving(false)
    if (!result.ok || !result.data || result.data.clientId !== selectedClientId || result.data.isActive !== (savedSchedule?.isActive ?? false)) {
      setSaveError(result.error || 'Could not confirm the saved schedule. Reload the schedule before retrying.')
      return
    }
    onSaved?.(result.data)
    onClose()
  }

  const chooseClient = (id: number) => {
    setDetails(null)
    setLoadFailure(null)
    setSaveError('')
    setSelectedClientId(id)
  }

  const retrySchedule = () => {
    setLoadFailure(null)
    setLoadVersion(previous => previous + 1)
  }

  const retryClients = () => {
    setClientError('')
    setClientLoading(true)
    setDirectoryVersion(previous => previous + 1)
  }

  return <Modal className="attendance-payroll-schedule-modal" width={610} open closable={!saving} keyboard={!saving} maskClosable={!saving}
    title={<Space><ClockCircleOutlined /><span>{savedSchedule ? 'Edit payroll schedule' : 'Payroll schedule'}</span></Space>}
    onCancel={onClose} onOk={() => void save()} okText={savedSchedule?.isActive ? 'Save schedule' : 'Save as inactive'}
    confirmLoading={saving} okButtonProps={{ disabled: !canSave }} cancelButtonProps={{ disabled: saving }}>
    <Form component="div" layout="vertical" requiredMark={false} disabled={saving} className="attendance-payroll-schedule-form">
      <Form.Item label="Client" htmlFor={`${formId}-client`}>
        {clientId ? <div className="attendance-payroll-schedule-value">{editorDetails?.name || `Client #${clientId}`}</div> :
          <Select id={`${formId}-client`} aria-label="Client" value={selectedClientId || undefined} placeholder="Select a client" loading={clientLoading}
            {...clientSelectProps(clients.map(clientChoice))} onChange={chooseClient} />}
      </Form.Item>
      {clientError && <Alert type="error" showIcon message={clientError} action={<Button size="small" onClick={retryClients}>Retry</Button>} />}
      {loadError && <Alert type="error" showIcon message={loadError} action={<Button size="small" onClick={retrySchedule}>Retry</Button>} />}
      {!clientLoading && !clientError && !clientId && !clients.length && <Alert type="info" showIcon message="No active clients are available." />}
      {!!selectedClientId && !loadError && !editorDetails && <div className="attendance-payroll-schedule-loading"><Spin size="small" /> Loading attendance policies and schedule</div>}
      {editorDetails && <>
        <div className="attendance-payroll-schedule-status">
          <span>Schedule status</span>
          <Tag color={savedSchedule?.isActive ? 'green' : undefined}>{savedSchedule?.isActive ? 'Active' : 'Inactive'}</Tag>
          {savedSchedule?.isActive && nextRunAt && !Number.isNaN(nextRunAt.getTime()) && <small>Next run {previewTime.format(nextRunAt)} IST</small>}
          {!savedSchedule?.isActive && <small>Enable the saved schedule from Scheduled Jobs when ready.</small>}
        </div>
        {focusedPolicy && <div className="attendance-payroll-schedule-value">
          <strong>{focusedPolicy.name}</strong>{' · '}
          {scheduledPolicies.includes(focusedPolicy)
            ? focusedRunDate ? `${focusedRunDate} · ${time} IST` : 'Select a month and run time'
            : 'Outside the selected policy scope'}
        </div>}
        {policies.length > 0 ? <>
          <Form.Item label="Attendance policies">
            <Radio.Group value={scope} onChange={event => setScope(event.target.value === 'all' ? 'all' : 'selected')} aria-label="Attendance policy scope">
              <Space wrap><Radio value="all">All active policies</Radio><Radio value="selected">Selected policies</Radio></Space>
            </Radio.Group>
            {scope === 'selected' && <Select aria-label="Selected attendance policies" mode="multiple" options={policyOptions} value={policyKeys} onChange={setPolicyKeys}
              placeholder="Select attendance policies" maxTagCount="responsive" allowClear optionFilterProp="label" />}
            {stalePolicies && <Alert type="warning" showIcon message="A selected policy is no longer active. Update your policy selection." />}
          </Form.Item>
          <Form.Item label="Payroll months" htmlFor={`${formId}-months`}>
            <Select id={`${formId}-months`} aria-label="Payroll months" mode="multiple" options={months} value={selectedMonths} onChange={setSelectedMonths}
              placeholder="Select months" maxTagCount="responsive" optionFilterProp="label" allowClear />
            <div className="attendance-payroll-schedule-months">
              <span>{selectedMonths.length === 12 ? 'All months selected' : `${selectedMonths.length} of 12 months selected`}</span>
              {selectedMonths.length !== 12 && <Button size="small" type="link" onClick={() => setSelectedMonths(allMonths)}>Select all months</Button>}
            </div>
          </Form.Item>
          <Form.Item label="Run time (IST)">
            <Space className="attendance-payroll-schedule-time" split={<span aria-hidden>:</span>} wrap>
              <Select aria-label="Run hour" value={hour} options={hours} onChange={value => setTime(`${value}:${minute}`)} />
              <Select aria-label="Run minute" value={minute} options={minutes} onChange={value => setTime(`${hour}:${value}`)} />
            </Space>
          </Form.Item>
          {endDays.length > 0 && <section className="attendance-payroll-schedule-preview" aria-label="Cycle-end preview">
            <div><strong>Run date follows each policy’s cycle end</strong><small>{scheduledPolicies.length} {scheduledPolicies.length === 1 ? 'policy' : 'policies'} in scope</small></div>
            <ul>{endDays.map(endDay => {
              const nextEnd = nextCycleEnd(endDay, selectedMonths, time)
              return <li key={endDay}><span>{endDay === 31 ? 'Last day of month' : `Day ${endDay} of month`}</span>
                {nextEnd && <strong>{nextEnd} · {time} IST</strong>}</li>
            })}</ul>
          </section>}
        </> : <Alert type="info" showIcon message="This client has no active attendance policies." />}
      </>}
      {saveError && <Alert type="error" showIcon message={saveError} />}
    </Form>
  </Modal>
}
