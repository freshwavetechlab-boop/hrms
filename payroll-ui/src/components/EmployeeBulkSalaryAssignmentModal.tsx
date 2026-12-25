import { useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Input, Modal, Select, Space, Table } from 'antd'
import type { Employee, Structure, WorkLocation } from '../types/payroll'
import type { EmployeeTestPayslip, SalaryTemplateCtcImpact, SalaryTemplateCtcImpactRow, SalaryTemplateRevisionApproval } from '../services/settingsService'
import { emptyEmployeeLocationScope, employeeLocationSelection } from '../utils/employeeLocationScope'
import { employeeSalaryTemplates } from '../utils/employeeSalaryTemplate'
import { salaryTemplateClientIds } from '../utils/salaryTemplateContext'
import EmployeeLocationScopePicker from './EmployeeLocationScopePicker'
import SalaryTemplateRevisionBadge from './SalaryTemplateRevisionBadge'

export type SalaryAssignmentRequest = { employeeIds: number[]; templateId: string; removeTestPayroll: boolean }
export type SalaryAssignmentReview = {
  ready: number
  alreadyAssigned: number
  blocked: { id: number; employee: string; reason: string }[]
  testPayslips?: (EmployeeTestPayslip & { employee: string })[]
  apply: () => Promise<void>
}
type Props = {
  initialTemplateId?: string
  afterTemplateSave?: boolean
  clientId: number; clientName: string; employees: Employee[]; locations: WorkLocation[]; templates: Structure[]; loading: boolean; filtered: boolean
  canRemoveTestPayroll: boolean
  onCancel: () => void; onAssign: (request: SalaryAssignmentRequest) => Promise<SalaryAssignmentReview | undefined>
  ctcImpact?: {
    effectiveMonth?: string | null
    onReview: (effectiveMonth: string) => Promise<SalaryTemplateCtcImpact>
    onApply: (revision: SalaryTemplateRevisionApproval) => Promise<void>
    onSaveWithoutRevision?: () => Promise<void>
  }
}

const impactCurrency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
const impactAmount = (amount: number | null) => amount == null ? 'Unavailable' : impactCurrency.format(amount)
const impactColumns = [
  { title: 'Employee', key: 'employee', width: 185, render: (_: unknown, row: SalaryTemplateCtcImpactRow) => <>{row.employeeName}<br /><small>{row.employeeCode}</small></> },
  { title: 'Old monthly CTC', key: 'oldCtc', width: 120, render: (_: unknown, row: SalaryTemplateCtcImpactRow) => impactAmount(row.oldCtc) },
  { title: 'New monthly CTC', key: 'newCtc', width: 120, render: (_: unknown, row: SalaryTemplateCtcImpactRow) => impactCurrency.format(row.newCtc) },
  { title: 'Difference', key: 'difference', width: 110, render: (_: unknown, row: SalaryTemplateCtcImpactRow) => {
    if (row.oldCtc == null) return '—'
    const difference = Math.round((row.newCtc - row.oldCtc) * 100) / 100
    return `${difference > 0 ? '+' : ''}${impactCurrency.format(difference)}`
  } },
  { title: 'Monthly net pay', key: 'netPay', width: 160, render: (_: unknown, row: SalaryTemplateCtcImpactRow) => `${impactAmount(row.oldNet)} → ${impactCurrency.format(row.newNet)}` },
]

