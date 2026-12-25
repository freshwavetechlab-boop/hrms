import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Checkbox, Collapse, Empty, Input, Select, Spin, Table } from 'antd'
import { EditOutlined, FileExcelOutlined, MailOutlined, ReloadOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import { clientChoice, clientSelectProps } from './ClientOption'
import DataTable, { type Column } from './DataTable'
import ClientInvoiceDrawer from './ClientInvoiceDrawer'
import { PageHeaderPortal } from './layout/AppPageHeader'
import { readPreference, useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { useReportClient } from '../hooks/useReportClient'
import { getClientsResult } from '../services/payrollService'
import { runReportResult, type ReportResult } from '../services/reportingService'
import { getPublicOrganizationBrand } from '../services/settingsService'
import type { Client } from '../types/payroll'
import { billingHeaderLabels, billingMonthLabel, clientBillingFinalSheet, clientBillingFinalTotals, isBillingDayColumn, type BillingReportRow } from '../utils/clientBillingFinalWorkbook'
import { downloadXlsx } from '../utils/xlsx'
import { billingInvoiceSheet } from '../utils/billingInvoiceExport'
import { clientExportLabel } from '../utils/clientExportName'
import './ClientBillingFinalReport.css'

const reportCode = 'client-billing-final-report'
const defaultColumnChoice = { hidden: [] as string[], added: [] as string[] }
const amount = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const displayValue = (name: string, value: BillingReportRow[string]) =>
  typeof value === 'number' && !isBillingDayColumn(name) ? amount.format(value) : String(value ?? '')

export default function ClientBillingFinalReport() {
  const session = useAuthSession()
  const scopedClientId = session?.user.permissions.includes('security.manage') ? 0 : Number(session?.user.clientId || 0)
  const canEmail = session?.user.permissions.includes('settings.manage') || (session?.user.permissions.includes('billing.manage') &&
    (!session.user.clientId || session.user.clientAccessMode === 'Selected'))
  return <BillingWorkspace key={`${session?.user.id}:${scopedClientId}`} userId={session?.user.id} scopedClientId={scopedClientId} canEmail={!!canEmail} />
}

function BillingWorkspace({ userId, scopedClientId, canEmail }: { userId?: number; scopedClientId: number; canEmail: boolean }) {
  const [params, setParams] = useSearchParams()
  const [reload, setReload] = useState(0)
  const [invoiceAction, setInvoiceAction] = useState<{ scope: string; action: 'preview' | 'workbook' | 'email' }>()
  const [visibleReport, setVisibleReport] = useState<{ source: ReportResult; rows: BillingReportRow[] }>()
  const [includeTotal, setIncludeTotal] = useState(true)
  const [directory, setDirectory] = useState<{ clients: Client[]; error: string }>()
  const [brand, setBrand] = useState<string>()
  const [response, setResponse] = useState<{ scope: string; result: ReportResult; error: string; fields: string[] }>()
  const [fieldFailure, setFieldFailure] = useState<{ scope: string; key: string; error: string }>()
  const regularRunKey = `${userId}:payrun:Regular Run`
  const requestedClient = Number(params.get('clientId')) || 0
  const [preferredClient, setPreferredClient] = useReportClient(userId, readPreference(`payroll.context.client:${regularRunKey}`, 0))
  const month = params.get('month') ?? params.get('period') ?? readPreference(`payroll.context.period:${regularRunKey}`, new Date().toISOString().slice(0, 7))
  const client = scopedClientId
    ? directory?.clients.find(item => item.id === scopedClientId)
    : directory?.clients.find(item => item.id === requestedClient) ?? directory?.clients.find(item => item.id === preferredClient) ?? directory?.clients[0]
  const clientId = client?.id
  useEffect(() => {
    if (!scopedClientId && requestedClient && requestedClient === clientId) setPreferredClient(requestedClient)
  }, [scopedClientId, requestedClient, clientId, setPreferredClient])
  const exportName = client ? `${clientExportLabel(client)}-${client.id}-${month}-client-billing-final` : ''
  const scope = `${clientId}:${month}:${reload}`
  const current = response?.scope === scope ? response : undefined
  const [labels, setLabels] = useSessionPreference<string[]>(`billing.final.labels:${userId}:${clientId ?? 0}`, [...billingHeaderLabels])
  const [choice, setChoice] = useSessionPreference(`billing.final.columns:${userId}:${clientId ?? 0}`, defaultColumnChoice)
  const monthLabel = billingMonthLabel(month)
  const values = [client?.name || '', brand || '', monthLabel]
  const headings = billingHeaderLabels.map((label, index) => ({ label: labels[index]?.trim() || label, value: values[index] }))
  const result = current?.result
  const rememberVisibleRows = useCallback((rows: BillingReportRow[]) => {
    if (result) setVisibleReport({ source: result, rows })
  }, [result])
  const available = useMemo(() => [...(result?.columns ?? []), ...(result?.optionalColumns ?? [])], [result])
  const added = useMemo(() => {
    const known = new Map(available.map(name => [name.toLowerCase(), name]))
    return [...new Set(choice.added.map(name => known.get(name.toLowerCase()) ?? name))]
  }, [choice.added, available])
  const custom = useMemo(() => added.filter(name => !available.includes(name)), [added, available])
  const selected = useMemo(() => [
    ...(result?.columns ?? []).filter(name => !choice.hidden.includes(name)),
    ...added.filter(name => !result?.columns.includes(name)),
  ], [result, choice.hidden, added])
  const employeeFields = result?.employeeColumns?.filter(name => selected.includes(name) && !result.columns.includes(name)) ?? []
  const fieldKey = JSON.stringify(employeeFields)
  const needsFields = !!result?.rows.length && employeeFields.some(name => !current?.fields.includes(name))
  const fieldError = needsFields && fieldFailure?.scope === scope && fieldFailure.key === fieldKey ? fieldFailure.error : ''
  const columnGroups = useMemo(() => {
    const employee = new Set([...(result?.employeeColumns ?? []), 'Employee Code', 'Employee Name', 'Work Location', 'Department', 'Account No.', 'IFSC', 'UAN', 'ESIC', 'Bank Name'])
    const salary = new Set(result?.salaryComponentColumns)
    return [
      { label: 'Employee details', names: available.filter(name => employee.has(name)) },
      { label: 'Salary components', names: available.filter(name => salary.has(name)) },
      { label: 'Payroll and billing', names: available.filter(name => !employee.has(name) && !salary.has(name)) },
      { label: 'Custom headings', names: custom },
    ].filter(group => group.names.length > 0).map(({ label, names }) => ({
      label, options: names.map(name => ({ value: name, label: name })),
    }))
  }, [available, custom, result])
  const columns = useMemo<Column<BillingReportRow>[]>(() => selected.map(name => ({
    key: name, label: name, width: name === 'Employee Name' || name === 'Work Location' ? 190 : 150, wrap: true, clientIdentity: false,
    value: row => custom.includes(name) ? null : row[name],
    render: row => custom.includes(name) || row[name] == null ? '—' : displayValue(name, row[name]),
  })), [selected, custom])

  function selectColumns(names: string[]) {
    if (!result) return
    const knownNames = new Map([...available, ...custom].map(name => [name.toLowerCase(), name]))
    const next = new Set<string>()
    for (const input of names) {
      const name = input.trim()
      if (!name || Object.hasOwn(Object.prototype, name)) continue
      const key = name.toLowerCase()
      const canonical = knownNames.get(key) ?? name
      knownNames.set(key, canonical)
      next.add(canonical)
    }
    setChoice({
      hidden: [...choice.hidden.filter(name => !result.columns.includes(name)), ...result.columns.filter(name => !next.has(name))],
      added: [...next].filter(name => !result.columns.includes(name)),
    })
  }

  useEffect(() => {
    let active = true
    void getClientsResult(true, false, { loader: false }).then(result => {
      if (active) setDirectory({ clients: result.data, error: result.ok ? '' : result.error || 'Unable to load clients.' })
    })
    void getPublicOrganizationBrand().then(result => { if (active) setBrand(result?.name?.trim() || '') })
    return () => { active = false }
  }, [reload])

  useEffect(() => {
    if (!clientId || !monthLabel || (current && !needsFields) || fieldError) return
    const request = new AbortController()
    const fields: string[] = JSON.parse(fieldKey)
    const load = async () => {
      const reply = await runReportResult(reportCode, clientId, { month, employeeFields: fields }, { signal: request.signal, loader: !current })
      if (request.signal.aborted) return
      const error = !reply.ok ? reply.error || 'Unable to load the final report.'
        : reply.data.columns.includes('Invoice') ? '' : 'This API version does not provide Client Billing Final Report. Update the Payroll API and refresh.'
      if (current && error) setFieldFailure({ scope, key: fieldKey, error })
      else setResponse({ scope, result: reply.data, error, fields })
    }
    // Combine quick picker changes while keeping the open dropdown usable.
    const timer = window.setTimeout(() => void load(), current ? 180 : 0)
    return () => { window.clearTimeout(timer); request.abort() }
  }, [clientId, month, monthLabel, scope, current, needsFields, fieldKey, fieldError])

  function setFilter(name: string, value: string) {
    const next = new URLSearchParams(params)
    next.set(name, value)
    setParams(next, { replace: true })
  }
  const missingBilling = result?.rows.filter(row => row.Invoice == null).length ?? 0
  const noPayrollMessage = result?.rows.length === 0 && !current?.error && client
    ? `No approved payroll rows for ${client.name} in ${billingMonthLabel(month, 'long')}. To generate an invoice, approve payroll for this month or select a month with approved payroll.`
    : ''
  const reportSheet = (rows: BillingReportRow[]) => clientBillingFinalSheet(headings, selected, rows, includeTotal, custom)
  const workbookRows = visibleReport && visibleReport.source === result ? visibleReport.rows : undefined
  const workbookReady = !!current && !current.error && brand !== undefined && !needsFields && selected.length > 0 && !!workbookRows?.length
  return <section className="client-billing-final">
    {!scopedClientId && <PageHeaderPortal slot="client-billing-final-client-controls">
      <Select className="app-search-select billing-final-client" aria-label="Report client" placeholder="Select client" value={clientId}
        loading={!directory} {...clientSelectProps(directory?.clients.map(clientChoice) ?? [])} onChange={value => setFilter('clientId', String(value))} />
    </PageHeaderPortal>}
    <PageHeaderPortal slot="client-billing-final-page-controls"><div className="billing-final-toolbar">
      <label>Payroll month <input type="month" value={month} onChange={event => setFilter('month', event.target.value)} /></label>
      <Button type="primary" disabled={!clientId || !monthLabel} onClick={() => setInvoiceAction({ scope, action: 'preview' })}>Generate invoice</Button>
      {canEmail && <Button icon={<MailOutlined />} disabled={!clientId || !monthLabel}
        onClick={() => setInvoiceAction({ scope, action: 'email' })}>Email invoice</Button>}
      <Button icon={<ReloadOutlined />} aria-label="Refresh final report" title="Refresh final report" onClick={() => setReload(value => value + 1)} />
    </div></PageHeaderPortal>
    {invoiceAction?.scope === scope && client && <ClientInvoiceDrawer key={scope} clientId={client.id} month={month} clientName={client.name}
      noPayrollMessage={noPayrollMessage} requestedAction={invoiceAction.action}
      onWorkbookExport={workbookReady && workbookRows ? async (invoice, issued) => {
        const report = reportSheet(workbookRows)
        const invoiceTab = await billingInvoiceSheet(invoice)
        if (!issued) invoiceTab.name = 'Invoice (Draft)'
        downloadXlsx(`${exportName}-with-${issued ? '' : 'draft-'}invoice.xlsx`, [report, invoiceTab])
      } : undefined} onClose={() => setInvoiceAction(undefined)} />}
    <div className="card billing-final-sheet">
      <Collapse size="small" className="billing-final-header">
        <Collapse.Panel key="excel-header" header="Excel header preview">
          <div className="billing-final-preview-grid">
            <div className="billing-final-banner">
              {billingHeaderLabels.map((defaultLabel, index) => <div key={defaultLabel}>
                <Input aria-label={`Export label for ${defaultLabel}`} title={`Edit the ${defaultLabel} label for this report`} suffix={<EditOutlined aria-hidden />}
                  value={labels[index] ?? defaultLabel} maxLength={100} placeholder={defaultLabel} onChange={event => {
                    const value = event.target.value
                    setLabels(previous => billingHeaderLabels.map((label, position) => position === index ? value : previous[position] ?? label))
                  }} onBlur={() => { if (!labels[index]?.trim()) setLabels(previous => previous.map((label, position) => position === index ? defaultLabel : label)) }} />
                <strong>{values[index] || '—'}</strong>
              </div>)}
            </div>
            <div className="billing-final-column-picker">
              <div className="billing-final-column-label">
                <label htmlFor="billing-final-columns">Report columns</label>
                {(choice.hidden.length > 0 || choice.added.length > 0) &&
                  <Button type="link" size="small" onClick={() => setChoice(defaultColumnChoice)}>Restore defaults</Button>}
              </div>
              <Select id="billing-final-columns" aria-label="Report columns" mode="tags" allowClear showSearch optionFilterProp="label" maxTagCount="responsive"
                disabled={!result || !!current?.error} placeholder="Select report columns" value={selected}
                options={columnGroups} onChange={selectColumns} />
              <small>For a blank Excel column, type a new heading and press Enter.</small>
            </div>
          </div>
          <Checkbox className="billing-final-include-total" checked={includeTotal} onChange={event => setIncludeTotal(event.target.checked)}>Include total</Checkbox>
        </Collapse.Panel>
      </Collapse>
      {brand === '' && <Alert showIcon type="warning" message="Company name unavailable. Check Settings → Organization → Basic details and refresh the report." />}
      {fieldError && <Alert type="error" showIcon message={fieldError} action={<Button onClick={() => setFieldFailure(undefined)}>Retry</Button>} />}
      {directory?.error || current?.error ? <Alert type="error" showIcon message={directory?.error || current?.error} action={<Button onClick={() => setReload(value => value + 1)}>Retry</Button>} />
        : !directory ? <Spin aria-label="Loading clients" />
          : !client ? <Empty description="No client available for this report." />
            : !monthLabel ? <Empty description="Select a payroll month." />
              : !result ? <Spin aria-label="Loading approved payroll" />
                : !result.rows.length ? <Empty description={noPayrollMessage} />
                  : !selected.length ? <Empty description="Select report columns in Excel header preview.">
                    <Button onClick={() => setChoice(defaultColumnChoice)}>Restore defaults</Button>
                  </Empty>
                  : <>
                    {missingBilling > 0 && <Alert showIcon type="warning" message={`Billing amounts are unavailable for ${missingBilling} of ${result.rows.length} payroll rows. Check billing setup, the rule effective on the first of the month, and the saved location breakdown for employees who worked at multiple sites.`} />}
                    <DataTable key={scope} rows={result.rows} columns={columns} getRowId={(_, index) => index} fillHeight excelOnly rowLabel="payroll rows"
                      exportFileName={exportName} exportDisabled={brand === undefined || needsFields} loading={needsFields && !fieldError}
                      renderSummary={includeTotal ? visible => {
                        const totals = clientBillingFinalTotals(selected, visible, custom)
                        return <Table.Summary><Table.Summary.Row aria-label="Total">{selected.map((name, index) =>
                          <Table.Summary.Cell key={name} index={index}>{displayValue(name, totals[name])}</Table.Summary.Cell>
                        )}</Table.Summary.Row></Table.Summary>
                      } : undefined}
                      onVisibleRowsChange={rememberVisibleRows}
                      onExcelExport={visible => downloadXlsx(`${exportName}.xlsx`, [reportSheet(visible)])}
                      primaryAction={<Button icon={<FileExcelOutlined />} disabled={!workbookReady}
                        onClick={() => setInvoiceAction({ scope, action: 'workbook' })}>Excel with invoice</Button>} />
                  </>}
    </div>
  </section>
}
