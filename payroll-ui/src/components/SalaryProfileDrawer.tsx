import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Drawer, Empty, Input, Skeleton, Switch } from 'antd'
import { CalendarOutlined, CheckCircleFilled, CheckOutlined, ClockCircleOutlined, CloseOutlined, EditOutlined, HistoryOutlined, PlusOutlined, WalletOutlined } from '@ant-design/icons'
import { getEmployeeInfotypesResult, saveBirthdayAllowance, saveEmployeeDeduction, saveEmployeePfCapping, saveEmployeeProRata, saveSalaryProfileTds } from '../services/settingsService'
import { simulateBasicPay, type SimulationResult } from '../services/payrollCalculationService'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { canChangeEmployeePf, EmployeePfCapping, isPfDeduction, readEmployeeDeductions, readEmployeePfApplicability } from './EmployeePfApplicability'
import { safeJsonObject } from '../shared/json'
import { EmployeeProRata } from './EmployeeProRata'
import { employeeProration, withProRataChange } from '../utils/employeeProRata'
import type { Component, Employee, EmployeeInfotypeRecord, EmployeeProRataChange, Structure } from '../types/payroll'
import { employeeSalaryUnitAmount, resolveEmployeeCtc } from '../utils/employeeCtc'
import { calendarDaysForSimulation } from '../utils/employeePresentSimulation'
import { employeeSalaryInputFields } from '../utils/employeeSalaryImport'
import { currentSalaryTemplateId } from '../utils/employeeSalaryTemplate'
import { isBirthdayAllowance, templatePfCapping, supportsProRata } from '../utils/salaryTemplateInput'
import { scopeSalaryTemplates } from '../utils/salaryTemplateContext'
import './SalaryProfileDrawer.css'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { useWindowsMode } from '../theme/workspaceMode'
import { EmployeeProfileHeader } from './EmployeeProfileHeader'

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const day = (value: string) => date.format(new Date(value.slice(0, 10) + 'T00:00:00Z'))

type CardProps = {
  row: EmployeeInfotypeRecord; employee: Employee; templates: Structure[]; components: Component[]
  canPreview: boolean; canManage: boolean
}

export function profileBreakdown({ row, employee, templates, components }: Omit<CardProps, 'canPreview' | 'canManage'>) {
  const data = safeJsonObject<Record<string, unknown>>(row.dataJson, {})
  const savedId = String(data.SalaryStructureId ?? data.salaryStructureId ?? '').split(':')[0].trim()
  const active = row.status === 'Active'
  const id = active && (!savedId || savedId === '0') ? currentSalaryTemplateId(employee) : savedId
  const template = templates.find(item => String(item.id) === id)
  const name = String(data.SalaryTemplateName ?? data.salaryTemplateName ?? '').trim() || template?.name
    || (id && id !== '0' ? `Template #${id}` : 'No saved template')
  const saved = data.AnnualCtc ?? data.annualCtc
  const annual = saved != null && saved !== '' ? Number(saved) : NaN
  const monthly = Number(resolveEmployeeCtc(String(annual), '').monthly || annual / 12)
  const raw = data.SalaryComponents ?? data.salaryComponents ?? (active ? employee.salaryComponents : null)
  const amounts = typeof raw === 'string' ? safeJsonObject(raw, {}) : raw
  const byId = new Map(components.map(c => [String(c.id), c]))
  const byCode = new Map(components.map(c => [c.code.toUpperCase(), c]))
  const values = new Map<string, number>()
  const ids = new Set(template?.lines.map(line => String(line.componentId)))
  for (const [key, value] of Object.entries(amounts && typeof amounts === 'object' ? amounts : {})) {
    if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) continue
    const componentId = String((byId.get(key) ?? byCode.get(key.toUpperCase()))?.id ?? key)
    if (componentId === key || !values.has(componentId)) values.set(componentId, Number(value))
    ids.add(componentId)
  }
  const inputs: Record<string, number> = {}
  const editableTds = new Set<string>()
  for (const field of template ? employeeSalaryInputFields(template, components) : []) {
    const key = field.code.split(':')[1]
    const component = byId.get(key)
    if (active && row.actionType !== 'Closed Excel Salary' && component?.category === 'Deduction'
      && (component.statutoryType?.toUpperCase() === 'TDS' || component.code.toUpperCase() === 'TDS')
      && (template?.lines.find(line => String(line.componentId) === key)?.calculationType || component.calculationType) !== 'Daily Rate')
      editableTds.add(key)
    if (values.has(key)) inputs[key] = values.get(key)!
  }
  const items = [...ids].map(key => ({ key, component: byId.get(key), amount: values.get(key) }))
  const hasPf = template?.lines.some(line => {
    const component = byId.get(String(line.componentId))
    return component?.active && (component.statutoryType === 'PF Employee' || component.statutoryType === 'PF Employer')
  })
  const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
  const payPeriod = active ? month : (row.status === 'Scheduled' ? row.effectiveFrom : row.effectiveTo || row.effectiveFrom).slice(0, 7)
  return { template, active, name, annual, monthly, items, inputs, hasPf, payPeriod, editableTds }
}

