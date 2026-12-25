import { clientChoice, clientSelectProps } from './ClientOption'
import { useEffect, useState } from 'react'
import { Alert, Button, Collapse, Modal, Select, Spin, Tag } from 'antd'
import type { Client, Component, Structure } from '../types/payroll'
import type { DefaultAttendancePolicy } from './AttendancePolicySettings'
import { getJsonResult } from '../services/apiClient'
import type { LocationSalaryBinding } from '../types/locationSalaryRules'
import { simulateSalary, usePayrollCatalogue, type SimulationResult, type SourceSalaryScenario } from '../services/payrollCalculationService'
import EmployeePayrollSimulation from './EmployeePayrollSimulation'
import SalarySimulationWorksheet from './SalarySimulationWorksheet'
import { simulationUsesCtc } from '../utils/salarySimulationWorksheet'
import { calendarDaysForSimulation, pfBeforeChangeInput, simulationPfPayableSplit } from '../utils/employeePresentSimulation'
import { usesEmployeeCategoryFormula, usesEmployeeDesignationFormula, usesEmployeeTypeFormula } from '../utils/employeeSkillFormula'
import { roundPayroll } from '../utils/payrollFormula'
import SalarySimulationPayslipPreview from './SalarySimulationPayslipPreview'
import type { SimulationPayslipDesign } from '../utils/simulationConfiguredPayslip'
import LocationSimulationControls, { HardshipPostingSelect, LocationSimulationBreakdown, useLocationSimulationContext } from './LocationSimulationControls'
import { managedLocationSimulation, prepareLocationSimulation, type LocationSimulationRow } from '../utils/locationSimulation'
import './PayrollSimulation.css'
import './SalaryFormControls.css'

export type PayrollSimulationProps = { template: Structure; components: Component[]; clients: Client[]; fixedClientId?: number; clientEmployeeCounts?: Record<number, number>; sourceScenario?: SourceSalaryScenario; preferEmployeeSalary?: boolean; payslipDesign?: SimulationPayslipDesign; initialMonth?: string; locationBindings?: LocationSalaryBinding[]; onClose: () => void }
export default function PayrollSimulation(props: PayrollSimulationProps) {
  const [employeeMode, setEmployeeMode] = useState(!!props.preferEmployeeSalary && !props.sourceScenario)
  return employeeMode && !props.sourceScenario
    ? <EmployeePayrollSimulation {...props} onTemplateMode={() => setEmployeeMode(false)} />
    : <TemplatePayrollSimulation {...props} onEmployeeMode={props.sourceScenario ? undefined : () => setEmployeeMode(true)} />
}
function SimulationEmployeeSelect({ clientId, value, onChange, policyCategories = [], label }: { clientId?: number; value?: string; onChange: (value: string) => void; policyCategories?: string[]; label: 'Employee category' | 'Designation' | 'Employee Type' }) {
  const catalogue = usePayrollCatalogue([], !!clientId, undefined, undefined, { clientId })
  const options = [...new Set([...policyCategories, ...catalogue.values.filter(row => row.source === label).map(row => row.meaning)])]
    .map(name => ({ value: name, label: name }))

  return <label className="simulation-field">{label}<Select aria-label={`Simulation ${label.toLowerCase()}`} allowClear showSearch optionFilterProp="label" placeholder={`Select ${label.toLowerCase()}`} value={value} onChange={next => onChange(next || '')} options={options} loading={catalogue.loading} />
    {catalogue.error && <Button size="small" onClick={catalogue.reload}>Retry</Button>}</label>
}

