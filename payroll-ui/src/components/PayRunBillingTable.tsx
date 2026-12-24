import { useEffect, useState } from 'react'
import { Alert, Button } from 'antd'
import { runReportResult, type ReportResult } from '../services/reportingService'
import type { PayRun } from '../types/payroll'
import { money } from '../utils/salary'
import DataTable, { type Column } from './DataTable'

type BillingRow = ReportResult['rows'][number]
const primary = ['Employee Code', 'Employee', 'Work Location', 'Billing Base Total', 'Configured Rate',
  'Billing Amount Before GST', 'GST Rate %', 'GST Amount', 'Final Billable Amount', 'Billing Rules', 'Tax Basis']
const amounts = new Set(['Billing Base Total', 'Billing Amount Before GST', 'GST Amount', 'Final Billable Amount',
  'Gross Pay', 'Statutory Deductions', 'Other Deductions', 'Net Pay'])

export default function PayRunBillingTable({ run }: { run: PayRun }) {
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ report?: ReportResult; error?: string } | null>(null)
  const { clientId, payPeriod, id, status } = run
  const calculated = ['Draft', 'Pending Approval', 'Approved', 'Partially Paid', 'Paid'].includes(status)
  useEffect(() => {
    if (!calculated) return
    const controller = new AbortController()
    const { signal } = controller
    void runReportResult('client-billing-report', clientId, { month: payPeriod, payRunId: id }, { signal, loader: false })
      .then(reply => {
        if (signal.aborted) return
        if (!reply.ok) setResult({ error: reply.error || 'Unable to load client billing.' })
        else if (reply.data.rows.some(row => Number(row['Pay Run Id']) !== id || row['Pay Period'] !== payPeriod))
          setResult({ error: 'The billing report does not match this payroll run. Refresh to try again.' })
        else setResult({ report: reply.data })
      })
      .catch(() => { if (!signal.aborted) setResult({ error: 'Unable to load client billing.' }) })
    return () => controller.abort()
  }, [calculated, clientId, id, payPeriod, retry, status])

  if (!calculated) return <p className="payroll-review-empty">Client billing will be available after payroll calculation.</p>
  if (!result) return <p className="payroll-review-empty" role="status">Loading client billing…</p>
  if (!result.report) return <Alert type="error" showIcon message={result.error}
    action={<Button onClick={() => { setResult(null); setRetry(value => value + 1) }}>Retry</Button>} />

  const { rows, columns } = result.report
  const names = [...primary.filter(name => columns.includes(name)), ...columns.filter(name => !primary.includes(name))]
  const fields: Column<BillingRow>[] = names.map(name => ({
    key: name, label: name, value: row => row[name],
    width: name === 'Billing Rules' ? 310 : name === 'Employee' ? 210 : Math.max(140, name.length * 8 + 70),
    wrap: name === 'Billing Rules',
    render: row => amounts.has(name) && typeof row[name] === 'number' ? money(row[name]) : String(row[name] ?? '—'),
  }))
  return <div className="pay-run-table">
    <DataTable title={`Client billing · ${payPeriod} · Run #${id}`} rows={rows} columns={fields} scrollY="42dvh"
      getRowId={(_, index) => `${id}-${index}`} pageSizeOptions={[10, 25, 50, 100]}
      emptyText="No billing rows for this payroll run." exportFileName={`client-billing-${clientId}-${payPeriod}-run-${id}`} />
  </div>
}
