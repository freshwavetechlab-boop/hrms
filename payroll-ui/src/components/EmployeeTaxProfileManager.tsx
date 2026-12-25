import { clientChoice } from './ClientOption'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button } from 'antd'
import DataTable from './DataTable'
import { Card, F, Sel } from './FormPrimitives'
import { useToast } from './ToastProvider'
import { getClients, getEmployees } from '../services/payrollService'
import { getSetup, getWorkLocations } from '../services/settingsService'
import { getEmployeeTaxProfile, getTaxEngineSetup, payrollTaxInputsDefault, saveEmployeeTaxProfile, type EmployeePayrollTaxInputs, type EmployeeTaxProfile, type EmployeeTaxProfileLine, type TaxEngineSetup } from '../services/taxEngineService'
import { openAttachmentWithTicket } from '../services/attachmentService'
import { setup0 } from '../data/payrollDefaults'
import type { Client, Employee, Structure, TaxDeclarationSection, WorkLocation } from '../types/payroll'
import { useAuthSession } from './AuthGate'

const fy = `${new Date().getFullYear()}-${String(new Date().getFullYear() + 1).slice(2)}`

export default function EmployeeTaxProfileManager() {
  const notify = useToast()
  const session = useAuthSession()
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedEmployeeId = searchParams.get('source') === 'employee-links' ? Number(searchParams.get('employeeId')) || 0 : 0
  const linkedClientId = linkedEmployeeId ? Number(searchParams.get('clientId')) || 0 : 0
  const linkedYear = linkedEmployeeId && /^\d{4}-\d{2,4}$/.test(searchParams.get('financialYear') || '') ? searchParams.get('financialYear')! : ''
  const openedReference = useRef('')
  const profileRequest = useRef(0)
  const scopedClientId = String(session?.user.clientId || '')
  const clientScoped = Boolean(scopedClientId && !session?.user.permissions.includes('security.manage'))
  const [clients, setClients] = useState<Client[]>([])
  const [searchReady, setSearchReady] = useState(false)
  const [employees, setEmployees] = useState<Employee[]>([])
  const [locations, setLocations] = useState<WorkLocation[]>([])
  const [salaryStructures, setSalaryStructures] = useState<Structure[]>([])
  const [clientId, setClientId] = useState(scopedClientId)
  const [workLocationId, setWorkLocationId] = useState('')
  const [department, setDepartment] = useState('')
  const [designation, setDesignation] = useState('')
  const [employeeSearch, setEmployeeSearch] = useState('')
  const [financialYear, setFinancialYear] = useState(linkedYear || fy)
  const [searched, setSearched] = useState(false)
  const [resultRows, setResultRows] = useState<Employee[]>([])
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null)
  const [profile, setProfile] = useState<EmployeeTaxProfile | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [loadingProfile, setLoadingProfile] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileMessage, setProfileMessage] = useState('')
  const [taxSetup, setTaxSetup] = useState<TaxEngineSetup | null>(null)
  const [message, setMessage] = useState('Fill any criteria and click Search.')

  useEffect(() => {
    let active = true
    setSearchReady(false)
    if (clientScoped) setClientId(scopedClientId)
    const directory = getClients(true).then(rows => { if (active) setClients(rows) })
    void Promise.all([directory, getEmployees(), getWorkLocations(), getTaxEngineSetup(), getSetup(setup0)]).then(([, employeeRows, locationRows, setup, payrollSetup]) => {
      if (!active) return
      setEmployees(employeeRows.filter(row => row.isActive || row.id === linkedEmployeeId))
      setLocations(locationRows.filter(row => row.isActive))
      setTaxSetup(setup)
      setSalaryStructures(payrollSetup.salaryStructures ?? [])
      setSearchReady(true)
    })
    return () => { active = false }
  }, [clientScoped, scopedClientId, linkedEmployeeId])

  const filteredEmployees = useMemo(() => employees.filter(employee => {
    const location = locations.find(row => row.id === employee.workLocationId)
    const haystack = [employee.employeeCode, employee.firstName, employee.lastName, employee.department, employee.designation, location?.name, location?.city].filter(Boolean).join(' ').toLowerCase()
    return (!clientId || String(employee.clientId) === clientId)
      && (!workLocationId || String(employee.workLocationId) === workLocationId)
      && (!department || employee.department === department)
      && (!designation || employee.designation === designation)
      && (!employeeSearch.trim() || haystack.includes(employeeSearch.trim().toLowerCase()))
  }), [clientId, department, designation, employeeSearch, employees, locations, workLocationId])

  const clientLocations = locations.filter(location => !clientId || String(location.clientId) === clientId)
  const departments = Array.from(new Set(employees.filter(employee => !clientId || String(employee.clientId) === clientId).map(employee => employee.department).filter(Boolean))).sort()
  const designations = Array.from(new Set(employees.filter(employee => !clientId || String(employee.clientId) === clientId).map(employee => employee.designation).filter(Boolean))).sort()
  const payGroupName = (employee: Employee) => {
    if (!employee.salaryStructureId) return '-'
    const structure = salaryStructures.find(row => String(row.id) === String(employee.salaryStructureId))
    return structure?.name || `Pay group #${employee.salaryStructureId}`
  }

  const search = () => {
    setResultRows(filteredEmployees)
    setSearched(true)
    setMessage(filteredEmployees.length ? `${filteredEmployees.length} employee${filteredEmployees.length === 1 ? '' : 's'} found.` : 'No employees found for selected criteria.')
    setProfile(null)
    setSelectedEmployee(null)
    setDrawerOpen(false)
  }

  const clearFilters = () => {
    profileRequest.current++
    if (linkedEmployeeId) {
      const next = new URLSearchParams(searchParams)
      ;['source', 'employeeLink', 'employeeId', 'financialYear'].forEach(key => next.delete(key))
      setSearchParams(next, { replace: true })
    }
    setClientId('')
    setWorkLocationId('')
    setDepartment('')
    setDesignation('')
    setEmployeeSearch('')
    setResultRows([])
    setSearched(false)
    setSelectedEmployee(null)
    setProfile(null)
    setDrawerOpen(false)
    setMessage('Fill any criteria and click Search.')
  }

  const openProfile = async (employee: Employee) => {
    const request = ++profileRequest.current
    setSelectedEmployee(employee)
    setDrawerOpen(true)
    setLoadingProfile(true)
    setProfileMessage('Preparing employee tax profile...')
    const row = await getEmployeeTaxProfile(employee.id, financialYear)
    if (request !== profileRequest.current) return
    const nextProfile = row ?? createBlankProfile(employee, financialYear, taxSetup)
    setProfile(nextProfile)
    const nextMessage = row ? 'Tax profile loaded.' : 'Default New regime profile is ready. Enter declaration values only if required.'
    setMessage(nextMessage)
    setProfileMessage(nextMessage)
    setLoadingProfile(false)
  }

  useEffect(() => {
    if (!linkedEmployeeId) { openedReference.current = ''; return }
    if (!searchReady || clientScoped && linkedClientId !== Number(scopedClientId)) return
    const employee = employees.find(row => row.id === linkedEmployeeId && row.clientId === linkedClientId)
    if (!employee || !clients.some(row => row.id === linkedClientId)) return
    const key = `${linkedClientId}:${linkedEmployeeId}:${linkedYear}`
    if (openedReference.current === key) return
    if (linkedYear && financialYear !== linkedYear) { setFinancialYear(linkedYear); return }
    openedReference.current = key
    setClientId(String(linkedClientId)); setWorkLocationId(''); setDepartment(''); setDesignation(''); setEmployeeSearch(employee.employeeCode)
    setResultRows([employee]); setSearched(true)
    void openProfile(employee)
  }, [linkedEmployeeId, linkedClientId, linkedYear, financialYear, searchReady, employees, clients, clientScoped, scopedClientId]) // eslint-disable-line react-hooks/exhaustive-deps

  const closeDrawer = () => {
    profileRequest.current++
    setDrawerOpen(false)
    setSelectedEmployee(null)
    setProfile(null)
    setProfileMessage('')
    setSavingProfile(false)
  }

  const updateLine = (sectionId: number, patch: Partial<EmployeeTaxProfileLine>) => {
    if (!profile) return
    setProfile({ ...profile, lines: profile.lines.map(line => line.sectionId === sectionId ? { ...line, ...patch } : line) })
  }

  const updateInputs = (patch: Partial<EmployeePayrollTaxInputs>) => {
    setProfile(current => current ? { ...current, payrollInputs: { ...payrollTaxInputsDefault, ...current.payrollInputs, ...patch } } : current)
  }

  const save = async (reviewDeclarations = false) => {
    if (!profile) {
      setMessage('Open an employee tax profile first.')
      setProfileMessage('Open an employee tax profile first.')
      return
    }
    setSavingProfile(true)
    setProfileMessage('Saving tax profile...')
    const payload = { ...profile, employeeId: selectedEmployee?.id ?? profile.employeeId, clientId: selectedEmployee?.clientId ?? profile.clientId, reviewDeclarations }
    const result = await saveEmployeeTaxProfile(payload)
    const nextMessage = result.ok ? reviewDeclarations ? 'Declaration review saved.' : 'Employee tax profile saved.' : result.error || `Save failed with status ${result.status}.`
    setMessage(nextMessage)
    setProfileMessage(nextMessage)
    notify(nextMessage, result.ok ? 'success' : 'error')
    if (result.ok && result.data) setProfile(result.data)
    setSavingProfile(false)
  }

  const resetScope = (patch: Partial<{ clientId: string; workLocationId: string; department: string; designation: string }>) => {
    if (patch.clientId !== undefined) {
      setClientId(patch.clientId)
      setWorkLocationId('')
      setDepartment('')
      setDesignation('')
    }
    if (patch.workLocationId !== undefined) setWorkLocationId(patch.workLocationId)
    if (patch.department !== undefined) setDepartment(patch.department)
    if (patch.designation !== undefined) setDesignation(patch.designation)
    setResultRows([])
    setSearched(false)
    setProfile(null)
    setSelectedEmployee(null)
    setDrawerOpen(false)
  }

  return <Card t="Employee Tax Profile">
    {linkedEmployeeId > 0 && <Alert type="info" showIcon message={`Employee Master reference: ${employees.find(row => row.id === linkedEmployeeId)?.employeeCode || `Employee #${linkedEmployeeId}`}`} description={searchReady && !employees.some(row => row.id === linkedEmployeeId && row.clientId === linkedClientId) ? 'This employee is unavailable within your permitted client scope.' : 'The linked employee and financial year open automatically.'} action={<Button size="small" onClick={clearFilters}>Clear reference</Button>} />}
    <div className="component-guide tax-guide"><b>Employee tax profile</b><span>Search employees first, then open one employee to maintain regime, planned declaration, and approved POI values.</span></div>
    <section className="tax-rule-card"><h3>Search criteria</h3><div className="grid">
      {!clientScoped && <PageHeaderPortal slot="workspace-client-controls"><F l="Client"><Sel v={clientId} set={value => resetScope({ clientId: value })} a={clients.map(clientChoice)} /></F></PageHeaderPortal>}
      <F l="Work location"><Sel v={workLocationId} set={value => resetScope({ workLocationId: value })} a={clientLocations.map(location => `${location.id}:${location.name} - ${location.city || location.state || 'Location'}`)} /></F>
      <F l="Department"><Sel v={department} set={value => resetScope({ department: value })} a={departments} /></F>
      <F l="Designation"><Sel v={designation} set={value => resetScope({ designation: value })} a={designations} /></F>
      <F l="Financial year"><input value={financialYear} onChange={event => { setFinancialYear(event.target.value); setResultRows([]); setSearched(false) }} placeholder="2026-27" /></F>
      <F l="Employee search"><input value={employeeSearch} onChange={event => { setEmployeeSearch(event.target.value); setResultRows([]); setSearched(false) }} placeholder="Code, name, department, designation, location" /></F>
    </div><div className="tax-sticky-actions"><span>{message}</span><button type="button" className="secondary" onClick={clearFilters}>Clear</button><button type="button" onClick={search} disabled={!searchReady}>{searchReady ? 'Search' : 'Loading search data…'}</button></div></section>

    {searched && <DataTable rows={resultRows} getRowId={row => row.id} emptyText="No employees found for selected criteria." exportFileName="employee-tax-profile-search" columns={[
      { key: 'employeeCode', label: 'Code' },
      { key: 'name', label: 'Employee', value: row => `${row.firstName} ${row.lastName}`.trim() },
      { key: 'clientId', label: 'Client', value: row => clients.find(client => client.id === row.clientId)?.name || `Client #${row.clientId}` },
      { key: 'workLocationId', label: 'Work location', value: row => locations.find(location => location.id === row.workLocationId)?.name || '-' },
      { key: 'department', label: 'Department' },
      { key: 'designation', label: 'Designation' },
      { key: 'salaryStructureId', label: 'Pay group', value: row => payGroupName(row) }
    ]} actions={row => <button type="button" onClick={() => void openProfile(row)}>Tax Profile</button>} />}

    {drawerOpen && <div className="component-drawer-backdrop tax-profile-modal-backdrop" onClick={closeDrawer}>
      <aside className="component-drawer tax-profile-modal" role="dialog" aria-modal="true" aria-label="Employee tax profile" onClick={event => event.stopPropagation()}>
        <header><div><span className="eyebrow purple">Tax profile</span><h3>{selectedEmployee ? `${selectedEmployee.employeeCode} - ${selectedEmployee.firstName} ${selectedEmployee.lastName}` : 'Employee tax profile'}</h3><p>{financialYear} / {profile?.regime || 'New'} regime / {profile?.regimeStatus || 'Draft'}</p></div><button type="button" aria-label="Close tax profile drawer" onClick={closeDrawer}>x</button></header>
        <div className="component-drawer-form tax-profile-summary">
          {loadingProfile && <p className="component-guide"><b>Loading</b><span>Preparing employee tax profile.</span></p>}
          {profile && <>
            <F l="Employee"><input value={`${profile.employeeCode} - ${profile.employeeName}`} readOnly /></F>
            <F l="Regime"><Sel v={profile.regime || 'New'} set={value => setProfile({ ...profile, regime: value as 'Old' | 'New' })} a={['Old', 'New']} /></F>
            <F l="TDS deduction source"><input value={profile.deductionSource} readOnly /></F>
            <F l="Financial year"><input value={profile.financialYear} readOnly /></F>
            <F l="Tax residency"><Sel v={profile.payrollInputs?.resident === false ? 'Non-resident' : 'Resident'} a={['Resident', 'Non-resident']} set={value => updateInputs({ resident: value === 'Resident' })} /></F>
            <F l="Reconciled salary outside core payroll"><input inputMode="decimal" value={profile.payrollInputs?.reconciledTaxableSalary || ''} onChange={event => updateInputs({ reconciledTaxableSalary: Number(money(event.target.value) || 0) })} /></F>
            <F l="TDS paid outside core payroll"><input inputMode="decimal" value={profile.payrollInputs?.reconciledTds || ''} onChange={event => updateInputs({ reconciledTds: Number(money(event.target.value) || 0) })} /></F>
            <F l="Reconciled through"><input type="date" value={profile.payrollInputs?.reconciledThrough || ''} onChange={event => updateInputs({ reconciledThrough: event.target.value || null })} /></F>
            <F l="Other income at slab rates"><input inputMode="decimal" value={profile.payrollInputs?.otherOrdinaryIncome || ''} onChange={event => updateInputs({ otherOrdinaryIncome: Number(money(event.target.value) || 0) })} /></F>
            <F l="Source reference"><input value={profile.payrollInputs?.sourceReference || ''} maxLength={500} onChange={event => updateInputs({ sourceReference: event.target.value })} placeholder="Excel batch, payroll statement or Form 122" /></F>
          </>}
        </div>
        {profile?.regime === 'Old' && profile.lines.some(line => line.code === 'HRA') && <section className="component-drawer-form">
          <div className="component-guide"><b>Reviewed HRA periods</b><span>Use the occupied residence and eligible salary for each period, as verified against the employee’s evidence.</span></div>
          {(profile.payrollInputs?.hraPeriods ?? []).map((row, index, periods) => {
            const change = (patch: Partial<typeof row>) => updateInputs({ hraPeriods: periods.map((item, i) => i === index ? { ...item, ...patch } : item) })
            return <div className="grid" key={index}>
              <F l="From"><input type="date" value={row.from} onChange={event => change({ from: event.target.value })} /></F>
              <F l="To"><input type="date" value={row.to} onChange={event => change({ to: event.target.value })} /></F>
              <F l="Rent paid"><input inputMode="decimal" value={row.rentPaid || ''} onChange={event => change({ rentPaid: Number(money(event.target.value) || 0) })} /></F>
              <F l="Eligible salary"><input inputMode="decimal" value={row.eligibleSalary || ''} onChange={event => change({ eligibleSalary: Number(money(event.target.value) || 0) })} /></F>
              <F l="HRA received"><input inputMode="decimal" value={row.hra || ''} onChange={event => change({ hra: Number(money(event.target.value) || 0) })} /></F>
              <F l="Residence category"><Sel v={row.metro ? 'Statutory metro' : 'Other'} a={['Other', 'Statutory metro']} set={value => change({ metro: value === 'Statutory metro' })} /></F>
              <button type="button" className="secondary" onClick={() => updateInputs({ hraPeriods: periods.filter((_, i) => i !== index) })}>Remove period</button>
            </div>
          })}
          <button type="button" className="secondary" onClick={() => updateInputs({ hraPeriods: [...(profile.payrollInputs?.hraPeriods ?? []), { from: '', to: '', hra: 0, eligibleSalary: 0, rentPaid: 0, metro: false }] })}>Add HRA period</button>
        </section>}
        {profile && <div className="tax-profile-lines">
          {profile.lines.length === 0 ? <p className="component-guide"><b>No declaration sections</b><span>No active declaration sections are configured for this financial year.</span></p> : <table>
            <thead><tr><th>Section</th><th>Limit</th><th>Planned</th><th>Actual / POI</th><th>Proof</th><th>Approved POI</th><th>Remarks</th></tr></thead>
            <tbody>{profile.lines.filter(line => line.regime === profile.regime || line.regime === 'Both').map(line => <tr key={line.sectionId}>
              <td><b>{line.code}</b><span>{line.name}</span></td>
              <td>{line.limitAmount ?? 'No limit'}</td>
              <td><input value={String(line.plannedAmount || '')} onChange={event => updateLine(line.sectionId, { plannedAmount: Number(money(event.target.value) || 0) })} /></td>
              <td><input readOnly={line.status === 'Submitted'} value={String(line.actualAmount || '')} onChange={event => updateLine(line.sectionId, { actualAmount: Number(money(event.target.value) || 0) })} /></td>
              <td>{line.proofPublicId ? <button type="button" className="secondary" onClick={() => void openAttachmentWithTicket(line.proofPublicId!, 'Preview').then(result => { if (!result.ok) setProfileMessage(result.error) })}>{line.proofFileName || 'View proof'}</button> : '—'}<span>{line.status}</span></td>
              <td><input value={String(line.approvedAmount || '')} onChange={event => updateLine(line.sectionId, { approvedAmount: Number(money(event.target.value) || 0) })} /></td>
              <td><input value={line.remarks || ''} onChange={event => updateLine(line.sectionId, { remarks: event.target.value })} /></td>
            </tr>)}</tbody>
          </table>}
        </div>}
        <footer><span className="tax-profile-save-status">{profileMessage}</span><button type="button" className="secondary" disabled={savingProfile} onClick={closeDrawer}>Cancel</button><button type="button" className="secondary" disabled={!profile || loadingProfile || savingProfile} onClick={() => void save()}>Save tax profile</button>{profile?.lines.some(line => line.regime === profile.regime || line.regime === 'Both') && <button type="button" disabled={loadingProfile || savingProfile} onClick={() => void save(true)}>{savingProfile ? 'Saving...' : 'Approve declaration review'}</button>}</footer>
      </aside>
    </div>}
  </Card>
}

function money(value: string) {
  return value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1')
}

function createBlankProfile(employee: Employee, financialYear: string, taxSetup: TaxEngineSetup | null): EmployeeTaxProfile {
  const clientRule = taxSetup?.clientSettings.find(row => String(row.clientId) === String(employee.clientId) && row.financialYear === financialYear && row.active)
  return {
    employeeId: employee.id,
    clientId: employee.clientId,
    employeeCode: employee.employeeCode,
    employeeName: `${employee.firstName} ${employee.lastName}`.trim(),
    financialYear,
    regime: 'New',
    regimeStatus: 'Draft',
    deductionSource: clientRule?.poiProcessingMonth ? `Planned until ${clientRule.poiProcessingMonth}, then POI` : 'Planned',
    lines: (taxSetup?.declarationSections ?? [])
      .filter((section: TaxDeclarationSection) => section.financialYear === financialYear && section.active && ['Old', 'Both'].includes(section.regime))
      .map(section => ({
        sectionId: section.id,
        code: section.code,
        name: section.name,
        regime: section.regime,
        limitAmount: section.limitAmount,
        plannedAmount: 0,
        actualAmount: 0,
        approvedAmount: 0,
        status: 'Draft',
        remarks: ''
      }))
  }
}