export default function EmployeeBulkSalaryAssignmentModal({ clientId, clientName, employees, locations, templates, loading, filtered, canRemoveTestPayroll, onCancel, onAssign, initialTemplateId, afterTemplateSave = false, ctcImpact }: Props) {
  const [templateId, setTemplateId] = useState<string | undefined>(initialTemplateId)
  const [scope, setScope] = useState(emptyEmployeeLocationScope)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reviewState, setReview] = useState<{ key: string; result: SalaryAssignmentReview }>()
  const [effectiveMonth, setEffectiveMonth] = useState(() => ctcImpact?.effectiveMonth
    || new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 7))
  const [impactReview, setImpactReview] = useState<SalaryTemplateCtcImpact>()
  const impactTotals = useMemo(() => impactReview?.rows.reduce((totals, row) => ({
    old: totals.old == null || row.oldCtc == null ? null : totals.old + row.oldCtc,
    revised: totals.revised + row.newCtc,
  }), { old: 0 as number | null, revised: 0 }), [impactReview])
  const [removeTestPayroll, setRemoveTestPayroll] = useState(false)
  const submitting = useRef(false)
  const templateOptions = useMemo(() => {
    const available = employeeSalaryTemplates(templates, clientId)
    const names = new Map<string, number>()
    for (const template of available) {
      const name = template.name.trim().toLowerCase()
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    return available.map(template => ({
      value: String(template.id),
      label: (names.get(template.name.trim().toLowerCase()) ?? 0) > 1 ? `${template.name} (#${template.id})` : template.name,
    }))
  }, [templates, clientId])
  const eligibleEmployees = useMemo(() => employees.filter(employee => employee.clientId === clientId && employee.isActive), [employees, clientId])
  const { matchingEmployees, selectedEmployees } = useMemo(() => employeeLocationSelection(clientId, eligibleEmployees, locations, scope), [clientId, eligibleEmployees, locations, scope])
  const selected = selectedEmployees.map(employee => employee.id)
  const template = templateOptions.find(option => option.value === templateId) ?? (templateOptions.length === 1 ? templateOptions[0] : undefined)
  const selectedTemplate = templates.find(row => String(row.id) === template?.value)
  const owners = salaryTemplateClientIds(selectedTemplate?.clientId)
  const ownedTemplate = owners.length === 1 && owners[0] === clientId ? selectedTemplate : undefined
  const reviewKey = JSON.stringify([clientId, template?.value, canRemoveTestPayroll && removeTestPayroll, [...selected].sort((a, b) => a - b)])
  const review = reviewState?.key === reviewKey ? reviewState.result : undefined
  const removals = review?.testPayslips ?? []
  const paid = removals.filter(row => row.paid).length
  const canAssign = !loading && !!template && selected.length > 0 && (!review || review.ready > 0)
  const canReviewImpact = !!template && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(effectiveMonth)
  const submit = async () => {
    if (submitting.current || !template || !(ctcImpact ? canReviewImpact : canAssign)) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      if (ctcImpact) {
        if (impactReview) await ctcImpact.onApply({ effectiveMonth, reviewToken: impactReview.reviewToken })
        else setImpactReview(await ctcImpact.onReview(effectiveMonth))
      } else if (review) await review.apply()
      else {
        const result = await onAssign({ employeeIds: selected, templateId: template.value, removeTestPayroll: canRemoveTestPayroll && removeTestPayroll })
        setReview(result ? { key: reviewKey, result } : undefined)
      }
    } catch (failure) {
      setReview(undefined)
      setImpactReview(undefined)
      setError(failure instanceof Error ? failure.message : ctcImpact ? 'Unable to review this CTC revision.' : 'Could not assign this salary template.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  const saveWithoutRevision = async () => {
    if (submitting.current || !ctcImpact?.onSaveWithoutRevision) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      await ctcImpact.onSaveWithoutRevision()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to save the salary template.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  const actionLabel = ctcImpact
    ? impactReview ? impactReview.rows.length ? `Apply to all (${impactReview.rows.length})` : 'Save template' : 'Review CTC impact'
    : review ? removals.length ? `Assign and delete ${removals.length} test results` : `Assign eligible (${review.ready})`
      : removeTestPayroll ? 'Review assignment and deletion' : `${afterTemplateSave ? 'Apply template' : 'Assign template'} (${selected.length})`
  return <Modal open title={`${ctcImpact ? 'Review salary template revision' : afterTemplateSave ? 'Apply this salary template to employees' : 'Assign salary template'} · ${clientName}`} width={ctcImpact ? 800 : 580} onCancel={onCancel}
    closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<Space wrap>
      <Button onClick={ctcImpact?.onSaveWithoutRevision ? () => void saveWithoutRevision() : onCancel}
        disabled={busy}>{ctcImpact?.onSaveWithoutRevision ? 'Skip and save' : afterTemplateSave || ctcImpact ? 'Skip' : 'Cancel'}</Button>
      {review && <Button onClick={() => { setReview(undefined); setError('') }} disabled={busy}>Edit selection</Button>}
      <Button type="primary" danger={!!review && removals.length > 0} loading={busy} disabled={!(ctcImpact ? canReviewImpact : canAssign)}
        onClick={() => void submit()}>{actionLabel}</Button>
    </Space>}>
    {ctcImpact ? <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <strong>{template?.label}</strong>
      <div><label htmlFor="ctc-impact-month">Effective payroll month</label>
        <Input id="ctc-impact-month" type="month" value={effectiveMonth} disabled={busy}
          onChange={event => { setEffectiveMonth(event.target.value); setImpactReview(undefined); setError('') }} />
        <small>The revision applies to new calculations from this month and replaces this template's previous revisions. Existing payroll runs keep their saved results.</small>
      </div>
      <section aria-label="CTC impact">
        <strong>CTC impact</strong>
        {impactReview ? impactReview.rows.length ? <>
          <p role="status">{impactReview.rows.length} active employees on this template will receive the revision.</p>
          {impactTotals && <p>Total monthly CTC <strong>{impactAmount(impactTotals.old)} → {impactCurrency.format(impactTotals.revised)}</strong></p>}
          {impactTotals?.old === null && <Alert type="warning" showIcon message="The previous template could not be calculated. The revised amounts are available for review." />}
          <Table size="small" columns={impactColumns} dataSource={impactReview.rows} rowKey="employeeId"
            pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }} scroll={{ x: 695, y: 280 }} />
        </> : <Alert type="info" showIcon message="No active employees are assigned to this template." />
          : <p>Review the full-month CTC and net pay for employees assigned to this template.</p>}
      </section>
      {error && <Alert showIcon type="error" message={error} />}
    </Space> : <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <div><label htmlFor="bulk-assignment-template">Salary template</label>
        <Select id="bulk-assignment-template" aria-label="Salary template to assign" showSearch optionFilterProp="label"
          style={{ width: '100%' }} value={template?.value} onChange={value => { setTemplateId(value); setReview(undefined) }} placeholder="Choose salary template"
          options={templateOptions} loading={loading} disabled={afterTemplateSave || loading || busy || !!review}
          notFoundContent="No active salary template for this client" />
      </div>
      {ownedTemplate && <SalaryTemplateRevisionBadge key={ownedTemplate.id} clientId={clientId} templateId={ownedTemplate.id}
        disabled={loading || busy || !!review} />}
      <EmployeeLocationScopePicker clientId={clientId} employees={eligibleEmployees} locations={locations} scope={scope}
        onChange={next => { setScope(next); setReview(undefined); setError('') }} disabled={loading || busy || !!review} />
      {filtered && <small>Employee Master filters also apply.</small>}
      {!loading && (!templateOptions.length || !matchingEmployees.length) && <Alert showIcon type="info" message={!matchingEmployees.length
        ? 'No active employees match this selection.' : 'Create an active salary template for this client to assign it.'} />}
      {canRemoveTestPayroll && <Checkbox checked={removeTestPayroll} disabled={loading || busy || !!review} onChange={e => { setRemoveTestPayroll(e.target.checked); setReview(undefined) }}>
        Remove old test payroll (including paid)
      </Checkbox>}
      {removeTestPayroll && !review && <small>Review saved regular payroll across all months for the selected employees. This includes draft, pending approval, approved and paid results, including results from the selected template.</small>}
      {!!removals.length && <Alert type="warning" showIcon message={`${paid} paid and ${removals.length - paid} unpaid test payroll results will be deleted`}
        description={<>
          {removals.some(row => row.runStatus === 'Pending Approval') && <p>Any employees remaining in an affected approval-pending run will need fresh approval.</p>}
          <details><summary>Review employees, months and runs</summary>
            <ul style={{ maxHeight: 160, overflowY: 'auto', paddingInlineStart: 18 }}>
              {removals.map(row => <li key={row.runId + ':' + row.employee}>{row.employee} · {row.payPeriod} · Run #{row.runId} · {row.paid ? 'Paid' : row.runStatus || 'Unpaid'}{row.legacy ? ' · No template recorded on payslip' : ''}</li>)}
            </ul>
          </details>
        </>} />}
      {error && <Alert showIcon type="error" message={error} />}
      {review && <div role="status" data-testid="salary-assignment-exceptions">
        <Alert showIcon type={review.blocked.length ? 'warning' : 'success'} message={`${template?.label} · ${review.ready} ready${review.alreadyAssigned ? ` · ${review.alreadyAssigned} already assigned` : ''} · ${review.blocked.length} blocked`}
          description={review.blocked.length > 0 && <ul style={{ margin: 0, paddingInlineStart: 18, maxHeight: 190, overflowY: 'auto' }}>
            {review.blocked.map(row => <li key={row.id}><strong>{row.employee}</strong> — {row.reason}</li>)}
          </ul>} />
      </div>}
    </Space>}
  </Modal>
}