function ProfileCard(props: CardProps & { onTdsSaved: () => void }) {
  const { row, employee, templates, components, canPreview, canManage } = props
  const profile = useMemo(() => profileBreakdown({ row, employee, templates, components }), [row, employee, templates, components])
  const { template, active, name, annual, monthly, items, inputs, hasPf } = profile
  const [fromMonth, setFromMonth] = useState(profile.payPeriod)
  const payPeriod = active && calendarDaysForSimulation(fromMonth) ? fromMonth : profile.payPeriod
  const [savedRates, setSavedRates] = useState<{ employee: Employee; changes: EmployeeProRataChange[] }>()
  const changes = savedRates?.employee === employee ? savedRates.changes : undefined
  const rates = employeeProration(employee.personalJson, payPeriod, changes)
  const byComponent = new Map(template?.lines.map(line => [String(line.componentId), line]))
  const hasProRata = items.some(({ key, component }) => component && supportsProRata(component, byComponent.get(key)))
  const [expanded, setExpanded] = useState(active)
  const [saving, setSaving] = useState<{ key: string; enabled: boolean | null }>()
  const [confirmed, setConfirmed] = useState<{ employee: Employee; choices: Record<string, boolean> }>()
  // Keep a confirmed change visible until the employee roster refresh arrives.
  const choices = confirmed?.employee === employee ? confirmed.choices : undefined
  const selections = readEmployeeDeductions(employee.personalJson)
  const birthdayIncluded = safeJsonObject<{ birthdayAllowanceIncluded?: boolean }>(employee.personalJson, {}).birthdayAllowanceIncluded !== false
  const included = (key: string) => (saving?.key === key ? saving.enabled : choices?.[key])
    ?? (key === 'birthday' ? birthdayIncluded : key === 'PF' ? readEmployeePfApplicability(employee.personalJson).saved : selections[key] ?? true)
  const [saveError, setSaveError] = useState('')
  const [edit, setEdit] = useState<{ key: string; text: string; expected: number | null; error?: string }>()
  const saveTds = async () => {
    if (!edit || saving || !canManage || !template || !profile.editableTds.has(edit.key) || !included(edit.key)) return
    const normalized = employeeSalaryUnitAmount(edit.text, 1)
    if (!normalized) {
      setEdit({ ...edit, error: 'Enter an amount from 0 to 1,00,00,00,000 with up to four decimal places.' })
      return
    }
    const amount = Number(normalized)
    if (amount === edit.expected) { setEdit(undefined); return }
    setSaving({ key: 'tds:' + edit.key, enabled: null })
    setSaveError('')
    const failure = 'Could not save TDS. Reopen the profile to check the current amount.'
    try {
      const result = await saveSalaryProfileTds(employee.id, {
        clientId: employee.clientId, profileId: row.id, templateId: String(template.id),
        componentId: edit.key, expectedAmount: edit.expected, amount,
      })
      if (!result.ok || result.data?.id !== employee.id) {
        setEdit({ ...edit, error: result.error || failure })
        return
      }
      setEdit(undefined)
      props.onTdsSaved()
    } catch { setEdit({ ...edit, error: failure }) }
    finally { setSaving(undefined) }
  }
  const [preview, setPreview] = useState<{ profile: typeof profile; payPeriod: string; choices?: Record<string, boolean>; result?: SimulationResult; error?: string }>()
  const showPreview = canPreview && template?.active && Number.isFinite(annual) && row.actionType !== 'Closed Excel Salary'
  useEffect(() => {
    if (!expanded || !showPreview || !template) return
    const controller = new AbortController()
    void simulateBasicPay({
      clientId: employee.clientId, employeeId: employee.id, template, components, annualCtc: annual,
      payPeriod, payrollDays: calendarDaysForSimulation(payPeriod)!, payableDays: null, singleProfile: true,
      skillCategory: employee.personalDetails?.skillCategory, designation: employee.designation, employmentType: employee.personalDetails?.employmentType, amountOverrides: inputs,
      workLocationId: employee.workLocationId || undefined,
    }, controller.signal).then(response => {
      if (controller.signal.aborted) return
      const result = response.data
      if (response.ok && result?.complete) setPreview({ profile, payPeriod, choices, result })
      else setPreview({ profile, payPeriod, choices, error: response.error || result?.issues.find(issue => issue.severity === 'Error')?.message || 'Preview unavailable.' })
    }).catch(() => { if (!controller.signal.aborted) setPreview({ profile, payPeriod, choices, error: 'Preview unavailable.' }) })
    return () => controller.abort()
  }, [expanded, showPreview, profile, template, employee, components, annual, payPeriod, inputs, changes, choices])
  const current = preview?.profile === profile && preview.payPeriod === payPeriod && preview.choices === choices ? preview : undefined
  const lines = new Map(current?.result?.lines.map(line => [line.componentId || line.code, line]))
  const displayed = items.map(item => ({ ...item, line: lines.get(item.key) }))
  // Dated templates and statutory outputs may include rows outside the current designer.
  for (const [key, line] of lines) {
    if (!displayed.some(item => item.key === key || !line.componentId && item.component?.code === line.code))
      displayed.push({ key, line, component: undefined, amount: undefined })
  }
  const optionalPf = canChangeEmployeePf(current?.result?.inputs)
  const saveSelection = async (key: string, enabled: boolean | null, change?: EmployeeProRataChange) => {
    if (!canManage || saving || !active || (key === 'PF' && !optionalPf)) return
    setSaving({ key, enabled })
    setSaveError('')
    const failure = change ? 'Employee pro rata could not be saved.' : key === 'cap' ? 'PF capping could not be saved.' : key === 'birthday' ? 'Birthday allowance could not be saved.' : 'Deduction could not be saved.'
    try {
      const response = change ? await saveEmployeeProRata(employee.id, employee.clientId, change) : key === 'cap'
        ? await saveEmployeePfCapping(employee.id, employee.clientId, enabled)
        : key === 'birthday' ? await saveBirthdayAllowance(employee.id, employee.clientId, enabled === true)
        : await saveEmployeeDeduction(employee.id, employee.clientId, key, enabled === true)
      if (!response.ok || response.data?.id !== employee.id) { setSaveError(response.error || failure); return }
      if (change) setSavedRates({ employee, changes: withProRataChange(changes, change) })
      else if (key !== 'cap' && enabled !== null) {
        setConfirmed({ employee, choices: { ...choices, [key]: enabled } })
      }
      // Invalidate the roster, attendance preview and open employee simulations.
      notifyEmployeeMasterSaved(employee.clientId, { pfApplicabilityChanged: !change && key !== 'birthday', earningProrationChanged: !!change, birthdayAllowanceChanged: key === 'birthday', payrollEligibilityChanged: !!change || key === 'birthday' })
    } catch { setSaveError(failure) }
    finally { setSaving(undefined) }
  }
  return <article className="salary-period" data-status={row.status}>
    <div className="salary-period-tags">
      <span>{active ? <CheckCircleFilled /> : row.status === 'Scheduled' ? <ClockCircleOutlined /> : <HistoryOutlined />}{row.status}</span>
      <span>{name}</span>
    </div>
    <div className="salary-period-dates"><WorkspaceIcon icon="calendar"><CalendarOutlined /></WorkspaceIcon>
      {row.effectiveTo ? `${day(row.effectiveFrom)} – ${day(row.effectiveTo)}` : `From ${day(row.effectiveFrom)}`}
    </div>
    <dl>
      <div><dt>Monthly CTC</dt><dd>{Number.isFinite(monthly) ? currency.format(monthly) : '—'}</dd></div>
      <div><dt>Annual CTC</dt><dd>{Number.isFinite(annual) ? currency.format(annual) : '—'}</dd></div>
    </dl>
    {row.changeReason && <p>{row.changeReason}</p>}
    {active && hasPf && template && <EmployeePfCapping personalJson={employee.personalJson}
      templateCap={templatePfCapping(template, components)}
      disabled={!canManage || !!saving || !included('PF')}
      onChange={change => { if (change) void saveSelection('cap', change.enabled) }} />}
    {saveError && <Alert type="error" message={saveError} />}
    {displayed.length ? <details className="salary-profile-breakdown" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Salary components <span>{displayed.length}</span></summary>
      <div className="salary-profile-lines">
        {active && hasProRata && <label className="proration-month">Pro rata from
          <input type="month" value={fromMonth} disabled={!!saving || !canManage} onChange={event => setFromMonth(event.target.value)} />
          {canManage && <span>Changes save immediately</span>}
        </label>}
        <div className="salary-profile-caption">{current?.result ? `Monthly preview · ${payPeriod}` : showPreview && !current ? 'Calculating…' : 'Saved amounts'}</div>
        {current?.error && <div className="salary-profile-notice">{current.error}</div>}
        {displayed.map(({ key, component, amount, line }) => {
          const birthday = isBirthdayAllowance(component, byComponent.get(key))
          const category = birthday ? 'Earning' : line?.category || component?.category
          const selection = active && birthday && byComponent.has(key) && row.actionType !== 'Closed Excel Salary'
            ? 'birthday' : active && category === 'Deduction'
            ? component && isPfDeduction(component) ? 'PF' : line?.componentId || (component ? key : line?.code === 'PT' ? 'PT' : undefined)
            : undefined
          const checked = !selection || included(selection)
          const pfLocked = selection === 'PF' && !optionalPf
          const restoring = selection && showPreview && (saving?.key === selection ? saving.enabled : choices?.[selection] && !current)
          const value = !checked ? 0 : restoring ? undefined : line?.dailyRate ?? line?.monthly ?? amount
          const tds = canManage && profile.editableTds.has(key)
          const editing = tds && edit?.key === key
          return <div className="salary-profile-line" key={key}>
            <div><strong>{component?.name || line?.name || key}</strong>
              <small>{component?.code || line?.code}{category && <span data-category={category}>{category}</span>}</small>
              {active && component && <EmployeeProRata component={component} line={byComponent.get(key)} month={fromMonth}
                override={rates[key]} disabled={!canManage || !!saving} loading={saving?.key === 'rate:' + key}
                onChange={change => void saveSelection('rate:' + key, change.enabled, change)} />}
            </div>
            {selection && <span className="salary-profile-inclusion">Include
              <Switch size="small" className="salary-profile-include" aria-label={`Include ${component?.name || line?.name || key}`}
              title={pfLocked ? 'PF can be changed only when the monthly PF wage exceeds the ceiling.' : birthday ? 'Include birthday allowance in the birthday month' : checked ? 'Exclude deduction' : 'Include deduction'}
              checkedChildren="ON" unCheckedChildren="OFF" checked={checked} loading={saving?.key === selection}
              disabled={!canManage || !!saving || pfLocked || editing} onChange={next => void saveSelection(selection, next)} />
            </span>}
            <b>{value != null ? currency.format(value) : '—'}{(line?.dailyRate != null || component?.calculationType === 'Daily Rate') && ' / day'}
              {tds && !editing && <Button type="text" size="small" icon={<EditOutlined />} aria-label="Edit monthly TDS"
                title={checked ? 'Edit monthly TDS' : 'Include TDS to edit the amount'} disabled={!checked || !!saving || !!edit}
                onClick={() => setEdit({ key, text: String(amount ?? value ?? ''), expected: amount ?? null })} />}
            </b>
            {editing && edit && <section className="salary-profile-tds">
              <label>Monthly TDS
                <Input autoFocus prefix="₹" inputMode="decimal" aria-label="Monthly TDS amount" value={edit.text}
                  status={edit.error ? 'error' : undefined} disabled={!!saving}
                  onChange={event => setEdit({ ...edit, text: event.target.value, error: undefined })}
                  onPressEnter={() => void saveTds()}
                  onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setEdit(undefined) } }} />
              </label>
              <Button type="primary" aria-label="Save monthly TDS" title="Save monthly TDS" icon={<CheckOutlined />}
                loading={saving?.key === 'tds:' + key} disabled={!!saving} onClick={() => void saveTds()} />
              <Button aria-label="Cancel TDS edit" title="Cancel" icon={<CloseOutlined />} disabled={!!saving} onClick={() => setEdit(undefined)} />
              <span>{row.actionType === 'Salary Profile' ? 'Applies to this salary period in Basic Pay.' : 'Repeats monthly in Basic Pay until changed.'}</span>
              {edit.error && <span role="alert">{edit.error}</span>}
            </section>}
          </div>
        })}
      </div>
    </details> : <p>No saved salary components.</p>}
  </article>
}