const convertedCtc = (value: string, factor: number) => {
  const number = value.trim() ? Number(value) : NaN
  return Number.isFinite(number) && number >= 0 && Number.isFinite(number * factor) ? String(roundPayroll(number * factor)) : ''
}
function TemplatePayrollSimulation({ template, components, clients, fixedClientId, sourceScenario, payslipDesign, locationBindings, initialMonth: requestedMonth, onClose, onEmployeeMode }: PayrollSimulationProps & { onEmployeeMode?: () => void }) {
  const ids = String(template.clientId || '').split(/[;,|]/).map(value => Number(value.split(':')[0])).filter(value => value > 0)
  const [clientId, setClientId] = useState<number | undefined>(fixedClientId || (ids.length === 1 ? ids[0] : undefined))
  const [initialMonth] = useState(() => {
    const sourcePeriod = sourceScenario && (sourceScenario.payPeriod || template.excelSource?.payPeriod)
    if (sourcePeriod) return sourcePeriod
    if (requestedMonth) return requestedMonth
    const date = new Date()
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
  })
  const [month, setMonth] = useState(initialMonth)
  const [attendancePolicy, setAttendancePolicy] = useState<DefaultAttendancePolicy | null>(null)
  useEffect(() => {
    if (!clientId || sourceScenario) return
    const controller = new AbortController()
    void getJsonResult<DefaultAttendancePolicy | null>(`/api/leave-attendance/attendance-policy/default?clientId=${clientId}&forPayroll=true`,
      null, { cache: 'no-store', loader: false, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && result.ok) setAttendancePolicy(result.data)
    })
    return () => controller.abort()
  }, [clientId, sourceScenario])
  const divisorPolicy = attendancePolicy?.clientId === clientId
    ? [...(attendancePolicy?.salaryDivisorPolicies ?? [])].reverse().find(policy => policy.effectiveMonth <= month) : undefined
  const categoryRules = divisorPolicy?.categoryRules ?? []
  const [locationRows, setLocationRows] = useState<LocationSimulationRow[] | undefined>()
  const [postingSite, setPostingSite] = useState<number>()
  const templateIds = new Set(template.lines.map(line => String(line.componentId)))
  const usesHardship = components.some(c => templateIds.has(String(c.id)) && c.code.toUpperCase() === 'HARDSHIP_RATE')
  const templateHasPt = components.some(c => templateIds.has(String(c.id)) && c.category === 'Deduction'
    && (['PT', 'PT_LWF_WC'].includes(c.code.toUpperCase()) || c.statutoryType === 'Professional Tax'))
  const locationContext = useLocationSimulationContext(sourceScenario && !usesHardship ? undefined : clientId, template.id ? String(template.id) : undefined, sourceScenario ? [] : locationBindings, [...templateIds])
  const initialEdits = (): Record<string, string> => {
    const annualCtc = sourceScenario ? String(sourceScenario.annualCtc) : template.annualCtc.trim()
    return { ANNUAL_CTC: annualCtc, MONTHLY_CTC: convertedCtc(annualCtc, 1 / 12), SCENARIO_EMPLOYEE_CODE: 'EMPLOYEE-001',
    ...Object.fromEntries(Object.entries(sourceScenario?.amountOverrides ?? {}).map(([id, value]) => [`COMPONENT:${id}`, String(value)])) }
  }
  const [edits, setEdits] = useState<Record<string, string>>(() => initialEdits()), [rules, setRules] = useState<Record<string, string>>({})
  const editInput = (field: string, value: string) => {
    if (field === 'ANNUAL_CTC' || field === 'MONTHLY_CTC') {
      const amount = value.replaceAll(',', '')
      setEdits(current => ({ ...current, [field]: amount,
        ...(field === 'ANNUAL_CTC' ? { MONTHLY_CTC: convertedCtc(amount, 1 / 12) } : { ANNUAL_CTC: convertedCtc(amount, 12) }) }))
      return
    }
    setEdits(current => ({ ...current, [field]: value }))
  }
  const changeMonth = (period: string) => {
    setMonth(period)
    setLocationRows(undefined)
    setEdits(current => ({ ...current, PAYROLL_DAYS: '', [pfBeforeChangeInput]: '' }))
  }
  const [retry, setRetry] = useState(0), [loading, setLoading] = useState(false)
  const [state, setState] = useState<{ key: string; scope: string; ruleRevision?: number; result: SimulationResult | null; error: string }>({ key: '', scope: '', result: null, error: '' })
  const calendarDays = calendarDaysForSimulation(month)
  const monthScenario = month === initialMonth ? sourceScenario : undefined
  const savedDays = monthScenario?.payrollDays ?? (template.excelSource?.payPeriod === month ? template.excelSource.payrollDays : undefined)
  const scope = `${clientId}:${month}`
  const previousResult = state.scope === scope && state.ruleRevision === locationContext.revision ? state.result : null
  const managed = !sourceScenario && (locationContext.enabled || managedLocationSimulation(previousResult))
  const hardshipPostingRequired = !managed && usesHardship && !!locationContext.hardshipRates?.some(rate => rate.effectiveFrom.slice(0, 7) <= month)
  const choosePosting = !managed && (hardshipPostingRequired || categoryRules.some(rule => rule.workLocationId != null))
  const hasSavedDays = (sourceScenario || !divisorPolicy) && savedDays !== undefined && Number.isInteger(savedDays) && savedDays >= 1 && savedDays <= 31
  const policyDays = previousResult?.inputs.find(input => input.name === 'PAYROLL_DAYS'
    && (input.source === 'Effective attendance cycle' || input.source === 'Calendar month'))?.value
  const defaultDays = hasSavedDays ? savedDays : policyDays ?? calendarDays
  const enteredDivisor = edits.PAYROLL_DAYS?.trim()
  const days = enteredDivisor ? Number(enteredDivisor) : defaultDays
  const usePolicyDivisor = !enteredDivisor && !hasSavedDays && !sourceScenario && !managed
  const resolvingPolicyDays = usePolicyDivisor && policyDays == null
  const presentText = edits.PRESENT_DAYS ?? String(monthScenario?.presentDays ?? days ?? '')
  const attendanceEdits: Record<string, string> = { ...edits, PRESENT_DAYS: presentText, PAYABLE_DAYS: edits.PAYABLE_DAYS ?? String(monthScenario?.payableDays ?? presentText) }
  const numeric = (key: string) => attendanceEdits[key]?.trim() ? Number(attendanceEdits[key]) : null
  const payable = numeric('PAYABLE_DAYS'), present = numeric('PRESENT_DAYS') ?? payable, annual = numeric('ANNUAL_CTC'), monthlyCtc = numeric('MONTHLY_CTC')
  const overrides = Object.fromEntries(Object.entries(edits).filter(([key, value]) => key.startsWith('COMPONENT:') && value.trim() !== '' && !locationContext.locationComponentIds.includes(key.slice(10))).map(([key, value]) => [key.slice(10), Number(value)]))
  const locationPrepared = prepareLocationSimulation(locationRows, days, divisorPolicy?.allowPayableAbovePayrollDays)
  const effectivePresent = managed ? locationPrepared.presentDays : present, effectivePayable = managed ? locationPrepared.payableDays : payable
  const pfSplit = simulationPfPayableSplit(previousResult?.pfPreviewSplit, effectivePayable, edits[pfBeforeChangeInput])
  const invalidPfSplit = pfSplit?.valid === false
  const requestedDays = usePolicyDivisor ? null : days
  const requestedPresent = resolvingPolicyDays && !edits.PRESENT_DAYS?.trim() ? null : effectivePresent
  const requestedPayable = resolvingPolicyDays && !edits.PAYABLE_DAYS?.trim() && !edits.PRESENT_DAYS?.trim() ? null : effectivePayable
  const validationDays = resolvingPolicyDays ? 31 : days
  const workLocationId = choosePosting ? locationContext.locations.find(site => site.id === postingSite)?.id : locationRows?.length === 1 ? locationRows[0].workLocationId || undefined : undefined
  const valid = !!clientId && calendarDays !== null && days !== null && effectivePayable !== null && Number.isInteger(days) && days >= 1 && days <= 31
    && [effectivePresent, effectivePayable, annual, monthlyCtc, ...Object.values(overrides)].every(value => value === null || Number.isFinite(value) && value >= 0)
    && (annual === null || annual <= 1000000000)
    && validationDays !== null && effectivePresent !== null && effectivePresent <= (divisorPolicy && !enteredDivisor && !managed ? 31 : validationDays) && effectivePayable <= (sourceScenario?.reviewedExtraDutyUnits || divisorPolicy?.allowPayableAbovePayrollDays ? 999.99 : validationDays)
    && (!!sourceScenario && !usesHardship || !locationContext.loading && !locationContext.error)
    && (!hardshipPostingRequired || !!workLocationId)
    && (!managed || locationPrepared.valid && !locationContext.loading && !locationContext.error)
  const draft = { ...template, lines: template.lines.map(line => Object.hasOwn(rules, String(line.componentId)) ? { ...line, value: '', calculationType: 'Formula', formula: rules[String(line.componentId)] } : line) }
  const snapshot = sourceScenario ? { ...sourceScenario.snapshot, lines: sourceScenario.snapshot.lines.map(line => Object.hasOwn(rules, line.componentId) ? { ...line, value: '', calculationType: 'Formula', formula: rules[line.componentId] } : line) } : undefined
  const usesCategory = categoryRules.length > 0 || usesEmployeeCategoryFormula(draft, components) || locationContext.usesSkillCategory
  const skillCategory = usesCategory ? edits.SKILL_CATEGORY || undefined : undefined
  const usesDesignation = usesEmployeeDesignationFormula(draft, components) || locationContext.usesDesignation
  const designation = usesDesignation ? edits.DESIGNATION || undefined : undefined
  const usesType = usesEmployeeTypeFormula(draft, components) || locationContext.usesEmployeeType
  const employmentType = usesType ? edits.EMPLOYEE_TYPE || undefined : undefined
  const ptStates = [...new Set(locationContext.locations.map(location => location.state?.trim()).filter(Boolean))].sort()
  const showPtInputs = !sourceScenario && !templateHasPt && ptStates.length > 0
  const ptState = showPtInputs ? edits.PT_STATE || (ptStates.length === 1 ? ptStates[0] : '') : ''
  const ptGender = showPtInputs ? edits.PT_GENDER : ''
  const professionalTax = ptState && ptGender ? { state: ptState, gender: ptGender } : undefined
  const key = JSON.stringify({ clientId, month, skillCategory, designation, employmentType, payrollDays: requestedDays, presentDays: requestedPresent, payableDays: requestedPayable, edits, draft, components, snapshot, retry, locationRows, workLocationId, locationBindings, locationRulesRevision: locationContext.revision, managed, professionalTax })
  const responseCurrent = state.key === key, current = responseCurrent && !state.error, result = state.scope === scope ? state.result : null
  useEffect(() => {
    if (!valid || !clientId || invalidPfSplit) { setLoading(false); return }
    let active = true
    setLoading(true)
    const timer = window.setTimeout(() => {
      void simulateSalary({ mode: 'Template', clientId, template: draft, components, skillCategory, designation, employmentType, professionalTax,
        ...(snapshot ? { snapshot, reviewedExtraDutyUnits: sourceScenario?.reviewedExtraDutyUnits } : {}), payPeriod: month,
        payrollDays: requestedDays, presentDays: requestedPresent, payableDays: requestedPayable, pfPayableDaysBeforeChange: pfSplit?.before, annualCtc: annual, amountOverrides: overrides,
        workLocationId, ...(managed && locationPrepared.valid ? { locationInputs: locationPrepared.inputs } : {}), ...(!sourceScenario && locationBindings ? { locationBindings } : {}) }).then(response => {
        if (!active) return
        setLoading(false)
        setState(previous => ({ key, scope, ruleRevision: locationContext.revision, result: response.ok && response.data ? response.data : previous.scope === scope ? previous.result : null, error: response.ok && response.data ? '' : response.error || 'Simulation returned no result.' }))
      })
    }, 400)
    return () => { active = false; window.clearTimeout(timer) }
    // The exact serialized snapshot is the request identity; stale responses are discarded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, valid, pfSplit?.before, invalidPfSplit])
  const changeRule = (componentId: string, formula: string) => { setRules(current => ({ ...current, [componentId]: formula.trim().replace(/^=/, '') })); setEdits(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== `COMPONENT:${componentId}`))) }
  const previewLines = template.lines.map(line => {
    const component = components.find(item => String(item.id) === String(line.componentId))
    const method = line.calculationType?.trim() || component?.calculationType || ''
    const expression = [line.formula, line.value, component?.formula, component?.value].find(value => value?.trim())?.trim() || ''
    const base = line.baseComponent?.trim() || component?.baseComponent?.trim() || (/^(?:Residual \/ Balancing|Balancing Amount)$/i.test(method) ? 'MONTHLY_CTC' : '')
    return `${expression} ${base} ${/^Percentage of CTC$/i.test(method) ? 'CTC' : ''}`
  }).join(' ')
  const usesCtc = simulationUsesCtc(result) || /\b(?:CTC|MONTHLY_CTC|ANNUAL_CTC)\b/i.test(previewLines)
  const worksheetResult: SimulationResult = { ...(result ?? { mode: 'Template', clientId, payPeriod: month, templateId: String(draft.id || ''), employee: 'Template scenario',
    complete: false, coverage: '', issues: [], inputs: [
      { name: 'PAYROLL_DAYS', value: days, source: 'Temporary scenario input', unit: 'Days' },
      { name: 'PRESENT_DAYS', value: present, source: 'Temporary scenario input', unit: 'Days' },
      { name: 'PAYABLE_DAYS', value: payable, source: 'Temporary scenario input', unit: 'Days' },
      { name: 'ANNUAL_CTC', value: annual, source: 'Temporary scenario input', unit: 'Amount' }],
    lines: [], gross: null, deductions: null, benefits: null, net: null }), locationComponentIds: [...new Set([...(result?.locationComponentIds || []), ...locationContext.locationComponentIds])] }
  return <Modal open title={`Payroll worksheet · ${template.name}`} width={1400} zIndex={1600} className="payroll-simulation salary-form-controls salary-worksheet-modal" onCancel={onClose} footer={<><SalarySimulationPayslipPreview mode="Template" design={payslipDesign} result={result} template={draft} components={components} clientId={clientId} clientName={clients.find(client => client.id === clientId)?.name || ''} month={month} current={current && valid} loading={loading} employeeCode={edits.SCENARIO_EMPLOYEE_CODE || 'EMPLOYEE-001'} employeeName={edits.SCENARIO_EMPLOYEE_NAME || 'Template scenario'} /><Button onClick={onClose}>Close</Button></>}>
    <div className="simulation-run"><Tag color="purple">Template draft · what-if only</Tag>{onEmployeeMode && <Button onClick={event => { event.currentTarget.blur(); onEmployeeMode() }}>Use employee & saved attendance</Button>}<Button onClick={() => { setEdits(initialEdits()); setRules({}); setPostingSite(undefined); setLocationRows(undefined); setRetry(value => value + 1) }}>Reset worksheet</Button></div>
    <div className="payroll-simulation-controls">
      {!fixedClientId && <label className="simulation-field">Client<Select aria-label="Simulation client" value={clientId} {...clientSelectProps(clients.filter(client => !ids.length || ids.includes(client.id)).map(clientChoice))} onChange={value => { setClientId(value); setPostingSite(undefined); setLocationRows(undefined); setEdits(current => ({ ...current, SKILL_CATEGORY: '', PT_STATE: '', PT_GENDER: '', [pfBeforeChangeInput]: '' })) }} /></label>}
      <label className="simulation-field">Pay month<input aria-label="Template simulation month" type="month" value={month} onChange={event => changeMonth(event.target.value)} /><small>{calendarDays ?? '—'} calendar days · clear the divisor to use the attendance cycle or saved scenario</small></label>
      {usesCategory && <SimulationEmployeeSelect label="Employee category" clientId={clientId} value={skillCategory} policyCategories={categoryRules.map(rule => rule.category)} onChange={value => editInput('SKILL_CATEGORY', value)} />}
      {usesDesignation && <SimulationEmployeeSelect label="Designation" clientId={clientId} value={designation} onChange={value => editInput('DESIGNATION', value)} />}
      {usesType && <SimulationEmployeeSelect label="Employee Type" clientId={clientId} value={employmentType} onChange={value => editInput('EMPLOYEE_TYPE', value)} />}
      {choosePosting && <HardshipPostingSelect locations={locationContext.locations} value={workLocationId} onChange={setPostingSite} />}
      {showPtInputs && <>
        <label className="simulation-field">PT state<Select aria-label="Professional Tax state" value={ptState || undefined} placeholder="Choose work state" options={ptStates.map(state => ({ value: state, label: state }))} onChange={value => editInput('PT_STATE', value)} /></label>
        <label className="simulation-field">PT gender<Select aria-label="Professional Tax gender" allowClear value={ptGender || undefined} placeholder="Choose to preview PT" options={['Male', 'Female', 'Other'].map(gender => ({ value: gender, label: gender }))} onChange={value => editInput('PT_GENDER', value || '')} /></label>
      </>}
      <div className="simulation-field"><span>Template</span><b>{template.name}</b></div>
    </div>
    {managed && <LocationSimulationControls allowPayableAbovePayrollDays={divisorPolicy?.allowPayableAbovePayrollDays} locations={locationContext.locations} rows={locationRows || []} onChange={setLocationRows} payrollDays={days} loading={locationContext.loading} error={locationContext.error} onRetry={locationContext.reload} defaultPresentDays={present} defaultPayableDays={payable} />}
    {(!sourceScenario || usesHardship) && !managed && locationContext.error && <Alert type="warning" showIcon message={locationContext.error} action={<Button onClick={locationContext.reload}>Retry location rules</Button>} />}
    <p className="salary-worksheet-context-note">Edit monthly amounts, daily rates or attendance in the highlighted cells. The preview uses the template formulas and the PF policy effective for the selected month.</p>
    {!sourceScenario && <p className="salary-worksheet-context-note">Payable days follow Present days until you edit Payable days separately.</p>}
    {!valid && <Alert type="error" message="Check worksheet inputs" description={hardshipPostingRequired && !workLocationId ? "Choose the posting site to calculate its hardship allowance." : "Select a month, use a whole payroll divisor from 1 to 31, and check the attendance days and amounts against it."} />}
    {loading && <p role="status"><Spin size="small" /> Recalculating worksheet with payroll engine…</p>}
    {responseCurrent && state.error && <Alert type="error" showIcon message={state.error} />}
    {usesCtc && <div className="salary-worksheet-ctc-pair"><label className="simulation-field">Annual CTC<input aria-label="Template scenario annual CTC" inputMode="decimal" value={edits.ANNUAL_CTC ?? ''} placeholder="Enter annual CTC" onChange={event => editInput('ANNUAL_CTC', event.target.value)} /></label><label className="simulation-field">Monthly CTC<input aria-label="Template scenario monthly CTC" inputMode="decimal" value={edits.MONTHLY_CTC ?? ''} placeholder="Enter monthly CTC" onChange={event => editInput('MONTHLY_CTC', event.target.value)} /></label><small>Edit either amount. Annual = monthly × 12; monthly = annual ÷ 12. Net pay is calculated separately.</small></div>}
    <SalarySimulationWorksheet result={worksheetResult} template={draft} components={components} defaultPayrollDays={defaultDays} employeeCode={edits.SCENARIO_EMPLOYEE_CODE || 'EMPLOYEE-001'} employeeName={edits.SCENARIO_EMPLOYEE_NAME || 'Template scenario'} month={month} clientName={clients.find(client => client.id === clientId)?.name || ''} edits={managed ? { ...attendanceEdits, PRESENT_DAYS: effectivePresent == null ? '' : String(effectivePresent), PAYABLE_DAYS: effectivePayable == null ? '' : String(effectivePayable) } : attendanceEdits} onEdit={editInput} onRuleEdit={changeRule} stale={!current} locationAttendanceManaged={managed} />
    {!sourceScenario && <LocationSimulationBreakdown result={result} locations={locationContext.locations} />}
    {Object.keys(rules).length > 0 && <Alert type="info" message="Formula changes are temporary and apply only to this worksheet. Save template changes separately in the designer after review." />}
    {result && <>
      {result.issues.filter(issue => issue.severity !== 'Info').map((issue, index) => <Alert key={index} type={issue.severity === 'Error' ? 'error' : 'warning'} showIcon message={`${issue.component}: ${issue.message}`} description={issue.action} />)}
      {result.issues.some(issue => issue.severity === 'Info') && <Collapse><Collapse.Panel key="notes" header={`Calculation notes (${result.issues.filter(issue => issue.severity === 'Info').length})`}>{result.issues.filter(issue => issue.severity === 'Info').map((issue, index) => <p key={index}><b>{issue.component}:</b> {issue.message} {issue.action}</p>)}</Collapse.Panel></Collapse>}
    </>}
  </Modal>
}
