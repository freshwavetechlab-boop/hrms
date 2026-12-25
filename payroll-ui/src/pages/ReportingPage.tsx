import { clientChoice } from '../components/ClientOption'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { emptyEmployeeFields, getEmployeeFields, type EmployeeFieldExchange } from '../utils/employeeFields'
import { Alert, Button, Select, Spin } from 'antd'
import { getClients, getEmployees, getPayrollEmployeeOptions, getPayRuns } from '../services/payrollService'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { runReportResult, type ReportResult } from '../services/reportingService'
import { getEmployeeManagerUsers, getSetup, getWorkLocations } from '../services/settingsService'
import { setup0 } from '../data/payrollDefaults'
import type { Client, Component, Employee, PayRun, Structure, WorkflowApprover, WorkLocation } from '../types/payroll'
import type { reportingMenus } from '../data/payrollDefaults'
import PayslipRegister from '../components/PayslipRegister'
import ExcelPayslips from '../components/ExcelPayslips'
import ClientBillingFinalReport from '../components/ClientBillingFinalReport'
import DataTable, { type Column } from '../components/DataTable'
import SearchSelect from '../components/SearchSelect'
import { downloadXlsx } from '../utils/xlsx'
import { reportAttendanceValue } from '../utils/payrollAttendanceDisplay'
import { workforceValue } from '../utils/employeeWorkforce'
import { useAuthSession } from '../components/AuthGate'
import { canOpenReport } from '../utils/workspaceAccess'
import { isUnrestrictedClientAdmin } from '../utils/clientAccess'
import { useReportClient } from '../hooks/useReportClient'

