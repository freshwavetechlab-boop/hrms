import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Input, Modal, Space, Spin } from 'antd'
import { DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons'
import SearchSelect from './SearchSelect'
import { fillWorkLocationState, getDropdownsResult } from '../services/settingsService'
import { getMonthlySplit, previewMonthlySplit, saveMonthlySplit, type SplitContext, type SplitRequest } from '../services/monthlyLocationSplitService'
import type { MonthlySplitLine } from './MonthlySplitSummary'
import type { EmployeeMonthlyAttendance } from '../types/payroll'
import './MonthlyLocationSplitModal.css'

type Props = {
  clientId: number; employee: EmployeeMonthlyAttendance; payrollDays: number; allowBeforeJoiningDate: boolean
  canSetState?: boolean; onCancel: () => void; onSaved: (days: number | null) => Promise<void>
}
type Entry = { workLocationId: number; days: string; pendingState?: string }
const emptyEntry = (workLocationId = 0): Entry => ({ workLocationId, days: '' })
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
const rate = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 })

export default function MonthlyLocationSplitModal({ clientId, employee, payrollDays, allowBeforeJoiningDate, canSetState, onCancel, onSaved }: Props) {
  const { employeeId, month, workLocationId } = employee
  const [context, setContext] = useState<SplitContext>()
  const [entries, setEntries] = useState<Entry[]>([])
  const [preview, setPreview] = useState<{ request: SplitRequest; lines?: MonthlySplitLine[]; error?: string }>()
  const [saving, setSaving] = useState(false)
  const [savingState, setSavingState] = useState(0)
  const [states, setStates] = useState<string[]>([])
  const busy = saving || !!savingState
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void getMonthlySplit(clientId, employeeId, month, controller.signal).then(result => {
      if (controller.signal.aborted) return
      const data = result.data
      if (!result.ok || !data) { setError(result.error || 'Could not load this employee’s locations.'); return }
      setContext(data)
      const assigned = data.locations.find(location => location.id === workLocationId)
      setEntries(data.rows.length
        ? data.rows.map(row => ({ workLocationId: row.workLocationId, days: String(row.payableDays) }))
        : [emptyEntry(assigned?.id), emptyEntry()])
    })
    return () => controller.abort()
  }, [clientId, employeeId, month, workLocationId])

  const missingState = !!context && entries.some(row => context.locations.some(site => site.id === row.workLocationId && !site.state?.trim()))
  useEffect(() => {
    if (!canSetState || !missingState) return
    let active = true
    void getDropdownsResult().then(result => {
      if (!active) return
      if (!result.ok) { setError(result.error || 'Could not load the state list.'); return }
      setStates(result.data.filter(item => item.isActive && item.type === 'State' && (!item.clientId || item.clientId === clientId)).map(item => item.value))
    })
    return () => { active = false }
  }, [canSetState, missingState, clientId])
  const stateOptions = useMemo(() => Array.from(new Set([...states, ...context?.locations.map(site => site.state) ?? []]
    .map(value => value?.trim()).filter(Boolean))).sort().map(value => ({ label: value, value })), [states, context])

  const saveState = async ({ workLocationId: id, pendingState }: Entry) => {
    if (!canSetState || busy || !pendingState || !context?.locations.some(site => site.id === id && !site.state?.trim())) return
    setSavingState(id); setError('')
    try {
      const result = await fillWorkLocationState(clientId, id, pendingState)
      if (!result.ok || result.data?.id !== id || !result.data.state) {
        setError(result.error || 'Could not confirm the work location state.'); return
      }
      setContext({ ...context, locations: context.locations.map(site => site.id === id ? { ...site, state: result.data.state } : site) })
    } finally { setSavingState(0) }
  }

  const { total, issue, request } = useMemo(() => {
    const rows = entries.map(row => ({ workLocationId: row.workLocationId, payableDays: Number(row.days) }))
    const total = Math.round(rows.reduce((sum, row) => sum + row.payableDays, 0) * 100) / 100
    const issue = !context || clearing ? ''
      : context.locations.length < 2 ? 'At least two active work locations are required.'
      : rows.some(row => row.workLocationId && !context.locations.some(location => location.id === row.workLocationId)) ? 'Replace the inactive location.'
      : rows.some((row, i) => row.workLocationId && rows.findIndex(x => x.workLocationId === row.workLocationId) !== i) ? 'Choose a different location on each row.'
      : rows.some((row, i) => entries[i].days && (!Number.isFinite(row.payableDays) || row.payableDays <= 0 || Math.abs(row.payableDays * 100 - Math.round(row.payableDays * 100)) > 0.000001)) ? 'Enter positive days with up to two decimals.'
      : total > payrollDays ? `Total payable days cannot exceed ${payrollDays}.` : ''
    const request = context && !missingState && !issue && !clearing && rows.length >= 2 && rows.every(row => row.workLocationId && row.payableDays > 0)
      ? { clientId, employeeId, month, payrollDays, allowBeforeJoiningDate, version: context.version, rows } : null
    return { total, issue, request }
  }, [clientId, employeeId, month, payrollDays, allowBeforeJoiningDate, context, entries, clearing, missingState])

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      const result = await previewMonthlySplit(request, controller.signal)
      if (controller.signal.aborted) return
      const lines = result.data?.monthlySplit
      const confirmed = result.ok && lines?.length === request.rows.length && request.rows.every(row =>
        lines.some(line => line.workLocationId === row.workLocationId && line.payableDays === row.payableDays))
      setPreview(confirmed ? { request, lines } : { request, error: result.error || 'Could not confirm the location calculation.' })
    }, 300)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [request])

  const current = preview?.request === request ? preview : undefined
  const change = (next: Entry[]) => { setEntries(next); setError('') }
  const submit = async () => {
    if (!context || busy) return
    const payload = clearing
      ? { clientId, employeeId, month, payrollDays, allowBeforeJoiningDate, version: context.version, rows: [] }
      : current?.lines && current.request
    if (!payload) return
    setSaving(true); setError('')
    try {
      const result = await saveMonthlySplit(payload)
      if (!result.ok || !result.data?.saved) { setError(result.error || 'The split could not be saved.'); return }
      await onSaved(clearing ? null : total)
    } finally { setSaving(false) }
  }
  const message = error || issue || current?.error
  return <Modal open centered title="Split location" width={1080} className="monthly-split-modal"
    onCancel={onCancel} closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={<div className="monthly-split-actions">
      {!!context?.rows.length && !clearing && <Button danger type="text" disabled={busy} onClick={() => { setClearing(true); setError('') }}>Clear split</Button>}
      <Space>
        <Button disabled={busy} onClick={() => { if (clearing) { setClearing(false); setError('') } else onCancel() }}>{clearing ? 'Back' : 'Cancel'}</Button>
        <Button type="primary" icon={<SaveOutlined />} danger={clearing} loading={saving} disabled={!clearing && !current?.lines}
          onClick={() => void submit()}>{clearing ? 'Confirm clear' : 'Save split'}</Button>
      </Space>
    </div>}>
    <div className="monthly-split-info">
      <strong>{employee.employeeName} · {employee.employeeCode}</strong>
      <span>{month} · {payrollDays} payroll days</span>
    </div>
    {!context && !error && <Spin />}
    {clearing ? <Alert type="warning" showIcon message="Clear this month’s location split?"
      description="Present and payable days will stay the same. Payroll will use the employee’s regular location rules." />
      : context && <>
        <div className="monthly-split-rows">
          {entries.map((entry, index) => {
            const site = context.locations.find(location => location.id === entry.workLocationId)
            const line = current?.lines?.find(item => item.workLocationId === entry.workLocationId)
            const update = (patch: Partial<Entry>) => change(entries.map((item, i) => i === index ? { ...item, ...patch } : item))
            return <div className="monthly-split-row" key={index}>
              <div><span>Work location</span>
                <SearchSelect value={entry.workLocationId} ariaLabel={`Work location ${index + 1}`} placeholder="Choose location"
                  options={context.locations.filter(location => location.id === entry.workLocationId || !entries.some(row => row.workLocationId === location.id))
                    .map(location => ({ value: location.id, label: [location.name, location.state].filter(Boolean).join(' · ') }))}
                  disabled={busy} onChange={value => update({ workLocationId: Number(value), pendingState: undefined })} />
              </div>
              <div><span>State</span>
                {!site || site.state?.trim() ? <div className="monthly-split-state">{site?.state?.trim() || '—'}</div>
                  : canSetState ? <div className="monthly-split-set-state">
                    <SearchSelect ariaLabel={`State for ${site.name}`} placeholder="Set state" options={stateOptions}
                      value={entry.pendingState} disabled={busy} onChange={pendingState => update({ pendingState })} />
                    <Button type="primary" icon={<SaveOutlined />} aria-label={`Save state for ${site.name}`} title="Save state to Work Locations"
                      loading={savingState === site.id} disabled={busy || !entry.pendingState} onClick={() => void saveState(entry)} />
                  </div> : <div className="monthly-split-state">State missing</div>}
              </div>
              <div><span>Payable days</span>
                <Input type="number" min={0.01} max={payrollDays} step={0.01} placeholder="Days" aria-label={`Payable days ${index + 1}`}
                  value={entry.days} disabled={busy} onChange={event => update({ days: event.target.value })} />
              </div>
              <div className="monthly-split-metrics">
                <div><span>Hardship rate</span>{line?.hardshipRate == null ? '—' : `${rate.format(line.hardshipRate)}%`}</div>
                <div><span>Hardship</span>{line ? money.format(line.hardshipAmount) : '—'}</div>
                <div><span>PT</span>{line ? money.format(line.pt) : '—'}</div>
                <div><span>Employee LWF</span>{line ? money.format(line.employeeLwf) : '—'}</div>
                <div><span>Employer LWF</span>{line ? money.format(line.employerLwf) : '—'}</div>
              </div>
              {entries.length > 2 && <Button type="text" danger aria-label={`Remove location ${index + 1}`} icon={<DeleteOutlined />}
                disabled={busy} onClick={() => change(entries.filter((_, i) => i !== index))} />}
            </div>
          })}
        </div>
        {missingState && <Alert type="warning" showIcon message={canSetState
          ? 'Select and save each missing state. This updates Work Locations for everyone at that location.'
          : 'Ask a Work Locations administrator to set the missing state before saving this split.'} />}
        <div className="monthly-split-info">
          <Button type="link" icon={<PlusOutlined />} disabled={busy || entries.length >= context.locations.length}
            onClick={() => change([...entries, emptyEntry()])}>Add location</Button>
          <span role="status">{request && !current ? 'Calculating…' : `Total · ${total} of ${payrollDays} days`}</span>
        </div>
        <div>Saving replaces this month’s Present ({employee.presentDays ?? '—'}) and Payable ({employee.payableDays}) with the total above.</div>
      </>}
    {message && <Alert showIcon type="error" message={message} />}
  </Modal>
}