export default function SalaryProfileDrawer({ employee, templates, components, canPreview, renderNew, onClose }: {
  employee: Employee; templates: Structure[]; components: Component[]; canPreview: boolean; onClose: () => void
  renderNew?: (history: EmployeeInfotypeRecord[], onBack: () => void, onSaved: () => void) => ReactNode
}) {
  const { id, clientId } = employee
  const windows = useWindowsMode()
  const [rows, setRows] = useState<EmployeeInfotypeRecord[]>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    void getEmployeeInfotypesResult(id, false, { signal: abort.signal, loader: false, toast: false }).then(result => {
      if (abort.signal.aborted) return
      if (!result.ok) { setError(result.error || 'Salary profiles could not be loaded.'); return }
      // The Basic Pay API resolves which dated record owns the current salary.
      setRows(result.data.filter(row => row.employeeId === id && row.clientId === clientId && row.infotypeCode === '0008'
        && row.actionType !== 'Salary Template Revision' && row.effectiveFrom
        && (!row.effectiveTo || row.effectiveTo.slice(0, 10) >= row.effectiveFrom.slice(0, 10)))
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.id - a.id))
    })
    return () => abort.abort()
  }, [id, clientId, retry])

  const scoped = useMemo(() => scopeSalaryTemplates(templates, clientId), [templates, clientId])
  const current = rows?.filter(row => row.status === 'Active')
  const upcoming = rows?.filter(row => row.status === 'Scheduled').reverse()
  const history = rows?.filter(row => row.status !== 'Active' && row.status !== 'Scheduled')
  const card = (row: EmployeeInfotypeRecord) => <ProfileCard key={row.id} row={row} employee={employee}
    onTdsSaved={() => {
      setRetry(n => n + 1)
      notifyEmployeeMasterSaved(clientId, { payrollEligibilityChanged: true })
    }}
    templates={scoped} components={components} canManage={!!renderNew} canPreview={canPreview} />
  const saved = () => {
    setCreating(false)
    setRows(undefined)
    setRetry(n => n + 1)
    notifyEmployeeMasterSaved(clientId, { payrollEligibilityChanged: true, salaryTemplateRevisionChanged: true })
  }

  return <Drawer open placement="right" width="min(540px, 100vw)" className={`salary-profile-drawer${windows ? ' employee-profile-windows' : ''}`} onClose={onClose}
    extra={renderNew && !creating && <Button type="primary" icon={<WorkspaceIcon icon="profilePlus"><PlusOutlined /></WorkspaceIcon>} disabled={!rows || !scoped.some(t => t.active)}
      onClick={() => setCreating(true)}>Add salary profile</Button>}
    title={<span className="salary-profile-title"><WorkspaceIcon icon="salaryWallet"><WalletOutlined /></WorkspaceIcon>Salary Profile</span>}>
    <EmployeeProfileHeader employee={employee} />
    {error ? <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => { setError(''); setRetry(n => n + 1) }}>Retry</Button>} />
      : !rows ? <Skeleton active paragraph={{ rows: 5 }} />
      : creating && renderNew ? renderNew(rows, () => setCreating(false), saved)
      : !rows.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No salary profiles saved." />
      : <>
        {current?.length ? current.map(card) : <p>No active salary profile.</p>}
        {!!upcoming?.length && <section><h3><WorkspaceIcon icon="calendarCheck" />Scheduled <span>{upcoming.length}</span></h3>{upcoming.map(card)}</section>}
        {!!history?.length && <section><h3><WorkspaceIcon icon="history" />Salary history <span>{history.length}</span></h3>
          <div className="salary-profile-timeline">{history.map(card)}</div>
        </section>}
      </>}
  </Drawer>
}