export type ReportingMenu = (typeof reportingMenus)[number]
export type ReportDefinition = { name: string; code?: string }
type ReportRow = Record<string, string | number | boolean | null>
type EmployeeExportGroup = 'table' | 'all' | '0001' | '0002' | '0006' | '0008' | '0009'
const standardEmployeeInfotypes: Exclude<EmployeeExportGroup, 'table' | 'all'>[] = ['0001', '0002', '0006', '0008', '0009']
const employeeExportOptions = [
  { value: 'all', label: 'All infotypes' },
  { value: 'table', label: 'Table view' },
  { value: '0001', label: '0001 — Organization, department, designation, grade, location, manager, email' },
  { value: '0002', label: '0002 — Personal, mobile, PAN, Aadhaar, UAN, ESIC' },
  { value: '0006', label: '0006 — Addresses' },
  { value: '0008', label: '0008 — Salary template, Annual CTC' },
  { value: '0009', label: '0009 — Bank details' }
] satisfies { value: EmployeeExportGroup; label: string }[]
const catalogue = {
  'Payroll Reports': [{ name: 'Salary Register', code: 'salary-register' }, { name: 'Employee Payroll History', code: 'employee-payroll-history' }, { name: 'Payslip Register', code: 'payslip-register' }, { name: 'Excel Payslips', code: 'excel-payslips' }, { name: 'Payroll Summary', code: 'payroll-summary' }, { name: 'Component Ledger', code: 'component-ledger' }, { name: 'Monthly Advice Report', code: 'monthly-advice-report' }, { name: 'Department Payroll Cost', code: 'headcount' }, { name: 'Location Payroll Cost', code: 'location-cost' }, { name: 'Employee Wise Salary', code: 'salary-register' }, { name: 'Net Pay Report', code: 'net-pay-estimate' }, { name: 'Bank Transfer Report', code: 'bank-transfer-report' }],
  'Client Billing Report': [{ name: 'Payrun Billing Basis', code: 'client-billing-report' }, { name: 'Payroll Cost Report', code: 'payroll-cost-report' }, { name: 'Client Billing Final Report', code: 'client-billing-final-report' }],
  'Employee Reports': [
    { name: 'Employee Master Report', code: 'employee-master' },
    { name: 'Employee Directory', code: 'employee-master' },
    { name: 'Active Employees', code: 'employee-master' },
    // Hidden for now; enable later when needed:
    // { name: 'New Joiners', code: 'new-joiners' },
    { name: 'Employee Tenure Report', code: 'tenure' },
    // { name: 'Employee Demographics' }
  ],
  'Attendance Reports': [{ name: 'Daily Attendance', code: 'daily-attendance' }, { name: 'Monthly Attendance', code: 'monthly-attendance' }, { name: 'Attendance Punches', code: 'attendance-punches' }, { name: 'Late Coming Report', code: 'attendance-exception' }, { name: 'Attendance Exception Report', code: 'attendance-exception' }, { name: 'Attendance Trend Analysis', code: 'attendance-trend' }],
  'Leave Reports': [{ name: 'Leave Balance Report', code: 'leave-balance' }, { name: 'Leave Accrual Report', code: 'leave-accrual' }, { name: 'Leave Utilization Report', code: 'leave-utilization' }, { name: 'Leave Without Pay Report', code: 'lwp-balance' }, { name: 'Leave Approval Status', code: 'leave-approval-status' }],
  'Recruitment Reports': [{ name: 'Open Requisitions' }, { name: 'Recruitment Funnel' }, { name: 'Candidate Pipeline' }, { name: 'Time To Hire' }, { name: 'Cost Per Hire' }],
  'Onboarding Reports': [{ name: 'Joining Tracker' }, { name: 'Documentation Status' }, { name: 'Induction Completion' }, { name: 'Pending Onboarding Tasks' }],
  'Separation Reports': [{ name: 'Resignation Report' }, { name: 'Attrition Report' }, { name: 'Full & Final Tracker' }, { name: 'Notice Period Tracker' }],
  'Compliance Reports': [{ name: 'PF Report', code: 'pf-register' }, { name: 'PF ECR Report', code: 'pf-ecr-report' }, { name: 'ESI Report', code: 'esi-register' }, { name: 'PT Report', code: 'pt-register' }, { name: 'Statutory Deduction Summary', code: 'statutory-summary' }],
  'Tax Reports': [{ name: 'TDS Register', code: 'tds-register' }, { name: 'Tax Computation History', code: 'tax-computation-history' }, { name: 'Employee Tax Projection' }, { name: 'Quarterly Salary TDS Preparation', code: 'salary-tds-filing' }, { name: 'Annual Salary TDS Certificate Preparation', code: 'form16-register' }, { name: 'Tax Liability Report', code: 'tds-register' }],
  'Loan & Advance Reports': [{ name: 'Loan Register' }, { name: 'Loan Outstanding Report' }, { name: 'EMI Recovery Report' }, { name: 'Salary Advance Report' }],
  'Cost Center Reports': [{ name: 'Cost Center Salary Cost' }, { name: 'Cost Center Headcount' }, { name: 'Cost Center Variance' }, { name: 'Cost Allocation Report' }],
  'Department Reports': [{ name: 'Department Headcount', code: 'headcount' }, { name: 'Department Payroll Cost', code: 'headcount' }, { name: 'Department Attrition' }, { name: 'Department Attendance' }],
  'Location Reports': [{ name: 'Location Headcount' }, { name: 'Location Payroll Cost', code: 'location-cost' }, { name: 'Location Attendance' }, { name: 'Location Compliance Dashboard' }],
  'Contractor Reports': [{ name: 'Contractor Headcount' }, { name: 'Contractor Attendance' }, { name: 'Contractor Wage Cost' }, { name: 'Contractor Billing Report' }],
  'Audit Reports': [{ name: 'User Activity Report' }, { name: 'Login History' }, { name: 'Data Change Log' }, { name: 'Payroll Process Audit' }],
  'MIS Reports': [{ name: 'Monthly HR MIS' }, { name: 'Monthly Payroll MIS' }, { name: 'Workforce Summary' }, { name: 'Executive Summary' }],
  'Executive Dashboards': [{ name: 'CEO Dashboard' }, { name: 'CFO Dashboard' }, { name: 'CHRO Dashboard' }],
  'Scheduled Reports': [{ name: 'Daily Reports' }, { name: 'Weekly Reports' }, { name: 'Monthly Reports' }, { name: 'Delivery Configuration' }],
  'Report Builder': [{ name: 'Ad-hoc Report Builder' }, { name: 'Saved Report Layouts' }, { name: 'Shared Reports' }]
} satisfies Record<string, ReportDefinition[]>
export const reportItems = (menu: ReportingMenu) => catalogue[menu] ?? []
export default function ReportingPage({ activeMenu, activeReport }: { activeMenu: ReportingMenu; activeReport: ReportDefinition }) {
  const session = useAuthSession()
  if (!canOpenReport(session?.user.permissions ?? [], activeMenu, activeReport.code, isUnrestrictedClientAdmin(session?.user))) return <Alert type="warning" showIcon message="You do not have access to this report." />
  if (activeReport.code === 'excel-payslips') return <ExcelPayslips />
  if (activeReport.code === 'client-billing-final-report') return <ClientBillingFinalReport />
  return activeReport.code === 'payslip-register' ? <PayslipRegister /> : <ReportingWorkspace activeReport={activeReport} />
}

function ReportingWorkspace({ activeReport }: { activeReport: ReportDefinition }) {
  const session = useAuthSession()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedClientId = Number(searchParams.get('clientId')) || 0
  const linkedEmployeeId = searchParams.get('source') === 'employee-links' ? Number(searchParams.get('employeeId')) || 0 : 0
  const requestedPayRunId = linkedEmployeeId ? Number(searchParams.get('payRunId')) || 0 : 0
  const requestedMonth = linkedEmployeeId && /^\d{4}-\d{2}$/.test(searchParams.get('month') || '') ? searchParams.get('month')! : ''
  const requestedFrom = linkedEmployeeId && /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('fromDate') || '') ? searchParams.get('fromDate')! : ''
  const requestedTo = linkedEmployeeId && /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('toDate') || '') ? searchParams.get('toDate')! : ''
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = scopedClientId > 0 && !session?.user.permissions.includes('security.manage')
  const [clients, setClients] = useState<Client[]>([]), [preferredClient, setPreferredClient] = useReportClient(session?.user.id)
  const [result, setResult] = useState<ReportResult>({ title: '', columns: [], rows: [] })
  const linkedClient = clients.find(client => client.id === requestedClientId)?.id
  const clientId = clientScoped ? scopedClientId : linkedClient ?? clients.find(client => client.id === preferredClient)?.id ?? clients[0]?.id ?? 0
  const [payRuns, setPayRuns] = useState<PayRun[]>([]), [employees, setEmployees] = useState<Employee[]>([]), [components, setComponents] = useState<Component[]>([])
  const [locations, setLocations] = useState<WorkLocation[]>([]), [managerUsers, setManagerUsers] = useState<WorkflowApprover[]>([]), [salaryStructures, setSalaryStructures] = useState<Structure[]>([])
  const [classifications, setClassifications] = useState({ clientId: 0, employmentType: '', skillCategory: '' })
  const classificationFilters = classifications.clientId === clientId ? classifications : { employmentType: '', skillCategory: '' }
  const showClassifications = ['employee-master', 'tenure', 'new-joiners'].includes(activeReport.code || '')
  const [employeeExportGroups, setEmployeeExportGroups] = useState<EmployeeExportGroup[]>(['table'])
  const [employeeDataReady, setEmployeeDataReady] = useState(false), [employeeLookupReady, setEmployeeLookupReady] = useState(false), [setupReady, setSetupReady] = useState(false), [payRunsReady, setPayRunsReady] = useState(false)
  const [filterScope, setFilterScope] = useState('')
  const [reportLoading, setReportLoading] = useState(false), [reportError, setReportError] = useState(''), [reportReloadKey, setReportReloadKey] = useState(0)
  const [cleanupRevision, setCleanupRevision] = useState(0)
  const initializedFilters = useRef('')
  const [payRunId, setPayRunId] = useState(0), [employeeId, setEmployeeId] = useState(0), [componentCode, setComponentCode] = useState('')
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7)), [fromDate, setFromDate] = useState(`${new Date().toISOString().slice(0, 7)}-01`), [toDate, setToDate] = useState(new Date().toISOString().slice(0, 10))
  const periodCodes = ['daily-attendance', 'attendance-punches', 'attendance-trend', 'leave-utilization', 'leave-approval-status']
  const monthCodes = ['monthly-attendance', 'attendance-exception', 'salary-register', 'employee-payroll-history', 'tax-computation-history', 'salary-tds-filing', 'component-ledger', 'pf-register', 'pf-ecr-report', 'esi-register', 'pt-register', 'tds-register', 'statutory-summary', 'client-billing-report', 'payroll-cost-report', 'monthly-advice-report', 'bank-transfer-report']
  const payRunCodes = ['salary-register', 'employee-payroll-history', 'component-ledger', 'pf-register', 'pf-ecr-report', 'esi-register', 'pt-register', 'tds-register', 'statutory-summary', 'client-billing-report', 'payroll-cost-report', 'monthly-advice-report', 'bank-transfer-report']
  const employeeCodes = ['salary-register', 'employee-payroll-history', 'tax-computation-history', 'salary-tds-filing', 'component-ledger', 'pf-register', 'pf-ecr-report', 'esi-register', 'pt-register', 'tds-register', 'statutory-summary', 'form16-register', 'daily-attendance', 'monthly-attendance', 'attendance-punches', 'leave-balance', 'lwp-balance', 'leave-utilization', 'leave-approval-status']
  const showPeriod = !!activeReport.code && periodCodes.includes(activeReport.code)
  const showMonth = !!activeReport.code && (monthCodes.includes(activeReport.code) || activeReport.code === 'form16-register')
  const showPayRun = !!activeReport.code && payRunCodes.includes(activeReport.code)
  const showEmployee = !!activeReport.code && employeeCodes.includes(activeReport.code)
  const showComponent = activeReport.code === 'component-ledger'
  const isEmployeeMaster = activeReport.code === 'employee-master' && activeReport.name === 'Employee Master Report'
  const needsEmployees = showEmployee || showClassifications || isEmployeeMaster
  const needsSetup = showComponent || isEmployeeMaster
  const [fieldExchange, setFieldExchange] = useState<EmployeeFieldExchange>(emptyEmployeeFields)
  const [fieldsReady, setFieldsReady] = useState(false)
  const [fieldsError, setFieldsError] = useState('')
  useEffect(() => {
    if (!clientId) return
    return onEmployeeMasterSaved(clientId, () => {
      if (showPayRun) setPayRunsReady(false)
      setCleanupRevision(value => value + 1)
    }, 'testPayrollRemoved')
  }, [clientId, showPayRun])
  useEffect(() => {
    let active = true; setFieldsReady(false); setFieldExchange(emptyEmployeeFields); setFieldsError('')
    if (isEmployeeMaster && clientId) void getEmployeeFields(clientId).then(data => { if (active) { setFieldExchange(data); setFieldsReady(true) } }).catch(error => { if (active) setFieldsError(error.message) })
    return () => { active = false }
  }, [isEmployeeMaster, clientId, reportReloadKey])
  const employeeExportReady = employeeDataReady && employeeLookupReady && setupReady && fieldsReady
  const clientPayRuns = useMemo(() => payRuns.filter(run => run.clientId === clientId).sort((a, b) => b.id - a.id), [clientId, payRuns])
  const clientEmployees = useMemo(() => employees.filter(employee => employee.clientId === clientId && (employee.isActive || employee.id === linkedEmployeeId)), [clientId, employees, linkedEmployeeId])
  const componentOptions = useMemo(() => [
    { value: '', label: 'All components' },
    { value: 'Earning', label: 'All earnings' },
    { value: 'Deduction', label: 'All deductions' },
    { value: 'Benefit', label: 'All benefits' },
    { value: 'Reimbursement', label: 'All reimbursements' },
    ...components.filter(component => component.active).map(component => ({ value: component.code, label: `${component.code} - ${component.name}` }))
  ], [components])
  useEffect(() => {
    let active = true
    void getClients(true).then(clientRows => {
      if (!active) return
      setClients(clientRows.filter(x => x.isActive))
    })
    return () => { active = false }
  }, [clientScoped, scopedClientId])
  useEffect(() => {
    if (!clientScoped && linkedClient) setPreferredClient(linkedClient)
  }, [clientScoped, linkedClient, setPreferredClient])
  const chooseClient = (value: number) => {
    setPreferredClient(value)
    const next = new URLSearchParams(searchParams)
    for (const key of ['source', 'employeeLink', 'employeeId', 'payRunId']) next.delete(key)
    next.set('clientId', String(value))
    setSearchParams(next, { replace: true })
  }
  useEffect(() => {
    let active = true
    setPayRunsReady(false)
    if (showPayRun) void getPayRuns().then(rows => { if (active) { setPayRuns(rows); setPayRunsReady(true) } })
    return () => { active = false }
  }, [showPayRun, clientScoped, scopedClientId, cleanupRevision])
  useEffect(() => {
    let active = true
    setEmployeeDataReady(false)
    if (needsEmployees) void (showClassifications ? getEmployees() : getPayrollEmployeeOptions()).then(rows => { if (active) { setEmployees(rows); setEmployeeDataReady(true) } })
    return () => { active = false }
  }, [needsEmployees, showClassifications, clientScoped, scopedClientId])
  useEffect(() => {
    let active = true
    setSetupReady(false)
    if (needsSetup) void getSetup(setup0).then(setup => {
      if (!active) return
      setComponents(setup.salaryComponents ?? []); setSalaryStructures(setup.salaryStructures ?? []); setSetupReady(true)
    })
    return () => { active = false }
  }, [needsSetup, clientScoped, scopedClientId])
  useEffect(() => {
    if (!isEmployeeMaster) { setEmployeeLookupReady(false); return }
    let active = true
    setEmployeeLookupReady(false)
    void Promise.all([getWorkLocations(), getEmployeeManagerUsers()]).then(([locationRows, managerRows]) => {
      if (!active) return
      setLocations(locationRows)
      setManagerUsers(managerRows)
      setEmployeeLookupReady(true)
    })
    return () => { active = false }
  }, [isEmployeeMaster])
  useEffect(() => {
    if (showPayRun && !payRunsReady) return
    const filterContext = JSON.stringify([activeReport.code, clientId, linkedEmployeeId, requestedClientId, requestedPayRunId, requestedMonth, requestedFrom, requestedTo])
    if (initializedFilters.current === filterContext) return
    initializedFilters.current = filterContext
    const useReference = linkedEmployeeId > 0 && clientId === requestedClientId
    setEmployeeId(useReference ? linkedEmployeeId : 0)
    setComponentCode('')
    setFilterScope(`${clientId}:${activeReport.code}`)
    if (useReference) {
      if (requestedMonth) setMonth(requestedMonth)
      if (requestedFrom) setFromDate(requestedFrom)
      if (requestedTo) setToDate(requestedTo)
    }
    if (!showPayRun) {
      setPayRunId(0)
      return
    }
    const selectedRun = useReference ? clientPayRuns.find(run => run.id === requestedPayRunId) : clientPayRuns[0]
    setPayRunId(selectedRun?.id ?? 0)
    if (selectedRun?.payPeriod) setMonth(selectedRun.payPeriod)
  }, [activeReport.code, clientId, showPayRun, clientPayRuns, payRunsReady, linkedEmployeeId, requestedClientId, requestedPayRunId, requestedMonth, requestedFrom, requestedTo])
  useEffect(() => {
    setResult({ title: '', columns: [], rows: [] })
    setReportError('')
    if (!clientId || !activeReport.code) { setReportLoading(false); return }
    if (filterScope !== `${clientId}:${activeReport.code}` || (showPayRun && !payRunsReady)) { setReportLoading(true); return }
    let cancelled = false
    setReportLoading(true)
    void runReportResult(activeReport.code, clientId, {
      employmentType: showClassifications ? classificationFilters.employmentType || undefined : undefined,
      employeeCategory: showClassifications ? classificationFilters.skillCategory || undefined : undefined,
      activeOnly: activeReport.name === 'Active Employees',
      month: showMonth ? month : undefined,
      fromDate: showPeriod ? fromDate : undefined,
      toDate: showPeriod ? toDate : undefined,
      payRunId: showPayRun ? payRunId : undefined,
      employeeId: showEmployee ? employeeId : undefined,
      componentCode: showComponent ? componentCode : undefined
    }).then(response => {
      if (cancelled) return
      if (response.ok) setResult(response.data)
      else setReportError(response.status ? `The report service returned status ${response.status}. Please retry or contact the administrator if it continues.` : 'The report service could not be reached. Check the local API and retry.')
    }).finally(() => { if (!cancelled) setReportLoading(false) })
    return () => { cancelled = true }
  }, [clientId, activeReport, month, fromDate, toDate, payRunId, employeeId, componentCode, showMonth, showPeriod, showPayRun, showEmployee, showComponent, reportReloadKey, cleanupRevision, showClassifications, classificationFilters.employmentType, classificationFilters.skillCategory, filterScope, payRunsReady])
  const employeeByCode = useMemo(() => new Map(employees.filter(employee => employee.clientId === clientId).map(employee => [employee.employeeCode.toLowerCase(), employee])), [employees, clientId])
  const employeeForRow = (row: ReportRow) => employeeByCode.get(String(row['Employee Code'] ?? '').toLowerCase())
  const reportClient = clients.find(client => client.id === clientId)
  const reportColumns: Column<ReportRow>[] = [
    ...result.columns.map(column => ({
      key: column,
      label: column,
      value: (row: ReportRow) => reportAttendanceValue(column, row[column]),
      clientIdentity: column === 'Client' || column === 'Client Name'
        ? (row: ReportRow) => reportClient && row[column] === reportClient.name ? reportClient.id : undefined
        : undefined,
    })),
    ...(isEmployeeMaster ? fieldExchange.fields.map(field => ({ key: field.code, label: field.field.label, value: (row: ReportRow) => fieldExchange.values[employeeForRow(row)?.id || 0]?.[field.code] || '' })) : []),
  ]
  const changeEmployeeExportGroups = (values: EmployeeExportGroup[]) => {
    const added = values.find(value => !employeeExportGroups.includes(value))
    let next = values
    if (added === 'all') next = ['all']
    else if (added && standardEmployeeInfotypes.includes(added as Exclude<EmployeeExportGroup, 'table' | 'all'>)) next = values.filter(value => value !== 'all')
    setEmployeeExportGroups(next.length ? next : ['table'])
  }
  const exportEmployeeMaster = (visibleRows: ReportRow[]) => {
    const client = clients.find(row => row.id === clientId)
    const clientEmployeeByCode = new Map(employees
      .filter(row => row.clientId === clientId)
      .map(row => [row.employeeCode.trim().toLowerCase(), row]))
    const exportRecords = visibleRows.map(reportRow => ({
      reportRow,
      employee: clientEmployeeByCode.get(String(reportRow['Employee Code'] ?? '').trim().toLowerCase())
    }))
    const selected = employeeExportGroups.includes('all')
      ? standardEmployeeInfotypes
      : employeeExportGroups
    const locationById = new Map(locations.map(row => [row.id, row]))
    const managerUserById = new Map(managerUsers.map(row => [row.id, row]))
    const employeeById = new Map(employees.map(row => [row.id, row]))
    const salaryStructureById = new Map(salaryStructures.map(row => [String(row.id), row]))
    type ExportColumn = {
      key: string
      label: string
      read: (employee: Employee | undefined, reportRow: ReportRow) => unknown
    }
    const columns: ExportColumn[] = []
    const columnKeys = new Set<string>()
    const addColumn = (column: ExportColumn) => {
      if (columnKeys.has(column.key)) return
      columnKeys.add(column.key)
      columns.push(column)
    }
    const tableColumnKeys: Record<string, string> = {
      'Employee Code': 'employeeCode',
      Employee: 'employeeName',
      'Employee Type': 'employmentType',
      'Employee Category': 'skillCategory',
      Department: 'department',
      Designation: 'designation',
      Location: 'workLocation',
      'Joining Date': 'joiningDate',
      Active: 'active'
    }

    // Identity columns stay first so every combined row remains traceable.
    addColumn({ key: 'employeeCode', label: 'Employee Code', read: (employee, row) => employee?.employeeCode ?? row['Employee Code'] })
    addColumn({ key: 'employeeName', label: 'Employee', read: (employee, row) => employee ? employeeName(employee) : row.Employee })

    if (selected.includes('table')) result.columns.forEach(label => addColumn({
      key: tableColumnKeys[label] ?? `table:${label.trim().toLowerCase()}`,
      label,
      read: (_, row) => row[label]
    }))
    if (selected.includes('0001')) {
      addColumn({ key: 'client', label: 'Client', read: () => client?.name ?? '' })
      addColumn({ key: 'department', label: 'Department', read: employee => employee?.department ?? '' })
      addColumn({ key: 'designation', label: 'Designation', read: employee => employee?.designation ?? '' })
      addColumn({ key: 'employmentType', label: 'Employee Type', read: employee => employee ? workforceValue(employee, 'employmentType') : '' })
      addColumn({ key: 'skillCategory', label: 'Employee Category', read: employee => employee ? workforceValue(employee, 'skillCategory') : '' })
      addColumn({ key: 'grade', label: 'Grade', read: employee => employee?.grade ?? '' })
      addColumn({ key: 'workLocation', label: 'Work Location', read: employee => employee ? locationById.get(employee.workLocationId)?.name ?? '' : '' })
      addColumn({
        key: 'reportingManager',
        label: 'Reporting Manager',
        read: employee => {
          if (!employee) return ''
          const managerUser = employee.reportingManagerUserId ? managerUserById.get(employee.reportingManagerUserId) : undefined
          const managerEmployee = employeeById.get(employee.reportingManagerId)
          return managerUser?.displayName || (managerEmployee ? employeeName(managerEmployee) : '')
        }
      })
      addColumn({
        key: 'managerEmail',
        label: 'Manager Email',
        read: employee => {
          if (!employee) return ''
          const managerUser = employee.reportingManagerUserId ? managerUserById.get(employee.reportingManagerUserId) : undefined
          const managerEmployee = employeeById.get(employee.reportingManagerId)
          return managerUser?.email || managerEmployee?.workEmail || ''
        }
      })
      addColumn({ key: 'workEmail', label: 'Work Email', read: employee => employee?.workEmail ?? '' })
      addColumn({ key: 'portalAccess', label: 'Portal Access', read: employee => employee ? yesNo(employee.portalAccess) : '' })
    }
    if (selected.includes('0002')) {
      addColumn({ key: 'firstName', label: 'First Name', read: employee => employee?.firstName ?? '' })
      addColumn({ key: 'lastName', label: 'Last Name', read: employee => employee?.lastName ?? '' })
      addColumn({ key: 'gender', label: 'Gender', read: employee => employee?.gender ?? '' })
      addColumn({ key: 'dateOfBirth', label: 'Date Of Birth', read: employee => employee?.personalDetails?.dateOfBirth ?? '' })
      addColumn({ key: 'mobile', label: 'Mobile', read: employee => employee?.personalDetails?.mobile ?? '' })
      addColumn({ key: 'panNumber', label: 'PAN', read: employee => employee?.personalDetails?.panNumber ?? '' })
      addColumn({ key: 'aadhaarNumber', label: 'Aadhaar', read: employee => employee?.personalDetails?.aadhaarNumber ?? '' })
      addColumn({ key: 'uanNumber', label: 'UAN Number', read: employee => employee?.personalDetails?.uanNumber ?? '' })
      addColumn({ key: 'esicNumber', label: 'ESIC Number', read: employee => employee?.personalDetails?.esicNumber ?? '' })
    }
    if (selected.includes('0006')) {
      addColumn({ key: 'address', label: 'Address', read: employee => employee?.personalDetails?.address ?? '' })
      addColumn({ key: 'correspondenceAddress', label: 'Correspondence Address', read: employee => employee?.personalDetails?.correspondenceAddress ?? '' })
      addColumn({ key: 'permanentAddress', label: 'Permanent Address', read: employee => employee?.personalDetails?.permanentAddress ?? '' })
    }
    if (selected.includes('0008')) {
      addColumn({ key: 'salaryTemplate', label: 'Salary Template', read: employee => employee ? salaryStructureById.get(String(employee.salaryStructureId))?.name ?? '' : '' })
      addColumn({ key: 'annualCtc', label: 'Annual CTC', read: employee => employee?.annualCtc ?? '' })
    }
    if (selected.includes('0009')) {
      addColumn({ key: 'bankName', label: 'Bank Name', read: employee => employee?.paymentDetails?.bankName ?? '' })
      addColumn({ key: 'bankAccountNo', label: 'Bank Account No', read: employee => employee?.paymentDetails?.bankAccountNo ?? '' })
      addColumn({ key: 'ifscCode', label: 'IFSC', read: employee => employee?.paymentDetails?.ifscCode ?? '' })
      addColumn({ key: 'paymentMode', label: 'Payment Mode', read: employee => employee?.paymentDetails?.paymentMode ?? '' })
    }

    fieldExchange.fields.filter(field => selected.includes('table') || selected.includes(field.infotypeCode as EmployeeExportGroup)).forEach(field => addColumn({ key: field.code, label: field.header, read: employee => employee ? fieldExchange.values[employee.id]?.[field.code] || '' : '' }))
    if (employeeExportGroups.includes('all')) {
      addColumn({ key: 'joiningDate', label: 'Date Of Joining', read: employee => employee?.dateOfJoining || '' })
      addColumn({ key: 'active', label: 'Active', read: employee => employee ? yesNo(employee.isActive) : '' })
    }
    downloadXlsx(`employee-master-${filePart(client?.code || client?.name || String(clientId))}.xlsx`, [{
      name: 'Employee Master',
      rows: [
        columns.map(column => column.label),
        ...exportRecords.map(({ employee, reportRow }) => columns.map(column => excelText(column.read(employee, reportRow))))
      ]
    }])
  }
  const employeeExportSelector = isEmployeeMaster ? <Select<EmployeeExportGroup[]>
    data-testid="employee-master-export-sections"
    className="employee-master-export-sections"
    mode="multiple"
    maxTagCount="responsive"
    maxTagTextLength={20}
    loading={!employeeExportReady}
    disabled={!employeeExportReady}
    value={employeeExportGroups}
    onChange={changeEmployeeExportGroups}
    options={employeeExportOptions}
    optionFilterProp="label"
    placeholder="Choose export data"
    aria-label="Employee infotypes to export"
  /> : undefined

  return <section className={`reporting-page${isEmployeeMaster ? ' employee-master-report' : ''}`}>
    {linkedEmployeeId > 0 && clientId === requestedClientId && <Alert type="info" showIcon message={`Employee Master reference: ${clientEmployees.find(row => row.id === linkedEmployeeId)?.employeeCode || `Employee #${linkedEmployeeId}`}`} description="Opened this employee's linked records. You can change the filters below." action={<Button size="small" onClick={() => { const next = new URLSearchParams(searchParams); ['source', 'employeeLink', 'employeeId', 'payRunId', 'month', 'fromDate', 'toDate'].forEach(key => next.delete(key)); setSearchParams(next, { replace: true }) }}>Clear reference</Button>} />}
    {fieldsError && isEmployeeMaster && <Alert type="error" showIcon message={fieldsError} action={<Button onClick={() => setReportReloadKey(value => value + 1)}>Retry</Button>} />}
    <div className="report-filter-surface">
      {activeReport.code && <div className="report-filters">
        {!clientScoped && <PageHeaderPortal slot="workspace-client-controls"><SearchSelect ariaLabel="Report client" value={clientId} onChange={value => chooseClient(Number(value))} options={clients.map(clientChoice)} /></PageHeaderPortal>}
        {showClassifications && (['employmentType', 'skillCategory'] as const).map(key => <label className="report-client" key={key}><span>{key === 'employmentType' ? 'Employee type' : 'Employee category'}</span><Select allowClear showSearch optionFilterProp="label" placeholder="All" value={classificationFilters[key] || undefined} onChange={value => setClassifications({ clientId, ...classificationFilters, [key]: value || '' })} options={[...new Set(employees.filter(row => row.clientId === clientId).map(row => workforceValue(row, key)))].sort().map(value => ({ value, label: value }))} /></label>)}
        {showMonth && <label className="report-client"><span>{['salary-register', 'component-ledger', 'monthly-advice-report', 'bank-transfer-report'].includes(activeReport.code) ? 'Pay Period' : 'Month'}</span><input type="month" value={month} onChange={e => setMonth(e.target.value)} /></label>}
        {showPayRun && <label className="report-client"><span>Payrun</span><SearchSelect value={payRunId} onChange={value => setPayRunId(Number(value))} options={[{ value: 0, label: 'Use selected month' }, ...clientPayRuns.map(run => ({ value: run.id, label: `${run.payPeriod} - ${run.runName || run.runType} - ${run.status}` }))]} /></label>}
        {showEmployee && <label className="report-client"><span>Employee</span><SearchSelect value={employeeId} onChange={value => setEmployeeId(Number(value))} options={[{ value: 0, label: 'All employees' }, ...clientEmployees.map(employee => ({ value: employee.id, label: `${employee.employeeCode} - ${employee.firstName} ${employee.lastName}` }))]} /></label>}
        {showComponent && <label className="report-client"><span>Component</span><SearchSelect value={componentCode} onChange={value => setComponentCode(String(value))} options={componentOptions} /></label>}
        {showPeriod && <label className="report-client"><span>From date</span><input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} /></label>}
        {showPeriod && <label className="report-client"><span>To date</span><input type="date" value={toDate} onChange={e => setToDate(e.target.value)} /></label>}
      </div>}
    </div>
    {activeReport.code === 'salary-tds-filing' && <Alert type="info" showIcon message="Quarterly salary TDS preparation for the quarter containing the selected month. Match challans and outside-payroll payments before filing Form 138." />}
    {activeReport.code === 'form16-register' && <Alert type="info" showIcon message="Salary TDS certificate preparation register (Form 130 from tax year 2026–27). Totals use recorded payment dates. Match challans and include any salary paid outside core payroll before issuing certificates." />}
    {activeReport.code ? <div className="card report-result">{reportError
      ? <div className="report-load-state"><Alert showIcon type="error" message="Report could not be loaded" description={reportError} action={<Button onClick={() => setReportReloadKey(value => value + 1)}>Retry</Button>} /></div>
      : reportLoading
        ? <div className="report-load-state" role="status"><Spin /><span>Loading report data...</span></div>
        : <DataTable<ReportRow>
          rows={result.rows}
          getRowId={(_, index) => index}
          exportFileName={activeReport.code}
          emptyText="No records for this client."
          columns={reportColumns}
          exportToolbar={employeeExportSelector}
          onExcelExport={isEmployeeMaster ? exportEmployeeMaster : undefined}
          exportDisabled={isEmployeeMaster && !employeeExportReady}
        />}</div> : <div className="card report-empty"><p>Data source pending</p></div>}
  </section>
}

function employeeName(employee: Employee) { return `${employee.firstName} ${employee.lastName}`.trim() }
function excelText(value: unknown) { return value === null || value === undefined ? '' : String(value) }
function yesNo(value: boolean) { return value ? 'Yes' : 'No' }
function filePart(value: string) { return value.trim().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'client' }
